#!/usr/bin/env node
// bin/fleet-serve.mjs — the fleet's HTTP endpoint, so a phone can run it (docs/mobile.md).
//
// THE ONE CONSTRAINT EVERYTHING HERE FOLLOWS FROM (§1 of that document): this endpoint
// is REMOTE CODE EXECUTION BY DESIGN. `spawn` runs shell commands and creates checkouts;
// `send` injects prompts into agents running --dangerously-skip-permissions. Anyone who
// reaches it runs code as the user, and the transcripts it serves hold DATABASE_URLs,
// Clerk keys and real customer data. So this is not a service with a login page bolted
// on — it is a service that must never be publicly routable, whose every mutating call
// is authenticated, confirmed and recorded. Each control below says which question it
// answers, because they are different questions and that is why all of them are here:
//
//   the tailnet (outside this file) — can this device reach the port at all
//   assertBindable()               — could a bug in that layer expose us anyway
//   the enrolled passkey           — which device is this, and can it be revoked
//   the session token it mints      — is its owner still present, right now
//   X-Fleet-Assertion              — did a human authorise THIS destructive action
//   the audit log + inbox row      — and can we say afterwards that they did
//
// A change that weakens any of them is a redesign, not a tweak.
//
// WHAT IT DOES NOT DO. It computes nothing about the fleet. Reads proxy
// fleet-grid.mjs --json / --checkouts, fleet-read --json, and the projects list; actions
// dispatch through mcp/fleet-dispatch.mjs by their MCP TOOL NAME, unchanged — the same
// planner and the same argument validation the MCP server uses, so a client that drops a
// key is refused here for the same reason and with the same words. A second
// implementation of "what is this session doing" would drift from the grid's, and the
// grid's is the one with the scars.
//
// The endpoint shapes are web/README.md's, which is the contract the PWA was built to.
// Where this server is stricter than that document, it says so at the line that is
// stricter — there are two such places, /api/auth/register and the passkey set.
//
// Zero dependencies, node builtins only — that is what ghostfleet is.
import { isMain } from '../lib/is-main.mjs';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { callToolAsync, projects, BIN, TOOLS } from '../mcp/fleet-dispatch.mjs';
import { contentSecurityPolicy } from '../lib/csp.mjs';
import { promptSummary } from '../lib/permission-dialog.mjs';
import { current as currentModel } from '../lib/session-model.mjs';
import { redactCallback } from '../lib/secret-shape.mjs';
import { fleetDirs as scanDirs, scanStatus, masterRecords, transcriptOf } from '../lib/fleet-scan.mjs';
import * as jarvis from '../lib/jarvis.mjs';
import * as speech from '../lib/speech.mjs';
import { jarvisState, vocabulary } from './fleet-jarvis.mjs';
import * as A from '../lib/accounts.mjs';
import * as X from '../lib/experimental.mjs';
import * as PW from '../lib/pr-watch.mjs';
import * as shots from '../lib/shots.mjs';
import { wsAccept, wsFrame, FrameReader, OP, ControlClient, newest, typeInto } from '../lib/web-term.mjs';
import * as P from '../lib/peers.mjs';
import * as RT from '../lib/reply-tickets.mjs';
import { appendAudit, verifyAudit } from '../lib/audit.mjs';
import * as K from '../lib/know.mjs';
import { ATTACH_PER_MESSAGE, ATTACH_FILE_MAX_BYTES, PAIR_FILE_MAX_BYTES, enforceQuota, storePhoto, storeFile, defaultFleetDir } from '../lib/attach.mjs';
import { pairScope, pairSees, fleetDirFor, cfgFor, projects as registered } from '../lib/projects.mjs';
import { handOver } from '../lib/hand-over.mjs';
import { statusReport, mergeStatus, digestSoon } from '../lib/status.mjs';
import { openStored } from '../lib/open-there.mjs';
import * as SYL from '../lib/since-you-left.mjs';
import * as PA from '../lib/permission-asks.mjs';
import * as AP from '../lib/apns.mjs';
import * as GA from '../lib/ghost-alerts.mjs';
import * as PP from '../lib/paired-push.mjs';
import * as PS from '../lib/push-state.mjs';
import { createAutomations } from '../lib/automations.mjs';
import * as ghosts from '../lib/ghosts.mjs';
import * as GV from '../lib/ghost-view.mjs';
import * as links from '../lib/ghost-links.mjs';
import { HEARTBEAT_PROMPT, markAutomation } from '../lib/ghosts-model.mjs';
import { loginList, loginRecords, finishLogin } from '../lib/logins.mjs';
import { startAccountLogin, finishAccountLogin, accountPaneLease } from '../lib/account-logins.mjs';
import { createLook } from '../lib/signin-look.mjs';
import * as voice from '../lib/voice.mjs';
import * as connect from '../lib/connect-auth.mjs';
import * as SMS from '../lib/otp-sms.mjs';
import * as media from '../lib/connect-media.mjs';
import { connectingUid, peerUidLookup, peerUidKnown, peerUidAccepted } from '../lib/local-trust.mjs';
import * as disk from '../lib/disk.mjs';
import { spaceRoom, roomWords } from '../lib/space-room.mjs';
import { readCache as portsCache, sessionView as portsView, isWorkDir as portsWorkDir } from '../lib/ports.mjs';
import * as secrets from '../lib/secrets.mjs';
import { pairLink, phoneAddress, terminalQr, MISSING } from '../lib/pair-qr.mjs';
import { qrMatrix } from '../lib/qr.mjs';
import * as RS from '../lib/relay/state.mjs';
import { RelayLink, signIn as relaySignIn, controlCall as relayControl, linkPub as relayLinkPub, signLink as relaySignLink } from '../lib/relay/machine.mjs';
import { defaultBackend as noiseBackend } from '../lib/relay/backend.mjs';
import { normalizeRelayUrl } from '../lib/relay/protocol.mjs';
import { parseJoinCode, ownRelay, DEFAULT_CLIENT_ORIGIN, DEFAULT_RELAY } from '../lib/relay/join-code.mjs';
import { uiDoc, UiDocError, HASH_RE as UI_HASH_RE } from '../lib/relay/ui-doc.mjs';
import { knownMode, saysMode } from '../lib/ui-mode.mjs';

const HOME = os.homedir();
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRID = path.join(BIN, 'fleet-grid.mjs');
const TMUX_CONF = path.join(REPO, 'tmux', 'cf.tmux.conf');
const WEB = path.join(REPO, 'web');                       // the PWA, when it lands
const CFG_HOME = path.join(HOME, '.config', 'ghostfleet');
const LOCAL_TRUST = path.join(CFG_HOME, 'local-trust');
const CONFIG = process.env.GHOSTFLEET_SERVE_CONFIG || path.join(CFG_HOME, 'serve.json');
// Beside serve.json, never inside it: the config is rewritten by `enroll` and `revoke` from
// another process, and a file both processes write is a file one of them clobbers.
const SESSIONS = path.join(path.dirname(CONFIG), 'serve-sessions.json');
const AUDIT = process.env.GHOSTFLEET_SERVE_AUDIT || path.join(CFG_HOME, 'serve-audit.jsonl');
// A native app's pushes (lib/apns.mjs): what Apple last said, and where a tap on each alert lands.
const APNS_STATE = path.join(path.dirname(CONFIG), 'serve-apns.json');
const PUSH_OPENS = path.join(path.dirname(CONFIG), 'serve-push-open.json');
const PUSH_KEPT = path.join(path.dirname(CONFIG), 'serve-push-state.json');
// THE UPDATE BUTTON (updateRoutes): bin/fleet-update's record of the run, and its output.
const UPDATE_REPORT = path.join(CFG_HOME, 'update-job');
const UPDATE_LOG = path.join(CFG_HOME, 'update.log');
// The paired hosts (lib/peers.mjs): beside serve.json and 0600 like it, and a file of its own
// for the reason SESSIONS is — `pair`, `unpair` and `relabel` rewrite it from a terminal.
const PEERS = P.peersFile(CONFIG);
const PEERS_SEEN = P.seenFile(CONFIG);
const VERSION = '1.0.0';

const now = () => Math.floor(Date.now() / 1000);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
// The enrolment code is printed with a hyphen so it can be read off a terminal and typed
// into a phone, and it is compared with the hyphen (and any case, and any stray space)
// removed. Normalising in ONE place is the point: the first cut hashed the printed form
// on one side and the stripped form on the other, so every correct code was refused —
// which from the phone is indistinguishable from a wrong one.
const normCode = (s) => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
// Equal-length is a precondition of timingSafeEqual, and every secret compared here is a
// fixed-width hex digest, so a length mismatch is a bug rather than a wrong password.
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// ── config ──────────────────────────────────────────────────────────────────
// One file, 0600, holding the bind address, the enrolled clients (bearer tokens as
// digests only — the plaintext is shown once, at enrolment, and never stored) and each
// client's passkey public keys. Re-read when its mtime moves, which is what makes
// `fleet-serve revoke <id>` take effect on the NEXT REQUEST of a running daemon instead
// of at the next restart. §12: a phone is lost more often than a laptop, so revocation
// has to be one action — and an action that needs a restart to land is two.
const PUSH_DEFAULTS = {
  detail: 'named',        // 'named' = project/session on the lock screen · 'anonymous' = count only
  debounce: 30,           // leading-edge, seconds — the master nudge's window and its reasoning
  quiet_after_poll: 30,   // a client that polled this recently is being LOOKED AT: send nothing
  at_mac_idle: 120,       // input this recent on an unlocked Mac = he is AT the Mac: hold; 0 = off
  at_mac_hold: 600,       // how long a held push may wait for him to leave before it is dropped
  lead_grace: 30,         // a worker's dialog waits this long for its lead's wake to land (workers off)
  scan: 3,                // seconds between fleet-dir scans; only runs when something is subscribed
  ttl: 900,               // how long the push service may hold it for a phone that is off
  max_per_client: 4,      // one phone, one PWA install, some slack — not a growth surface; of each kind
  subject: '',            // VAPID `sub`: a mailto:/https: the push service can complain to
  vapid: null,
  apns: null,             // a native app: { key, key_id, team_id, bundle_id, environment, details } (lib/apns.mjs)
};

const DEFAULTS = {
  bind: '', port: 8787, rp_id: '', origins: [], tls: null,
  session_ttl: 900,          // §5: an IDLE window — every authenticated request pushes it out
  confirm_ttl: 120,          // a destructive action confirmed now, not twenty minutes ago
  enroll_ttl: 900,
  terminal_idle: 900,        // a web terminal with no KEYSTROKE for this long is closed — see TERMINAL below
  rate: { window: 60, read: 240, write: 30, auth: 10, challenge: 60 },
  push: null,                // filled from PUSH_DEFAULTS below — see the push section
  clients: [],
};
let cfg = null, cfgStamp = '';

// An origin is compared as a string, with a browser's Origin header and with the one a passkey
// signed, and a browser writes neither with a trailing slash. So an `https://host/` that was
// pasted from an address bar refuses every unlock and every POST. Put in the browser's form
// both where `init` stores it and where it is read, since a serve.json may already hold one.
function asOrigin(o) {
  try { const u = new URL(o); if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin; } catch {}
  return o;
}

function stampOf(f) { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } }
function loadConfig({ force = false } = {}) {
  const stamp = stampOf(CONFIG);
  if (!force && cfg && stamp === cfgStamp) return cfg;
  let raw = {};
  if (stamp) {
    try { raw = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); }
    catch (e) { throw new Error(`${CONFIG}: ${e.message}`); }
  }
  // `rate` and `push` are merged one level down. A shallow spread would let a config
  // that sets a single push key silently drop every default beside it — including the
  // suppression window, whose absence would turn into notifications while he is looking.
  cfg = { ...DEFAULTS, ...raw,
          rate: { ...DEFAULTS.rate, ...(raw.rate || {}) },
          push: { ...PUSH_DEFAULTS, ...(raw.push || {}) } };
  cfg.clients = Array.isArray(cfg.clients) ? cfg.clients : [];
  if (Array.isArray(cfg.origins)) cfg.origins = cfg.origins.map(asOrigin);
  cfgStamp = stamp;
  return cfg;
}
function saveConfig(c) {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  const tmp = `${CONFIG}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, CONFIG);
  try { fs.chmodSync(CONFIG, 0o600); } catch {}
  cfg = c; cfgStamp = stampOf(CONFIG);     // our own write must not look like someone else's
}

// ── the bind address: refuse anything that is not the tailnet or this machine ──
// §5, and the sharp end of §1. `0.0.0.0` on a laptop in a café publishes an RCE endpoint
// to the café, and the failure is SILENT — it serves perfectly, to everyone. So the bind
// address is explicit configuration with no default, and a value that resolves to a
// wildcard, a LAN address or a public one is refused BEFORE the socket opens, naming
// which it was.
//
// LAN is refused deliberately, and it is the case people will argue about: 192.168.1.5
// is not "public", but the network it is on is a coffee shop's. The two transports
// docs/mobile.md sanctions both land inside this rule — Tailscale gives a 100.64/10
// address, and Cloudflare Tunnel's cloudflared connects to loopback — so nothing that is
// supposed to work needs the hole.
const CGNAT = { net: [100, 64, 0, 0], bits: 10 };          // Tailscale's IPv4 range
const TS6 = 'fd7a:115c:a1e0';                              // ...and its IPv6 prefix, /48
function v4parts(a) { const p = a.split('.').map(Number); return p.length === 4 && p.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null; }
function inNet(p, { net: n, bits }) {
  const to = (x) => ((x[0] << 24) | (x[1] << 16) | (x[2] << 8) | x[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (to(p) & mask) === (to(n) & mask);
}
export function classifyAddr(addr) {
  const a = String(addr == null ? '' : addr).trim().replace(/^\[|\]$/g, '');
  if (!a) return { kind: 'empty', why: 'no bind address configured' };
  if (a === '*' || a === '0' || a === '0.0.0.0' || a === '::' || a === '::0')
    return { kind: 'wildcard', why: `'${a}' is a wildcard — it listens on every interface, including whatever network you are on` };
  const zoneless = a.replace(/%.*$/, '');
  if (net.isIPv4(zoneless)) {
    const p = v4parts(zoneless);
    if (p[0] === 127) return { kind: 'loopback' };
    if (inNet(p, CGNAT)) return { kind: 'tailnet' };
    if (p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168))
      return { kind: 'lan', why: `${a} is a private LAN address — reachable by everything else on that network, which away from home is somebody else's` };
    if (p[0] === 169 && p[1] === 254) return { kind: 'linklocal', why: `${a} is link-local` };
    if (p[0] >= 224) return { kind: 'multicast', why: `${a} is not a unicast address` };
    return { kind: 'public', why: `${a} is a public address — this endpoint is remote code execution and must never be publicly routable` };
  }
  if (net.isIPv6(zoneless)) {
    const low = zoneless.toLowerCase();
    if (low === '::1') return { kind: 'loopback' };
    const m = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);   // v4-mapped: judge it as v4
    if (m) return classifyAddr(m[1]);
    if (low.startsWith(TS6)) return { kind: 'tailnet' };
    if (/^fe[89ab]/.test(low)) return { kind: 'linklocal', why: `${a} is link-local` };
    if (/^f[cd]/.test(low)) return { kind: 'lan', why: `${a} is a private (ULA) address outside Tailscale's ${TS6}::/48 range` };
    if (low.startsWith('ff')) return { kind: 'multicast', why: `${a} is not a unicast address` };
    return { kind: 'public', why: `${a} is a public address — this endpoint is remote code execution and must never be publicly routable` };
  }
  return { kind: 'name', why: `'${a}' is not an IP literal` };
}
const BINDABLE = new Set(['loopback', 'tailnet']);

// Every address this machine actually has, so a refusal can name the candidates rather
// than leaving someone to guess (and so a tailnet address configured while tailscaled is
// down fails with THAT, not with a bare EADDRNOTAVAIL).
function localAddrs() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifs)) for (const a of list || [])
    out.push({ iface: name, address: a.address.replace(/%.*$/, ''), family: a.family, kind: classifyAddr(a.address).kind });
  return out;
}

// A hostname is allowed in the config (MagicDNS names are the natural thing to write),
// but it is only as good as what it resolves to — so resolve it and judge EVERY answer.
// One public A record among them is enough to refuse: that is the address a bug would
// pick.
async function resolveBind(addr) {
  const c = classifyAddr(addr);
  if (c.kind !== 'name') return { addrs: [{ address: String(addr).trim().replace(/^\[|\]$/g, ''), ...c }] };
  let res;
  try { res = await dns.promises.lookup(addr, { all: true, verbatim: true }); }
  catch (e) { return { error: `cannot resolve bind '${addr}': ${e.code || e.message}` }; }
  if (!res.length) return { error: `bind '${addr}' resolved to nothing` };
  return { addrs: res.map(r => ({ address: r.address, ...classifyAddr(r.address) })) };
}

// The preflight. Returns {ok} or {ok:false, why:[…]}, and is deliberately callable
// without a tailnet present — the wildcard refusal is the half that must work on a
// machine where Tailscale has never been installed, because that is the machine where
// somebody reaches for 0.0.0.0 to "just make it work".
export async function assertBindable(bind, { requireLocal = true } = {}) {
  const why = [];
  const r = await resolveBind(bind);
  if (r.error) return { ok: false, why: [r.error] };
  for (const a of r.addrs) {
    if (!BINDABLE.has(a.kind)) {
      why.push(a.why || `${a.address} is a ${a.kind} address`);
      continue;
    }
    if (requireLocal) {
      const mine = localAddrs().some(l => l.address.toLowerCase() === a.address.toLowerCase());
      if (!mine) why.push(`${a.address} is not on any interface of this machine` +
        (a.kind === 'tailnet' ? ' — is tailscaled running and signed in? (`tailscale ip -4`)' : ''));
    }
  }
  return why.length ? { ok: false, why, addrs: r.addrs } : { ok: true, addrs: r.addrs };
}

// §11.1: "Funnel stays off — that is the single setting that would undo §5, and it should
// be asserted, not remembered." Funnel is the Tailscale feature that publishes a service
// to the open internet; with it on, every layer above becomes decoration. So: assert it,
// and be honest when we cannot. A missing CLI is reported as UNVERIFIED rather than
// silently treated as a pass — this machine has no Tailscale yet, and a check that
// quietly succeeds because the tool is absent is the worst of the three outcomes.
function serveStatus() {
  let out;
  try {
    out = execFileSync('tailscale', ['serve', 'status', '--json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  } catch (e) {
    if (e.code === 'ENOENT') return { checked: false, why: 'tailscale CLI not installed' };
    return { checked: false, why: `tailscale serve status failed: ${(e.stderr || e.message || '').toString().trim().split('\n')[0]}` };
  }
  let j;
  try { j = JSON.parse(out || '{}'); } catch { return { checked: false, why: 'tailscale serve status returned no JSON' }; }
  return { checked: true, json: j };
}
function funnelState() {
  const st = serveStatus();
  if (!st.checked) return st;
  const j = st.json;
  const af = j?.AllowFunnel || {};
  const on = Object.entries(af).filter(([, v]) => v).map(([k]) => k);
  return { checked: true, on };
}

// ── where a phone would go, and the window it would enrol through ───────────
// Asked of Serve when somebody asks for a QR, and kept for a minute: the sheet polls while it
// is open, and a poll must not run a CLI. A status that could not be read is kept as null.
let serveSeen = null;
function serveKnown() {
  if (!serveSeen || now() - serveSeen.at > 60) {
    const st = serveStatus();
    serveSeen = { at: now(), json: st.checked ? st.json : null };
  }
  return serveSeen.json;
}
let configuredDown = false;                // the daemon's own: the configured listener is not up
const phoneAt = (c) => phoneAddress(c, { serve: serveKnown(), up: !configuredDown });
// ONE USE, enroll_ttl, and one window at a time: opening one replaces whatever was open.
// `wid` names the window to the sheet that polls it, and is random: nothing derived from the
// code is ever handed back. `by` is the enrolled device that opened it from the app, and the
// passkey made through the window carries it.
//   `kind` says which door opened it: 'desk' (this computer's own app, POST /api/desk-enrol),
// 'phone' (Connect a phone) or 'terminal' (`fleet-serve enroll`). A desk window never takes a
// phone's place (/api/desk-enrol), and the notice an enrolment leaves (enrolNotice) says how the
// device came in. `first` marks a window local trust opened ALONE, because no passkey was
// enrolled here yet: register refuses it once one has been (enrolRefusal).
function openEnrolment(c, id, by = null, kind = 'terminal', first = false) {
  const code = enrolCode();
  c.enroll = { id, code_sha256: sha256(normCode(code)), exp: now() + (c.enroll_ttl || 900), wid: rand(9), kind,
               ...(first ? { first: true } : {}), ...(by ? { by } : {}) };
  saveConfig(c);
  return { code, exp: c.enroll.exp };
}
// IS A PASSKEY ENROLLED ON THIS INSTALL: a client that is not revoked and holds one. A revoked
// client's are dropped when it is revoked, a relay phone still pairing holds none until its
// passkey lands, and a paired machine is not a client at all (peers.json), so none of the three
// counts. This is the line local trust stops at: before it, this computer's own app may open the
// windows that make a lasting device (the first passkey has to come from somewhere, and the person
// at their own computer is who makes it); after it, each window takes a passkey touched for it.
const passkeyEnrolled = (c) => (c.clients || []).some(x => !x.revoked && (x.creds || []).length > 0);
// EVERY NEW PASSKEY IS TOLD TO THE OWNER'S OTHER DEVICES (web/ui/enrol-notice.jsx), whichever
// door it came through: a register with a code (/api/auth/register) or a relay phone's pairing
// (relayHooks register). Kept here, in serve.json, so every device that opens finds the same one
// until somebody answers it, and the answer clears it for all of them. The first passkey on an
// install with nobody else to tell makes none. A notice names the device by what this server
// knows of it: its client id, or the name a relay phone gave; `cred` is the first characters of
// its credential id, which is how this computer's own app, on local trust and so with no client
// id of its own, tells the notice about ITSELF and does not show it (a session is told by id).
function enrolNotice(c, cl, cred, { how, name = '' } = {}) {
  if (!(c.clients || []).some(x => x.id !== cl.id && !x.revoked && (x.creds || []).length)) return null;
  const kind = how === 'desk' ? 'computer' : how === 'pair' || how === 'relay' ? 'phone'
    : /^desk(-|$)/.test(cl.id) ? 'computer' : /^(phone|relay)(-|$)/.test(cl.id) ? 'phone' : 'device';
  const n = { id: rand(9), client: cl.id, cred: String(cred.id || '').slice(0, 12), kind,
              name: String(name || cl.name || cl.id).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64), how, at: now() };
  c.notices = [...noticesLive(c), n].slice(-20);
  return n;
}
// The notices still worth showing: about a client that is still there and not revoked. A device
// revoked some other way (the terminal, Settings) has nothing left to ask about.
const noticesLive = (c) => (c.notices || []).filter(n => (c.clients || []).some(x => x.id === n.client && !x.revoked));
// REVOKE, the one way: the terminal's `fleet-serve revoke` and a notice's "Remove it" both come
// here, so every check and every drop is the same whichever asked. `relay` follows a relay phone
// to its device record too (relayDropDevice), which the notice asks for and the terminal never has
// (it has `relay revoke` for that).
function revokeClient(id, { who = null, ip = 'cli', relay = false } = {}) {
  const c = loadConfig();
  const x = c.clients.find(y => y.id === id);
  if (!x) return { error: `no client '${id}' (see: fleet-serve clients)` };
  if (relay && x.relay) {
    const r = relayDropDevice(x.relay, `removed from ${who || 'a notice'}`);
    const cc = loadConfig();
    cc.notices = (cc.notices || []).filter(n => n.client !== id);
    saveConfig(cc);
    return { ok: true, sessions: r.sessions, push: 0 };
  }
  // Drop the CREDENTIALS: with one token, minted only by an assertion, the enrolled
  // passkey is the device identity, so removing it is what stops a lost phone getting
  // another token. The row stays, marked revoked — the record of which device this was
  // is the thing you want afterwards.
  x.revoked = true; x.creds = []; x.revoked_at = now();
  // AND ITS PUSH. A revoked phone that kept receiving would be the one place fleet
  // state still reached a device that can no longer read it — a lock screen is a
  // surface too. allSubs() skips revoked clients as well, so this holds even if a row
  // survives somewhere.
  const push = (x.push || []).length;
  delete x.push;
  // AND THE KEY ITS LAST LIST IS SEALED WITH (/api/list-key). The lost phone's copy is then noise
  // for good, even if this id is enrolled again on another device.
  delete x.list_key;
  // AND A CODE IT OPENED from Connect a phone: still open, it would enrol the lost device's
  // successor for the rest of its 15 minutes.
  if (c.enroll && c.enroll.by === id) c.enroll = null;
  c.notices = (c.notices || []).filter(n => n.client !== id);
  saveConfig(c);
  const gone = dropPersistedSessions(id);
  for (const k of [...sessions.keys()]) if (sessions.get(k).client === id) sessions.delete(k);
  auditAppend({ ts: now(), client: who || id, ip, verb: 'revoke', subject: id, result: 'ran', output: 'token and passkeys removed' });
  return { ok: true, sessions: gone, push };
}
// A NEW CLIENT FOR EVERY PHONE THE SHEET CONNECTS, so each can be revoked alone. A revoked id
// is skipped like a live one: enrolling into it would clear the revocation.
function nextPhoneId(c) {
  const taken = new Set((c.clients || []).map(x => x.id));
  let n = 1;
  while (taken.has(n === 1 ? 'phone' : `phone-${n}`)) n++;
  return n === 1 ? 'phone' : `phone-${n}`;
}
// ...and every passkey this computer's own app makes for itself (POST /api/desk-enrol) is a desk
// of its own, never a phone's name: the devices list (`fleet-serve clients`) says which is which.
function nextDeskId(c) {
  const taken = new Set((c.clients || []).map(x => x.id));
  let n = 1;
  while (taken.has(n === 1 ? 'desk' : `desk-${n}`)) n++;
  return n === 1 ? 'desk' : `desk-${n}`;
}
// Why a code does not open the window, or null when it does. The reason is for the words on
// the phone: a code that was scanned and refused has to say which thing happened to it. What is
// let in is unchanged — an open window and its code.
function enrolRefusal(c, code) {
  const pend = c.enroll;
  const h = typeof code === 'string' ? sha256(normCode(code)) : '';
  const open = !!pend && pend.exp > now();
  // A WINDOW LOCAL TRUST OPENED ALONE, before any passkey existed, is good only while none does.
  // Opened, then a passkey enrolled some other way, and it would be local trust minting a second
  // passkey after the first: the thing the first-run rule is there to stop. Checked here, so the
  // `check` a phone asks before Face ID is refused the same way, and the window is closed.
  if (open && pend.first && passkeyEnrolled(c) && h && sameSecret(h, pend.code_sha256))
    return { reason: 'enrolled', text: 'this code was opened on this computer before any passkey was set up, and one has been since — open a new one from a device that has a passkey, or from the terminal (fleet-serve enroll)' };
  if (open && h && sameSecret(h, pend.code_sha256)) return null;
  const reason = h && c.enroll_used && sameSecret(h, c.enroll_used) ? 'used'
    : h && pend && !open && sameSecret(h, pend.code_sha256) ? 'expired'
    : open ? 'wrong' : 'closed';
  return { reason, text: open
    ? 'wrong or missing enrolment code — send it as `code` in the register body (fleet-serve enroll printed it)'
    : 'no enrolment is open. On the Mac: fleet-serve enroll <client-id> — it prints a one-time code' };
}

// ── audit: append-only, hash-chained, and surfaced where somebody reads it ────
// §12: "an unread log is a compliance gesture." So every mutating request writes twice —
// a JSONL row here, and a row in the TARGET fleet's inbox, which is the feed a lead
// already drains with fleet-inbox and which the grid already shows.
//
// The chain and its lock live in lib/audit.mjs, because this daemon is not the file's only
// writer: `enroll`, `revoke` and `pair` append from a terminal, and a session's fleet tools
// append when they act on a paired machine (mcp/fleet-remote.mjs). Each of them computing
// `prev` its own way is how an ordinary call would break the chain.
// A row from a relay tunnel says so: its `ip` is `relay:<device>` (requestHandler), and the
// columns below make that searchable without parsing the address.
function auditAppend(row) {
  if (typeof row.ip === 'string' && row.ip.startsWith('relay:')) row = { ...row, via: 'relay', device: row.ip.slice(6) };
  return appendAudit(AUDIT, row);
}
export function auditVerify(file = AUDIT) { return verifyAudit(file); }

// The inbox is TSV: <ts>\t<session>\t<event>\t<detail>, read by fleet-inbox with
// IFS=$'\t'. Tab is IFS-whitespace, so an EMPTY field there collapses and shifts every
// later column left (CLAUDE.md's oldest trap) — hence the '-' fallbacks below. And the
// row goes to the TARGET's fleet dir and socket, not ours: another profile is another
// directory, and a row written to the wrong one is invisible with nothing to grep.
// `remote` for a session on a paired machine (pairAuth's client.agent): MOBILE over a lead's
// send from the other machine told this fleet's lead a phone had done it.
function inboxRow(t, session, detail, event = 'mobile') {
  if (!t) return;
  const dir = path.join(t.cfg, 'fleet');
  const clean = (s, n) => (String(s ?? '').replace(/[\t\r\n]+/g, ' ').trim() || '-').slice(0, n);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${t.sock}.inbox`),
      `${now()}\t${clean(session, 40)}\t${event}\t${clean(detail, 300)}\n`);
  } catch (e) { log('audit: could not write inbox row:', e.message); }
}

// ── WebAuthn, by hand ───────────────────────────────────────────────────────
// §5 wants a passkey rather than a password: a password typed twenty times a day
// converges on something short, autofills from a manager on the very unlocked phone that
// is the threat, and is replayable. A passkey is bound to the secure enclave and cannot
// be copied off the device.
//
// There is no library, because there are no libraries here — ghostfleet has zero
// dependencies and that is the reason the client is a PWA at all (§6). So: a subset CBOR
// reader for the two structures WebAuthn actually hands us, COSE -> JWK (node has
// imported JWK since v15, which spares a DER writer), and the assertion check itself.
//
// WHAT IS DELIBERATELY NOT VERIFIED: the attestation STATEMENT. We are our own relying
// party with one user, and platform authenticators return `none` attestation by default;
// verifying a cert chain would tell us which vendor made the enclave, which is not a
// question anything here asks. What IS verified on every assertion is the part that
// matters: our challenge, our origin, our rpId, the user-presence flag, a non-regressing
// signature counter, and the signature itself.
function cborRead(b, r) {
  const ib = b[r.i++], mt = ib >> 5, ai = ib & 31;
  let len;
  if (ai < 24) len = ai;
  else if (ai === 24) len = b[r.i++];
  else if (ai === 25) { len = b.readUInt16BE(r.i); r.i += 2; }
  else if (ai === 26) { len = b.readUInt32BE(r.i); r.i += 4; }
  else if (ai === 27) { len = Number(b.readBigUInt64BE(r.i)); r.i += 8; }
  else throw new Error('cbor: indefinite lengths are not used by WebAuthn');
  switch (mt) {
    case 0: return len;
    case 1: return -1 - len;
    case 2: { const s = b.subarray(r.i, r.i + len); r.i += len; return s; }
    case 3: { const s = b.toString('utf8', r.i, r.i + len); r.i += len; return s; }
    case 4: { const a = []; for (let k = 0; k < len; k++) a.push(cborRead(b, r)); return a; }
    case 5: { const m = new Map(); for (let k = 0; k < len; k++) { const key = cborRead(b, r); m.set(key, cborRead(b, r)); } return m; }
    case 6: return cborRead(b, r);                       // tag: the value follows
    case 7:
      if (len === 20) return false;
      if (len === 21) return true;
      if (len === 22) return null;
      throw new Error('cbor: unsupported simple/float value');
    default: throw new Error('cbor: bad major type');
  }
}
export function cborDecode(buf) { const r = { i: 0 }; const value = cborRead(buf, r); return { value, end: r.i }; }

// authData: rpIdHash(32) flags(1) signCount(4) [aaguid(16) credIdLen(2) credId COSEKey]
export function parseAuthData(b) {
  if (b.length < 37) throw new Error('authenticatorData too short');
  const out = { rpIdHash: b.subarray(0, 32), flags: b[32], signCount: b.readUInt32BE(33) };
  out.up = !!(out.flags & 0x01); out.uv = !!(out.flags & 0x04); out.at = !!(out.flags & 0x40);
  if (out.at) {
    if (b.length < 55) throw new Error('attested credential data truncated');
    const idLen = b.readUInt16BE(53);
    out.credId = b.subarray(55, 55 + idLen);
    const { value } = cborDecode(b.subarray(55 + idLen));
    out.cose = value;
  }
  return out;
}
export function coseToJwk(cose) {
  const g = (k) => cose.get(k);
  const kty = g(1), alg = g(3);
  if (kty === 2) {
    if (g(-1) !== 1) throw new Error(`unsupported EC curve ${g(-1)} (only P-256)`);
    return { jwk: { kty: 'EC', crv: 'P-256', x: b64u(g(-2)), y: b64u(g(-3)) }, alg: alg ?? -7 };
  }
  if (kty === 3) return { jwk: { kty: 'RSA', n: b64u(g(-1)), e: b64u(g(-2)) }, alg: alg ?? -257 };
  throw new Error(`unsupported key type ${kty}`);
}
const ALG_OK = new Set([-7, -257]);
function verifySig(jwk, alg, data, sig) {
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const v = crypto.createVerify('sha256');
  v.update(data);
  return v.verify(alg === -257 ? { key, padding: crypto.constants.RSA_PKCS1_PADDING } : key, sig);
}

// The clientData checks that are the same for a registration and an assertion.
//
// The challenge is looked up FROM the assertion rather than passed alongside it: the
// client (web/passkey.js) fetches a challenge, hands the raw bytes to
// navigator.credentials, and posts back what the authenticator signed — there is no
// challenge id in that round trip, and inventing one would have been a contract change
// for nothing. What matters is unchanged: the challenge has to be one WE issued, still
// live, and NOT YET USED. takeChallenge consumes it, because a replayed assertion is
// exactly what somebody with a copy of the traffic would send.
// ── which listener a request arrived on, and what it may accept ─────────────────
// Two sockets, two relying parties. The configured bind (the tailnet) is the phone's, with
// the rp_id and origins in serve.json. The second is 127.0.0.1 on the same port, so the
// Mac itself can open http://localhost:<port> without Tailscale — a secure context with no
// TLS, which is the one http:// origin WebAuthn accepts — and it is its own rp_id,
// 'localhost', because a passkey is bound to the rp_id it was made for and one made at the
// tailnet name cannot be asserted at localhost anyway.
//
// NOTHING CROSSES. A request is judged by the scope of the socket it came in on and by
// nothing it says about itself: Origin, clientData.origin, the authenticator's rpIdHash,
// the challenge, the credential and the session token each belong to one listener, so an
// assertion made at localhost is refused on the tailnet and the reverse, and a token minted
// on one is dead on the other. Any process on the Mac can reach 127.0.0.1, which is why
// direct localhost trust is decided separately below, including the caller's uid on Linux and
// on a Mac.
//
// `ls` absent means the configured listener, which is what every caller was before there
// were two.
export const LOCAL_BIND = '127.0.0.1';
export const LOCAL_RP = 'localhost';
//   THE THIRD LISTENER IS THE RELAY'S (docs/relay.md §9), and it is a listener in exactly this
// sense: a tunnel stamps its own frozen identity on every request it carries, and nothing the
// phone sends can change it. Its rp_id and origin are the bootstrap's host (relay.json's
// client_origin), because that is the page the phone's passkey was made on. It is never local
// trust, whatever the request looks like.
const scopeOf = (c, ls) => ls && ls.relay ? relayScope()
  : ls && ls.local
  ? { rp_id: LOCAL_RP, origins: [`http://${LOCAL_RP}:${ls.port}`], local: true }
  : { rp_id: c.rp_id, origins: c.origins || [], local: false };
// What a credential or session was made on. Rows written before there were two listeners
// carry no tag, and every one of them was made on the configured listener.
const rpOfRow = (c, row) => (row && row.rp_id) || c.rp_id;

function checkClientData(raw, c, expectType, ls) {
  let cd;
  try { cd = JSON.parse(raw.toString('utf8')); } catch { return { error: 'clientDataJSON is not JSON' }; }
  if (cd.type !== expectType) return { error: `clientData type is '${cd.type}', expected '${expectType}'` };
  const { origins, rp_id } = scopeOf(c, ls);
  if (!origins.includes(cd.origin)) return { error: `origin '${cd.origin}' is not in this listener's origins (${origins.join(', ') || 'none configured'})` };
  if (cd.crossOrigin === true) return { error: 'cross-origin assertion refused' };
  if (typeof cd.challenge !== 'string') return { error: 'no challenge in clientDataJSON' };
  const ch = takeChallenge(cd.challenge, rp_id, ls?.relay ? ls.session : null);
  if (!ch) return { error: 'that challenge is not one this listener issued, or it has expired or already been used' };
  return { ch };
}

// ── live state: challenges, sessions, force gates, rate limits ────────────────
// All in memory and all short-lived. SESSIONS ALONE OUTLIVE A RESTART (persistSessions
// below): every deploy restarts this daemon, and "every deploy logs the phone out" was a
// Face ID prompt per deploy for nothing — the token was no less the owner's for the
// process having been replaced. Challenges, gates and buckets are seconds-long and lose
// nothing by being forgotten.
const challenges = new Map();   // challenge string -> { exp }
const sessions = new Map();     // sha(token) -> { client, exp, born, purpose }
const declined = new Map();     // "<key>" -> exp: a removal the gates refused, once
const buckets = new Map();      // "<name>:<key>" -> { n, resetAt }

function sweep() {
  const t = now();
  for (const [k, v] of challenges) if (v.exp <= t) challenges.delete(k);
  for (const [k, v] of sessions) if (v.exp <= t || !sessionClientLive(v)) { sessions.delete(k); sessionsDirty(); }
  for (const [k, v] of declined) if (v <= t) declined.delete(k);
  for (const [k, v] of buckets) if (v.resetAt <= t) buckets.delete(k);
}

// Fixed-window counters. §5 asks for rate limiting "because a token that leaks should be
// slow to exploit", and the windows are sized for what each one protects: `auth` is the
// one somebody guessing at a passkey or an enrolment code grinds against, `write` bounds
// how much damage a live session can do per minute, `read` is generous because the phone
// polls, and `challenge` only caps a table of single-use random strings.
function rateBucket(name, key) {
  const c = loadConfig(), win = c.rate.window || 60;
  const k = `${name}:${key}`, t = now();
  let b = buckets.get(k);
  if (!b || b.resetAt <= t) { b = { n: 0, resetAt: t + win }; buckets.set(k, b); }
  return { b, limit: c.rate[name] ?? 60, t };
}
function rateOk(name, key, res) {
  const { b, limit, t } = rateBucket(name, key);
  b.n++;
  if (b.n > limit) {
    res.setHeader('Retry-After', String(b.resetAt - t));
    return false;
  }
  return true;
}
// THE `auth` BUCKET COUNTS FAILURES, NOT ATTEMPTS. It used to count every request to
// /api/auth/* — challenges included — at 10 a minute, so a phone whose ceremony never
// reached the sensor spent the owner's whole minute fetching challenges it could not use:
// measured, twenty GET /api/auth/challenge and not one assert, then nine 429s in a row, and
// the owner locked out by tapping. A challenge proves nothing and costs one map entry, so
// it has a bucket of its own; what a brute force actually needs is many WRONG answers, so
// only a refused register or assert spends this one (counted where the response finishes,
// below). A full bucket still refuses the next attempt before it is looked at.
function rateRoom(name, key, res) {
  const { b, limit, t } = rateBucket(name, key);
  if (b.n < limit) return true;
  res.setHeader('Retry-After', String(b.resetAt - t));
  return false;
}

const CHALLENGE_TTL = 120;
// `session` is set for a challenge handed out inside a relay tunnel: the Noise handshake hash of
// that one session. An assertion over that challenge is good in that session and refused in any
// other, so one lifted out of a tunnel (a log, a crash report, a copied screen) opens nothing.
function newChallenge(rp, session = null) {
  const challenge = rand(32);
  challenges.set(challenge, { exp: now() + CHALLENGE_TTL, rp, session });
  // A challenge is cheap and unauthenticated to ask for, so cap the table rather than
  // let anyone who can reach the port grow it without limit.
  if (challenges.size > 512) for (const k of challenges.keys()) { challenges.delete(k); if (challenges.size <= 256) break; }
  return challenge;
}
function takeChallenge(ch, rp, session = null) {
  const c = challenges.get(ch);
  if (!c || c.exp <= now()) return null;
  challenges.delete(ch);                                  // single use, always
  return c.rp === rp && (c.session || null) === (session || null) ? c : null;   // ...and spent even when refused
}

// ONE TOKEN, and a passkey assertion is the only thing that mints it.
//
// docs/mobile.md §5 describes two — a bearer token identifying the enrolled client, and
// a short-lived session token the assertion mints — and web/api.js sends one
// `Authorization: Bearer`. They are reconciled rather than reduced: this token is the
// session token, it is bound to one enrolled credential, it dies after session_ttl
// (15 minutes) WITHOUT A REQUEST, and nothing hands one out without a verified signature.
// So the property §5 actually insists on holds exactly — "the API rejects any request
// without a live one", and `curl` cannot walk past the lock because there is no long-lived
// secret to walk past with. The device identity §5 wants revocable is the enrolled
// CREDENTIAL, and `fleet-serve revoke <id>` is the one action that drops it and every
// token it minted, persisted ones included.
//
// AN IDLE WINDOW, NOT A FIXED ONE. The expiry used to be fifteen minutes from Face ID and
// nothing moved it, so the owner was locked out mid-use a quarter of an hour after every
// unlock — serve.log shows it as a 401 on /api/grid right after a stretch of 200s. Now
// every authenticated request (the visible app's own polls included) pushes exp to
// now + ttl. What that costs is bounded the same way: a stolen token is good until it has
// gone unused for fifteen minutes, which a thief using it never lets happen — and that is
// exactly why revocation is immediate and does not wait for the window. There is no
// absolute cap, by decision: an app in use should never ask for a face mid-sentence.
// `via: 'relay'` marks a token minted inside a tunnel: good only inside a tunnel of the device
// that minted it (api() below), and never on the other listeners.
function mintSession(clientId, purpose = 'open', rp_id = loadConfig().rp_id, via = null) {
  const c = loadConfig(), tok = rand(32), ttl = c.session_ttl || 900;
  sessions.set(sha256(tok), { client: clientId, born: now(), exp: now() + ttl, purpose, rp_id, ...(via ? { via } : {}) });
  persistSessions();                                      // a mint is worth a write NOW
  return { token: tok, ttl, expires_at: now() + ttl };
}
function liveSession(tok, rp_id = loadConfig().rp_id) {
  if (!tok) return null;
  const k = sha256(tok), s = sessions.get(k);
  if (!s || s.exp <= now()) return null;
  // A token is good on the listener that minted it and nowhere else. Refused, not deleted:
  // it is still its owner's on the right socket.
  if (rpOfRow(loadConfig(), s) !== rp_id) return null;
  // Revoked between two requests: the token dies with the client, which is what makes
  // revocation land on a RUNNING daemon instead of at the next restart. Deleted, not just
  // refused, so the persisted copy goes on the next flush.
  if (!sessionClientLive(s)) { sessions.delete(k); sessionsDirty(); return null; }
  // THE SLIDE. Only a request that has already proved the token live moves it — an
  // expired one stays expired, so a 401 is final and the phone asserts again.
  const exp = now() + (loadConfig().session_ttl || 900);
  if (exp > s.exp) { s.exp = exp; sessionsDirty(); }
  return { ...s, cl: clientById(s.client) };
}
// born <= revoked_at: a token minted BEFORE the revoke. Without this, `revoke` and then
// `enroll` of the same client id (which clears `revoked`) would bring every pre-revoke
// token back to life — and with sessions on disk that is no longer only a same-process
// race, it is any token the file still held.
function sessionClientLive(s) {
  const cl = clientById(s.client);
  return !!cl && !cl.revoked && !(s.born <= (cl.revoked_at || 0));
}

// ── sessions on disk ──────────────────────────────────────────────────────
// Hashes only, as the Map holds them: the file is sha256(token) -> {client, born, exp},
// so reading it opens nothing — there is no token in it to send. 0600 beside serve.json.
//
// WRITTEN LAZILY. A slide happens on every request and the phone polls every few seconds,
// so a write per request would be a disk write per poll to record that a deadline moved by
// five seconds. A mint writes at once (that one would cost a Face ID to lose); a slide
// marks the table dirty and is flushed within SESSIONS_FLUSH, and on SIGTERM. A crash loses
// at most that much of the slide: the token comes back a few seconds shorter, never longer.
const SESSIONS_FLUSH = 5000;
let sessionsTimer = null;
function sessionsDirty() {
  if (sessionsTimer) return;
  sessionsTimer = setTimeout(() => { sessionsTimer = null; persistSessions(); }, SESSIONS_FLUSH);
  sessionsTimer.unref?.();
}
function persistSessions() {
  if (sessionsTimer) { clearTimeout(sessionsTimer); sessionsTimer = null; }
  const t = now(), out = {};
  for (const [k, v] of sessions) if (v.exp > t && sessionClientLive(v)) out[k] = v;
  try {
    fs.mkdirSync(path.dirname(SESSIONS), { recursive: true });
    const tmp = `${SESSIONS}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, SESSIONS);
    try { fs.chmodSync(SESSIONS, 0o600); } catch {}
  } catch (e) { log(`sessions: could not persist to ${SESSIONS}: ${e.message}`); }
}
// Expired rows and rows of a revoked client are dropped on the way IN, so a file that sat
// through a revoke while no daemon was running cannot hand anything back.
function loadSessions() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(SESSIONS, 'utf8')) || {}; }
  catch (e) { if (e.code !== 'ENOENT') log(`sessions: ${SESSIONS} unreadable (${e.message}) — starting with none`); }
  const t = now();
  let kept = 0, dropped = 0;
  for (const [k, v] of Object.entries(raw)) {
    const ok = /^[0-9a-f]{64}$/.test(k) && v && typeof v.client === 'string' &&
               Number.isFinite(v.exp) && Number.isFinite(v.born) && v.exp > t && sessionClientLive(v);
    if (ok) { sessions.set(k, { client: v.client, born: v.born, exp: v.exp, purpose: String(v.purpose || 'open'),
                                ...(typeof v.rp_id === 'string' && v.rp_id ? { rp_id: v.rp_id } : {}),
                                // A tunnel's token stays a tunnel's across a restart: dropping the
                                // mark would make it one the other listeners could weigh.
                                ...(v.via === 'relay' ? { via: 'relay' } : {}) }); kept++; }
    else dropped++;
  }
  if (dropped) persistSessions();
  return { kept, dropped };
}
// The CLI half of revoke: the daemon would drop these on its next request or sweep anyway
// (sessionClientLive), but "revoke kills persisted tokens" should be true of the file
// itself, including when no daemon is running to do it.
function dropPersistedSessions(clientId) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(SESSIONS, 'utf8')) || {}; } catch { return 0; }
  let n = 0;
  for (const [k, v] of Object.entries(raw)) if (v && v.client === clientId) { delete raw[k]; n++; }
  if (n) {
    const tmp = `${SESSIONS}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(raw) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, SESSIONS);
  }
  return n;
}
function clientById(id) { return loadConfig().clients.find(c => c.id === id) || null; }
// Their client identifies itself by credential id alone (localStorage holds `gf.cred`,
// which passkey.js is careful to say is not a secret) — so this resolves a client from
// the key that is about to sign, and the SIGNATURE is what authenticates it.
function clientByCredential(credId) {
  if (!credId) return null;
  for (const c of loadConfig().clients) {
    if (c.revoked) continue;
    if ((c.creds || []).some(x => x.id === credId)) return c;
  }
  return null;
}

// ── the verbs ───────────────────────────────────────────────────────────────
// §7: full parity, including spawn and stop --reclaim. A read-only phase was proposed
// and rejected — an app that reports a worker has been blocked on "Allow `pnpm test`?"
// since 9pm and cannot answer it has only described the problem more conveniently. So
// capability is fixed at parity and the controls are identity, confirmation and audit.
//
// KEYED ON THE MCP TOOL NAME, unchanged, because that is what web/api.js posts and what
// mcp/fleet-dispatch.mjs plans. One vocabulary end to end; no translation layer to drift.
//
// AND THIS TABLE IS THE ENFORCEMENT. web/api.js has a DESTRUCTIVE set of its own, and its
// own comment says what it is: a UI affordance deciding which taps ask for a fingerprint.
// `curl` does not run that file. So every rule below is checked here, on the tool name,
// and `fields` is an allowlist so a misspelt argument is refused BY NAME instead of
// silently dropped — the failure #38 exists for, where one dropped key reached a worker
// as the seven-character word "undefined".
//
// TWO TOOLS ARE HELD STRICTER THAN THE CLIENT ASKS. web/README.md says the passkey covers
// "spawn, stop, rename and removing a worktree" while api.js's set names only the first
// three, so fleet_worktree_remove would arrive unsigned — and that is the one verb §12
// calls load-bearing, the one that deletes a checkout. fleet_project_add is here for the
// same reason: with start:true it boots a master, which is running code. Being stricter
// than the document cannot be a weakening of it, but it does mean those two taps need
// api.js's DESTRUCTIVE set widened or they will be refused, naming why.
const TOOLS_ALLOWED = {
  fleet_list:            { fields: ['project'] },
  fleet_read:            { fields: ['project', 'session', 'n'] },
  fleet_worktrees:       { fields: ['project'] },
  fleet_inbox:           { fields: ['project', 'all'] },
  // What is still waiting in a session's queue. /api/session serves it decoded beside the
  // transcript; served here too because every MCP tool is either served or refused by name.
  fleet_queue:           { fields: ['project', 'session'] },
  fleet_projects:        { fields: [], noProject: true },
  // Every fleet at once, from files. A read, and one the Jarvis screen polls — so the
  // client always asks with peek:true (see /api/digest), and only Jarvis's own reads move
  // the 'since last look' stamp.
  fleet_digest:          { fields: ['json', 'peek'], noProject: true },
  // The fleet's memory: a read across every fleet and paired machine, so noProject — and its
  // project is `about`, which this daemon does not resolve or forward (acme-api@vm is
  // answered HERE, from the events this host already fetched over the pairing).
  fleet_know:            { fields: ['about', 'waiting', 'touched', 'find', 'history', 'since', 'until', 'at', 'json'], noProject: true },
  // after_turn: the composer's "send after this turn" — held until the running turn ends.
  // Without it a send to a working session goes into that turn (bin/fleet-send, "the queue").
  // why and anyway are a lead's (a session's tools on a paired machine, AGENT_ACTS below): the
  // brief's reason, and the follow-up on a task that shipped. The phone sends neither.
  // reply_ticket is that lead's reply_to, as the one-use ticket its machine issued (runVerb,
  // lib/reply-tickets.mjs); only a session on a paired machine may carry one.
  fleet_send:            { fields: ['project', 'session', 'prompt', 'after_turn', 'why', 'anyway', 'reply_ticket'], write: true, subject: 'session' },
  // lane: an answer does not wait in the write queue (`answerLane`, below, says why).
  fleet_answer:          { fields: ['project', 'session', 'text', 'no_enter', 'expect'], write: true, subject: 'session', lane: 'answer' },
  fleet_pause:           { fields: ['project', 'session'],                     write: true, subject: 'session' },
  // The Escape the desk presses, and nothing else — the lead takes it too (see the planner).
  fleet_interrupt:       { fields: ['project', 'session'],                     write: true, subject: 'session' },
  // Taking an undelivered prompt back out of the queue, so the phone can edit it. A write:
  // it removes a task somebody asked for, so it is audited like the send that queued it.
  fleet_unqueue:         { fields: ['project', 'session', 'prompt'],           write: true, subject: 'session' },
  // The ledger's two writes the owner makes from the list of what waits on them: ask the session
  // to EXPLAIN one item (a prompt, queued behind a running turn like any send), and ANSWER one
  // (an option tapped). A write on both counts: each changes the ledger and explain starts a turn.
  fleet_ledger:          { fields: ['project', 'session', 'verb', 'id', 'text', 'option'], write: true, subject: 'session' },
  fleet_resume:          { fields: ['project', 'session', 'prompt'],           write: true, subject: 'session' },
  // Waking starts a process; parking and un-parking do not. Same write class as the rest of
  // the session verbs, no passkey: it restores a conversation the fleet itself put to sleep.
  fleet_wake:            { fields: ['project', 'session'],                     write: true, subject: 'session' },
  // The same class as a wake, for the same reason: it restores the session's own
  // conversation, by id, under the name it already had — nothing new is created.
  fleet_reopen:          { fields: ['project', 'session'],                     write: true, subject: 'session' },
  // A REGISTERED PROJECT'S LEAD, by name, when it has none (fleet-project start). Narrower than
  // fleet_project_add — no path, so nothing can be registered, and no prompt — which is why it
  // takes no passkey where that one does: what it runs is the agent the owner chose when they
  // registered the project, in the folder they registered, and nothing tells it to do anything.
  // The class of a wake or a reopen, minus the conversation: and so it refuses a lead that one
  // of those would bring back (see the check in runVerb), rather than starting a new one over it.
  fleet_lead_start:      { fields: ['project'],                                write: true, subject: 'project' },
  fleet_spawn:           { fields: ['project', 'name', 'branch', 'from', 'prompt', 'why', 'model', 'effort', 'kind', 'role', 'at', 'reuse', 'force_new', 'ignore_disk'],
                           write: true, passkey: true, subject: 'name' },
  fleet_stop:            { fields: ['project', 'session', 'reclaim', 'force'], write: true, passkey: true, subject: 'session' },
  fleet_rename:          { fields: ['project', 'session', 'new_name'],         write: true, passkey: true, subject: 'session' },
  fleet_worktree_remove: { fields: ['project', 'path', 'branch', 'force'],     write: true, passkey: true, subject: 'path' },
  fleet_project_add:     { fields: ['path', 'name', 'profile', 'agent', 'start'], write: true, passkey: true, noProject: true, subject: 'name' },
  fleet_project_remove:  { fields: ['name'],                                   write: true, noProject: true, subject: 'name' },
  // NOT passkey-gated, and the line between the two is "does this run code". Adding a
  // project can boot a master (start:true), which is why it is; changing which CLI the
  // NEXT master will use writes one word into a text file and starts nothing. Gating it
  // would put Face ID in front of a preference, which is how a passkey stops meaning
  // anything on the taps that matter.
  fleet_project_agent:   { fields: ['name', 'agent'],                          write: true, noProject: true, subject: 'name' },
  fleet_project_model:   { fields: ['name', 'model'],                          write: true, noProject: true, subject: 'name' },
  // THE SWITCH AGENT SHEET (web/ui/session.jsx). It used to be refused here — "moving one
  // running session is a lead's call" — and the owner made it theirs: a session page lists
  // the Claude and Codex models and moves the session in place, its thread handed over
  // (lib/handoff.mjs). No passkey, for a wake's reason: nothing new is created, the session
  // keeps its name, worktree and branch, and its conversation goes with it. `message` is
  // what the owner typed to send with it, delivered after the handoff, untouched.
  fleet_model:           { fields: ['project', 'session', 'model', 'message'], write: true, subject: 'session' },
  // The left-out part of a handoff, by item number. A read, like /api/session beside it.
  fleet_history:         { fields: ['project', 'session', 'agent', 'from', 'to', 'max'] },
};
// `branch` is accepted on fleet_worktree_remove and thrown away: web/api.js sends it so
// its fixture backend can name the branch in a refusal. Silently ignoring an argument is
// how a real one gets lost, so it is declared here and dropped deliberately.
const IGNORED = new Set(['fleet_worktree_remove.branch']);

// The eight verbs web/README.md asks for that have no MCP tool. Two of them now do
// (fleet_worktree_remove, fleet_project_remove — both had an existing owner: fleet-clean
// and `fleet-project rm`). The rest are things the GRID does by writing a marker file
// from inside the TUI, and there is no command that owns those formats:
//
//   fleet_schedule       <sock>.<session>.sched (lib/sched-marker.mjs), with the pid of the
//                        bin/fleet-schedule it starts. That command takes its marker away again
//                        and does not write one, so called by itself it would set a schedule no
//                        card ever shows
//   fleet_label          <sock>.<session>.label
//   fleet_nudge          <sock>[.<session>].notify-lead[-off]
//   fleet_budget         the per-project budget-ceiling marker
//   fleet_order          <sock>.order plus the @cf_order tmux option
//   fleet_project_order  the projects list's own order
//
// I agree with the lean in the handoff — they should be real MCP tools, so agents get
// them too and they inherit #38's validation — and NOT by fleet-serve writing those
// markers itself, which would be a second writer of a format that lives inside
// fleet-grid.mjs, drifting silently the first time the grid changes one. The shape is:
// extract the writes into a command that owns them, then add the tools on top. That is a
// change to fleet-grid.mjs, which is another PR's live file this week, so it is its own
// piece of work rather than a rider on this one.
//
// Until then they are refused BY NAME with that reason, so the buttons behind them fail
// loudly. A 404 or a generic "unknown tool" would look like a typo in the client.
// A project's default model (lib/session-model.sh): `<cfg>/fleet/<sock>.model`, or null for none.
// Held to model_name_valid's charset, so the phone shows what a launch would actually use.
function projectModel(t) {
  try {
    const v = fs.readFileSync(path.join(t.cfg, 'fleet', `${t.sock}.model`), 'utf8').trim();
    return (v !== 'default' && /^[A-Za-z0-9._:/@\[\]-]{1,100}$/.test(v)) ? v : null;
  } catch { return null; }
}

const NOT_YET = {
  fleet_schedule: 'the schedule marker is written by the grid; bin/fleet-schedule by itself writes none, so no card would show the schedule',
  fleet_label: 'the card label is a marker file only fleet-grid.mjs writes',
  fleet_nudge: 'the notify-lead markers are written by the grid\'s settings screen',
  fleet_budget: 'the budget-ceiling marker is written by the grid\'s settings screen',
  fleet_order: 'the card order is <sock>.order plus a tmux option, both written by the grid',
  fleet_project_order: 'the projects order is written by the Projects screen',
  fleet_ghost: 'ghosts have their own routes, /api/ghosts (lib/ghosts.mjs) — the ones this tool\'s command calls',
};

const BOOLS = new Set(['all', 'no_enter', 'force_new', 'ignore_disk', 'reclaim', 'force', 'start', 'json', 'peek', 'waiting', 'after_turn', 'anyway']);

// Turn a request body into the arguments the shared planner takes, refusing anything the
// tool does not declare. Returns {args, t, v} or {error}.
function buildArgs(tool, rawArgs, scope = null) {
  const v = TOOLS_ALLOWED[tool];
  if (!v) {
    if (NOT_YET[tool])
      return { error: `${tool} is not an MCP tool yet — ${NOT_YET[tool]}. Adding it means giving those markers a command that owns them; it is deliberately not done by writing them from here.`, status: 501 };
    // "UNKNOWN" HAS TO MEAN UNKNOWN. Every name in the MCP tool list used to be either
    // served here or listed in NOT_YET, so this branch really was a typo — and then
    // fleet_companion arrived as an MCP tool with no phone surface, which this would have
    // called unknown to a caller holding the tool in its hand. The two sets are allowed to
    // differ; the message is not allowed to lie about which kind of no this is.
    if (TOOLS.some(t => t.name === tool))
      return { error: `${tool} is an MCP tool, but this daemon does not serve it — no phone surface uses it, so it is reachable from an agent's MCP client and not over HTTP.`, status: 501 };
    return { error: `unknown tool '${tool}' (this server serves: ${Object.keys(TOOLS_ALLOWED).join(', ')})` };
  }
  const a = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const args = {};
  for (const k of Object.keys(a)) {
    if (!v.fields.includes(k)) return { error: `${tool}: unknown argument '${k}' (accepts: ${v.fields.join(', ') || 'none'})` };
  }
  for (const f of v.fields) {
    if (f === 'project' || a[f] === undefined) continue;
    if (IGNORED.has(`${tool}.${f}`)) continue;
    if (BOOLS.has(f)) { if (typeof a[f] !== 'boolean') return { error: `${tool}: '${f}' must be true or false` }; args[f] = a[f]; continue; }
    if (f === 'n') {
      const n = Number(a.n);
      if (!Number.isInteger(n) || n < 1 || n > 500) return { error: `${tool}: 'n' must be an integer 1-500` };
      args.n = n; continue;
    }
    if (typeof a[f] !== 'string') return { error: `${tool}: '${f}' must be a string` };
    args[f] = a[f];
  }
  // §1 again: a fleet-scoped tool with no project would fall back to whatever fleet this
  // daemon's environment happens to name — which is nobody's intent and, for stop, is
  // somebody else's worktree. There is no "own fleet" here, so say so and refuse.
  let t = null;
  if (!v.noProject) {
    if (typeof a.project !== 'string' || !a.project)
      return { error: `${tool}: 'project' is required — fleet-serve is not inside a fleet, so there is no default one` };
    const rp = resolveProject(a.project, scope);
    if (rp.error) return { error: `${tool}: ${rp.error}` };
    t = rp.t;
    // THE TOOL LOOKS ITS PROJECT UP AGAIN (mcp/fleet-dispatch.mjs target), by name first and with no
    // scope. Two profiles can each have a project of one name, so the name alone would run in the
    // first of them, whichever was resolved here. Its socket is handed on when the name is not enough.
    args.project = projects().find(x => x.name === t.name)?.sock === t.sock ? t.name : t.sock;
  }
  return { args, t, v };
}

// ── running a verb ──────────────────────────────────────────────────────────
// Mutations run one at a time. A fleet is a thing you drive concurrently, and two
// simultaneous spawns racing on the same free worktree (or two stops on the same session)
// is a class of bug that costs a checkout to discover. Reads stay parallel.
let chain = Promise.resolve();
const serialize = (fn) => (chain = chain.then(fn, fn));
// AN ANSWER DOES NOT WAIT IN THAT QUEUE. A write can be waiting on the very prompt the answer is
// for: a ghost's start holds the queue while fleet-companion waits up to half a minute for its
// prompt, and on a machine where Claude has never run in bypass mode the first thing that session
// shows is Claude's consent ("No, exit" / "Yes, I accept"). The answer to it queued behind that
// start, so the sheet's buttons stayed busy for the whole wait, the start gave up on a prompt
// nobody could answer, and only then did the answer reach the pane. Answers take a lane of their
// own: one at a time among themselves, behind nothing else. What made writes one at a time does
// not apply to them: an answer presses keys on one pane, and fleet-answer reads that pane again
// immediately before it sends them (--expect), so an answer that lands after something else
// changed the pane is refused as "the prompt changed", never typed into the wrong screen.
let answerChain = Promise.resolve();
const answerLane = (fn) => (answerChain = answerChain.then(fn, fn));

// A removal the gates refused is what unlocks the force step, and nothing else is. Keyed
// off the commands' OWN refusal lines — fleet-stop prints "kept <path>", fleet-clean
// prints "keep <base> — <why>". If either line ever changes shape the force stops being
// offered, which is the safe direction for a detector to fail in: it declines to delete
// rather than deleting without the second step.
const REFUSED_RE = /^\s*(?:fleet-stop: kept |keep )/m;
const forceKey = (tool, args) => `${tool}:${args.project || '-'}:${args.session || args.path || '-'}`;

// fleet-send's failure lines are written for a terminal — `fleet-send: → master (not
// delivered: …)` — and the phone shows this text as a toast, so it leads with what the
// owner needs: that it did not reach the session. The reason stays, word for word. The line
// about a brief with no --why is advice to a lead, printed before the delivery is tried, and
// not a reason it failed, so it is not in the toast.
export function undeliveredText(session, out) {
  const why = String(out || '').split('\n').filter(l => !/^fleet-send: no --why\b/.test(l))
    .map(l => l.replace(/^fleet-send:\s*/, '').trim()).filter(Boolean)
    .map(l => l.replace(/^→ \S+ \((?:not delivered: )?(.*)\)$/, '$1')).join(' — ');
  return `did not reach ${session || 'the session'}: ${why || 'fleet-send failed and said nothing'}`;
}
// A PROMPT THAT OPENS WITH ONE OF OUR OWN UPLOAD PATHS IS NOT A COMMAND. The client before
// this one put a photo's path FIRST, so its message began with `/` and the mod refused to
// submit it as a slash command — every photo from that client failed. An installed PWA keeps
// running the client it cached until it is relaunched, so the server says it too, and says it
// narrowly: only a leading path under the attach directory of the project it is sent to gets a
// word in front, or under this server's own, where every profile's photos went before /api/attach
// followed the session's. Anything else that begins with `/` is still the owner typing a command,
// and is left for the mod to judge — the guard there is not loosened, it is simply not asked
// about a path.
export function unslashPhotoPrompt(prompt, t = null) {
  const p = String(prompt ?? '');
  const roots = [...(t ? [fleetDirFor(t)] : []), defaultFleetDir()].map(d => path.join(d, 'attach') + path.sep);
  return roots.some(r => p.startsWith(r)) ? `photo: ${p}` : prompt;
}

async function runVerb({ tool, rawArgs, client, ip, session, assertion }) {
  const began = new Date();
  // A SESSION ON THE PAIRED MACHINE (client.agent, set by pairAuth from the signed on-behalf
  // name). pairAuth already held it to AGENT_READS/AGENT_ACTS and the pairing's switch; asked
  // again here because this is where a verb actually runs, and a second caller of runVerb that
  // forgot the first check must not be the one that lets an agent past it.
  if (client.agent) {
    const why = agentRefuses('POST', '/api/verb', { tool }, client.pair);
    if (why) return { status: 403, json: { ok: false, text: why } };
  }
  const built = buildArgs(tool, rawArgs, scopeOfClient(client));
  if (built.error) return { status: built.status || 400, json: { ok: false, text: built.error } };
  const { args, t, v } = built;
  // CHOOSING A FOLDER STAYS ON THIS MACHINE: a worker started from the other one gets a new
  // worktree of the project's own checkout, never a folder that machine names.
  if (client.agent && tool === 'fleet_spawn' && args.reuse)
    return { status: 403, json: { ok: false, text: 'fleet_spawn: reuse names a folder on this machine, and choosing a folder does not cross — a worker started from another machine gets a new worktree of the project\'s own checkout' } };
  // AN ASK THAT WANTS ITS ANSWER BACK ON THE OTHER MACHINE (lib/reply-tickets.mjs). The session
  // there asked with reply_to; its machine kept who asked and sent only a one-use ticket. Written
  // down HERE, in the target's own fleet dir, is what the answer needs to find its way back: the
  // pairing to sign it with and the session the ask's signature named — not the asker's words, so
  // the reply cannot name somebody else. The target's Stop hook reads it (bin/fleet-paired-reply.mjs).
  // Only a session's ask carries one: the phone reads its answers on the pane it sent from.
  let peerReply = null;
  if (tool === 'fleet_send' && args.reply_ticket !== undefined) {
    const ticket = args.reply_ticket;
    delete args.reply_ticket;
    if (!client.agent || !client.pair || !/^cf-/.test(client.agent.sock) || client.agent.sess === '-')
      return { status: 403, json: { ok: false, text: 'fleet_send: reply_ticket is the reply_to of a session on a paired machine, and this request is not one' } };
    if (!RT.TICKET_OK.test(ticket)) return { status: 400, json: { ok: false, text: 'fleet_send: reply_ticket is not a reply ticket' } };
    const dir = path.join(t.cfg, 'fleet');
    try {
      RT.writePending(dir, { ticket, peer: client.pair.id, host: client.pair.label, peers: PEERS, audit: AUDIT,
                             to: `${client.agent.sock}/${client.agent.sess}`, project: t.name, session: args.session });
    } catch (e) { return { status: 500, json: { ok: false, text: `fleet_send: could not record where its answer goes, so nothing was sent: ${e.message}` } }; }
    peerReply = { ticket, dir };
  }
  // THE PEER'S INBOX IS READ, NOT DRAINED. fleet-inbox moves this fleet's "seen" mark as it
  // prints, and that mark is this machine's lead's: a session on the other machine reading it
  // would take the items out from under the lead they were for. --peek shows what is new without
  // moving it (and --all never moved it).
  if (client.agent && tool === 'fleet_inbox' && !args.all) args.peek = true;

  // §7: a biometric prompt at the moment of action, so a phone in someone else's hand is
  // not the same as a phone plus its owner. Enforced here, on the tool name.
  //   A SPAWN FROM A SESSION ON THE PAIRED MACHINE takes no passkey: there is no phone in that
  // call to hold one, and a passkey is bound to the machine it was made on. Its gate is the
  // pairing's agents switch, which only someone at THIS machine turns on (fleet-serve pair
  // --agents on), and the audit row says that was the gate (`confirmed: 'agents-switch'`).
  let forcing = null;
  if (v.passkey && !(client.agent && AGENT_ACTS.has(tool))) {
    if (!assertion)
      return { status: 401, json: { ok: false, text: `${tool} needs a fresh passkey assertion in X-Fleet-Assertion (§7: at the moment of action, not at the last unlock)`, needs: 'passkey' } };
    if (assertion.error) return { status: 401, json: { ok: false, text: assertion.error, needs: 'passkey' } };
    // ...and `f = remove anyway` is its OWN step, after a refusal it is answering. The
    // fresh assertion above is separate too: challenges are single-use, so the retry
    // cannot reuse the one the first attempt spent.
    if (args.force) {
      const k = forceKey(tool, args);
      if (!declined.has(k) || declined.get(k) <= now())
        return { status: 409, json: { ok: false, text: 'nothing to force: run it without force first and read why it declined. The grid only offers "f = remove anyway" on the refusal it is answering' } };
      forcing = k;
    }
  }
  if (forcing) declined.delete(forcing);   // one refusal buys exactly one force

  const subject = args[v.subject] || args.project || t?.name || '-';
  const summary = `${tool.replace(/^fleet_/, '')} ${Object.entries(args).filter(([k]) => k !== 'project')
    .map(([k, val]) => k === 'prompt' || k === 'text' ? `${k}=${redactCallback(String(val)).slice(0, 60)}` : `${k}=${val}`).join(' ')}`.trim();

  // human: THIS REQUEST IS THE OWNER, and fleet_answer is the one verb that asks. A key
  // pressed on a worker's permission dialog approves that worker's tool call, which
  // fleet-answer refuses from any agent; the phone is where he reads the dialog on the pane
  // view and taps the answer himself. The MCP server has no way to pass this — only a
  // request that reached runVerb with a passkey-minted session does.
  // A PHONE ANSWER NAMES THE PROMPT IT ANSWERS. The phone draws a pane it polled a moment
  // ago; the prompt on it may have been answered at the desk or timed out since, and then
  // "1" and Enter land in the composer as a MESSAGE. So an answer must carry the prompt's
  // fingerprint (served beside the pane by /api/pane), and fleet-answer re-captures and
  // compares immediately before send-keys. No fingerprint — an old cached client, or a
  // pane that showed no prompt — is refused here, before anything reaches tmux.
  if (tool === 'fleet_answer' && !(typeof args.expect === 'string' && args.expect))
    return { status: 409, json: { ok: false, changed: true,
      text: 'the prompt changed: the pane you answered was not showing a prompt (or this app is too old to say which one — reload it). Nothing was sent.' } };
  if (tool === 'fleet_send') args.prompt = unslashPhotoPrompt(args.prompt, t);
  // A START IS ONLY FOR A PROJECT WITH NO LEAD, asked of the target fleet's own grid — the same
  // reading its card is drawn from, so this and the button cannot disagree about which lead is
  // there. A lead that is asleep, lost or parked has a conversation a start would abandon: the
  // refusal names the verb that brings it back, and a running one is already the answer. Each
  // is an answer in place of the run, not a return, so it is audited like one: "nothing about
  // the lead in either audit log" is how a phone's failed attempt went unseen.
  let decided = null;
  if (tool === 'fleet_lead_start') {
    const g = await gridJson(t);
    const m = g.error ? null : (g.json.cards || []).find(c => c && c.lead);
    const how = !m ? null : (m.lost || m.exited) ? `it is lost — reopen it (fleet_reopen ${m.name}), which brings back its own conversation`
      : m.asleep ? `it is asleep — wake it (fleet_wake ${m.name}), which brings back its own conversation`
      : m.status === 'parked' ? `it is parked — resume it (fleet_resume ${m.name})` : '';
    if (g.error) decided = { code: 1, refusal: true, text: `could not read ${t.name}'s fleet to see whether it has a lead, so nothing was started: ${g.error}` };
    else if (how) decided = { code: 1, refusal: true, text: `${t.name} already has a lead, and starting one would begin a new conversation over it: ${how}` };
    else if (m) decided = { code: 0, text: `${t.name}'s lead (${m.name}) is already running` };
  }
  // fleet_wake asks for the exit status too: see `unwoken` below; so do a reopen and a start.
  // human IS THE REQUEST BEING THE OWNER, and it is what marks a send as the person speaking
  // (mcp/fleet-dispatch.mjs asOwner). An automation is not: its prompt was written earlier, maybe
  // by the draft model, and nobody is holding the phone. Marked, it landed in the receiving
  // session's ledger as the owner's own words, which is owner authority in the memory and in the
  // lead's briefing. Unmarked it arrives as a brief, the way a lead's does.
  // An automation's prompt to a ghost carries the automation's id (lib/ghosts-model.mjs
  // AUTOMATION_MARK), so its chat can say which routine or check-in it was. Only in what is
  // delivered: the audit row, the inbox and the quiet-heartbeat test below read the prompt as saved.
  // A CHECK-IN OR A ROUTINE WAITS WHILE THE SPACE IS ALMOST FULL (lib/space-room.mjs): nobody is there to be told,
  // and what it wrote would be lost. The owner's own words always go through.
  const tight = tool === 'fleet_send' && client.automation && t && t.name === ghosts.projectName() ? spaceRoom() : null;
  if (tight && tight.low) return { status: 409, json: { ok: false, why: 'disk', text: roomWords(tight)[ghosts.ownerLang() === 'es' ? 'es' : 'en'] } };
  const sendArgs = tool === 'fleet_send' && client.automation && t && t.name === ghosts.projectName()
    ? { ...args, prompt: markAutomation(client.automation, args.prompt) } : args;
  // A SESSION'S TOOLS ARE NOT THE OWNER EITHER, for the automation's reason: a lead on the
  // other machine wrote the words, and nobody is holding a phone. Its send arrives as a brief.
  const out = decided || await callToolAsync(tool, sendArgs, { timeout: 15 * 60 * 1000, human: !client.automation && !client.agent && !client.app, peerReply,
                                               status: ['fleet_send', 'fleet_wake', 'fleet_ledger', 'fleet_reopen', 'fleet_lead_start', 'fleet_spawn'].includes(tool) });
  let text = typeof out === 'string' ? out : String(out.text);
  // A SEND THAT RAN AND DID NOT ARRIVE is a failure, not a quiet success. fleet-send exits
  // non-zero when the prompt never reached the session — the mod refused to submit it, the
  // queue was locked, the session is gone — and that status used to be dropped here, so the
  // phone got 200, cleared the composer and drew `sending…` over a message nobody would
  // ever read. Said as what happened to the message, with fleet-send's reason after it.
  const undelivered = tool === 'fleet_send' && typeof out === 'object' && !out.isError && out.code !== 0;
  if (undelivered) text = undeliveredText(args.session, text);
  // AN ANSWER, TAKEN OR REFUSED, MEANS THE PANE MOVED: its dialog was answered, or it was not the one
  // the tap named. The asks card (fleetAsks) re-reads a pane only when its status record changes, so
  // without this the card would go on showing what was just answered, or the dialog the tap missed.
  if (tool === 'fleet_answer' && t) askCache.delete(`${t.sock}/${args.session}`);
  if (tool === 'fleet_answer' && /^fleet-answer: the prompt changed/m.test(text))
    return { status: 409, json: { ok: false, changed: true, text: text.replace(/^fleet-answer: /, '') } };
  // A WAKE THAT DID NOT WAKE IS A FAILURE, for the send's reason. fleet-hibernate exits 1
  // with "FAILED — '<session>' exited…" and the pane's last lines when the session it started
  // died, and that status was dropped here too: 200, ok:true, a green toast carrying the word
  // FAILED, and the phone went on to open a session that was not there.
  const unwoken = tool === 'fleet_wake' && typeof out === 'object' && !out.isError && out.code !== 0;
  if (unwoken) text = text.replace(/^fleet-hibernate: (FAILED — )?/gm, '');
  // fleet-ledger says why on stderr and exits 1 (no such item, a send that never arrived).
  const unledgered = tool === 'fleet_ledger' && typeof out === 'object' && !out.isError && out.code !== 0;
  if (unledgered) text = text.replace(/^fleet-ledger: |^ledger: /gm, '');
  // A REOPEN OR A START THAT DID NOT HAPPEN, the same way: fleet-restart refuses a live name, a
  // record with no conversation and a checkout that is gone, and fleet-project an unregistered
  // name or a sleeping lead, each on stderr with exit 1 — which was dropped here, so the phone
  // drew "The lead is ready." over a refusal and then polled for a lead that never came.
  //   A spawn too: refused for a disk with no room for the checkout, or for a name that is taken, it
  // was a green toast and a closed sheet over a session that was never made. With no room, what
  // fleet-spawn said about the brief before that is left out: it is not why it stopped.
  const unstarted = ['fleet_reopen', 'fleet_lead_start', 'fleet_spawn'].includes(tool) && typeof out === 'object' && !out.isError && out.code !== 0;
  if (unstarted) text = text.slice(Math.max(0, text.indexOf('fleet-spawn: not enough disk space'))).replace(/^fleet-(?:restart|project|spawn): /gm, '');
  const refused = undelivered || unwoken || unledgered || unstarted || (typeof out !== 'string' && out.isError === true);
  // An ask that never arrived owes no answer: its record goes, and the asker's machine takes its
  // ticket back when it reads the refusal (mcp/fleet-remote.mjs).
  if (peerReply && refused) RT.dropPending(peerReply.dir, peerReply.ticket);
  // WHAT THE PHONE SAYS TO JARVIS IS THE OWNER SPEAKING, and this is the one component that
  // knows it: the request carries a token a passkey minted. Recorded here, into the ledger
  // Jarvis's confirm-list reads (lib/jarvis.mjs). The prompt is delivered by fleet-send,
  // which marks it as a delivery, so the event hook does not count it a second time.
  //   ITS AUTHORITY IS THE UNLOCK. A typed or spoken yes from the phone is as strong as the
  // session it came through — a Face ID with no 15-minute idle gap since — while a TAPPED yes
  // on a proposal asks for a fresh one (/api/jarvis/confirm). A spoken yes must also be two
  // words, because one word is what an open microphone hears in noise.
  // An automation's send is the owner's words written in advance, not said now: it is not
  // recorded as something he told Jarvis.
  // THE OWNER WROTE TO A GHOST, which ends a watch it has on a page and frees the question it has open
  // (lib/ghosts.mjs ownerWrote says which words are theirs).
  if (!refused && tool === 'fleet_send' && t && t.name === ghosts.projectName() && !client.automation && !client.agent && !client.app)
    ghosts.ownerWrote(args.session, String(args.prompt || ''), began);
  if (!refused && tool === 'fleet_send' && args.session === 'master' && !client.automation && !client.agent) {
    try {
      const jm = jarvis.readMarker();
      if (jm && (args.project === jm.name || args.project === jm.sock)) jarvis.recordSaid(String(args.prompt || ''), 'phone');
    } catch {}
  }

  // A session on the paired machine is audited on its READS too: what it looked at on this
  // machine is part of what it did here, and the owner asked for every call on both sides.
  if (v.write || client.agent) {
    auditAppend({ ts: now(), client: client.id, ip, verb: tool, project: args.project || null, subject,
                  // A PAIRED HOST ACTED: which host, and which of its clients — the host from
                  // this side's own record of the pairing, the client from its signature.
                  ...(client.pair ? { via: 'pair', origin_host: client.pair.label, origin_client: client.onBehalf || 'host' } : {}),
                  // ...and for a session's tools, which session: `<fleet socket>/<session>` there.
                  ...(client.agent ? { origin_session: `${client.agent.sock}/${client.agent.sess}` } : {}),
                  // ...and an ask that wants its answer back, by its ticket, so the reply's own rows
                  // on both machines can be matched to the ask that issued it.
                  ...(peerReply ? { ticket: peerReply.ticket } : {}),
                  // Scrubbed before the cut, not only after (auditAppend): a callback cut at 500
                  // can lose the `&state=` that makes a URL on another host count as one.
                  args: Object.fromEntries(Object.entries(args).map(([k, val]) =>
                    [k, typeof val === 'string' ? redactCallback(val).slice(0, 500) : val])),
                  // §7 again: the log says what the fingerprint was FOR, not merely that
                  // one happened. `purpose` is the client's own word for the tap.
                  confirmed: client.local ? 'local' : (v.passkey && client.agent) ? 'agents-switch' : v.passkey ? `passkey:${assertion?.purpose || 'unnamed'}` : null,
                  result: undelivered ? 'not delivered' : decided?.refusal ? 'refused' : (unwoken || unstarted) ? 'failed' : refused ? 'refused' : 'ran',
                  // A read's answer is a conversation or a list: the log keeps its size, not a copy.
                  output: v.write ? redactCallback(text).slice(0, 500) : `${refused ? 'refused: ' + text.slice(0, 200) : `${text.length} chars`}` });
    // A GHOST'S HEARTBEAT IS SILENT WHEN NOTHING NEEDS DOING, and this row was the one sound it
    // still made. Measured in a live run: the turn answered HEARTBEAT_OK and the hook filed it with
    // no row, as designed, and the send that started it left a `mobile` row here: every half hour,
    // for every ghost, 48 a day of "send … Read HEARTBEAT.md" in the owner's attention feed. The
    // audit log above keeps it, so the record is whole. A heartbeat that did not arrive still gets
    // its row, and a heartbeat that finds work is a turn that ends with something to say, which
    // the hook files as a turn.
    const quietBeat = !refused && tool === 'fleet_send' && (!!client.app
      || !!client.automation && String(args.prompt ?? '').trim() === HEARTBEAT_PROMPT);
    if (v.write && !quietBeat) inboxRow(t, subject, `${summary}${refused ? ' — REFUSED' : ''} · from ${client.id}@${ip}`, client.agent ? 'remote' : 'mobile');
  }

  if (!args.force && (tool === 'fleet_stop' ? args.reclaim : tool === 'fleet_worktree_remove')) {
    const k = forceKey(tool, args);
    if (REFUSED_RE.test(text)) declined.set(k, now() + 600);
    else declined.delete(k);
  }
  // {ok, text} — the shape web/api.js reads, and it throws on !ok with `text` as the
  // message, so a refusal has to arrive as text rather than as a status code alone.
  //   `queued: 'question'` when fleet-send held the prompt behind a prompt in the pane: it
  // succeeded, and it will not run until somebody answers, so the phone must not say "sent".
  //   `into: true` when it went into the turn that is running, which the session reads at
  // its next step: the phone says so, because "sent" to a busy session reads as "it will see
  // this when it is done", which is what this no longer means.
  const queued = !refused && tool === 'fleet_send' && /queued #\d+ behind a question/.test(text) ? 'question'
    : !refused && (tool === 'fleet_send' || tool === 'fleet_ledger') && /queued #\d+/.test(text) ? 'turn' : undefined;
  const into = !refused && !queued && tool === 'fleet_send' && /\(into the running turn/.test(text);
  // TOO LATE TO EDIT IS NOT AN ERROR IN THE QUEUE, it is the answer: the drain typed it into
  // the session between the phone drawing the bubble and the tap. The executor hands a
  // non-zero exit back as text, so it is recognised by fleet-send's own sentence, and the
  // phone keys on `delivered` rather than on the wording.
  if (tool === 'fleet_unqueue' && !/^fleet-send: took it back out/m.test(text))
    return { status: 409, json: { ok: false, delivered: /already been typed into the session/.test(text), text: text.replace(/^fleet-send: /, '') } };
  if (tool === 'fleet_interrupt' && /could not interrupt|^fleet-pause: no session|^error:/m.test(text))
    return { status: 409, json: { ok: false, text: text.replace(/^fleet-pause: /, '') } };
  // AN ANSWER THE MENU DID NOT TAKE: an unnumbered menu's arrows did not bring its selection to the
  // option (bin/fleet-answer's exit 5), so no Enter was pressed and nothing was chosen. Marked, so
  // the app says it in its own words and offers the answers again, instead of putting
  // fleet-answer's sentence about arrows and Enter on the screen.
  if (tool === 'fleet_answer' && /is not selected on .*Enter was NOT pressed/.test(text))
    return { status: 409, json: { ok: false, unmoved: true, text: text.replace(/^fleet-answer: /gm, '') } };
  // AN ANSWER THAT WENT IN AND MAY NOT HAVE BEEN TAKEN (its exit 6): the same question is still on the
  // screen after it. Not a yes, or the asks card would take the question off its list, and not "did not
  // reach Claude" either, which asks for a second tap: that one could answer the next question.
  if (tool === 'fleet_answer' && /^fleet-answer: .* whether it was taken is not known\./m.test(text))
    return { status: 409, json: { ok: false, unknown: true, text: text.replace(/^fleet-answer: /gm, '') } };
  // A SEND KILLED AT ITS TIME LIMIT may have typed the prompt before it died, so it is not a plain
  // "did not arrive": the app says it could not be confirmed, and leaves sending again to the person.
  const unconfirmed = undelivered && out.code === -1 && /timed out after/.test(out.text);
  //   `not_confirmed` is another thing: the send RAN and fleet-send saw no turn start, which it says
  // on stderr with exit 0. Only for a session on the paired machine (mcp/fleet-remote.mjs), so the
  // phone's answer is what it was.
  const notConfirmed = !refused && !!client.agent && tool === 'fleet_send' && out.notConfirmed === true;
  return { status: refused ? 400 : 200, json: { ok: !refused, text, ...(unconfirmed ? { unconfirmed } : {}), ...(notConfirmed ? { not_confirmed: true } : {}), ...(queued ? { queued } : {}), ...(into ? { into } : {}) } };
}

// ── reads: proxy, never reimplement (§3, one producer) ───────────────────────
// The grid already computes every field the phone needs, and it is the implementation
// with the scars — the narrow-pane spinner, `unknown` not being `idle`, `limit` not being
// folded into `ready`. So the phone renders from `fleet-grid.mjs --json` and this function
// does not interpret a single value it passes on.
const gridEnv = (t) => ({
  ...process.env, TMUX: '',
  CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: path.join(t.cfg, 'fleet'),
  CLAUDE_FLEET_PROFILE: t.profile, CLAUDE_FLEET_SCOPE: t.name,
  CLAUDE_FLEET_ROOT: t.path, CLAUDE_FLEET_SOCK: t.sock,
  CLAUDE_FLEET_AGENT: t.agent || 'claude',
});

// NEVER launch the interactive grid headlessly — it blocks on the tty and hangs, and an
// unknown flag falls straight through to interactive mode. bin/ghostfleet already had to
// learn this for --order (it greps the grid for the flag before using it); same idiom
// here, so a runtime whose fleet-grid.mjs predates --json gets a 503 that names the flag
// instead of a request that never returns.
let gridSrc = null;
function gridHasFlag(flag) {
  if (gridSrc === null) { try { gridSrc = fs.readFileSync(GRID, 'utf8'); } catch { gridSrc = ''; } }
  return gridSrc.includes(`'${flag}'`);
}
const gridSupportsJson = () => gridHasFlag('--json');
const NINE = new Set(['need-you', 'working', 'ready', 'parked', 'idle', 'starting', 'unknown', 'limit', 'interrupted']);

// ONE GRID PER FLEET, HOWEVER MANY ASK. A grid is a node process that runs tmux and bash, once
// per fleet, and every reader asked for its own: each /api/grid, each /api/projects rollup, the
// same again from a second device, from a paired machine on its phone's behalf, and from the
// scans. Measured on a daemon with five fleets and two clients on the Projects screen: every
// poll of either ran all five grids, seconds after the other had. On a machine where each exec
// is also paid for by the endpoint daemons that watch it, that is the load.
//   So a result is kept for GRID_TTL_MS, and a read that arrives while the run is still out
// awaits THAT run instead of starting another. In memory only, and an error is never kept.
//   ANYTHING THAT CHANGES A FLEET DROPS ITS GRID (gridDrop, from the writes below), so the read
// a client makes after its own send is a fresh run and not the grid from before it. A run that
// was already out when the fleet changed is left to finish for whoever awaits it, but nobody
// new is handed it. What an agent does by itself is seen at most GRID_TTL_MS late, which is
// under the fastest poll there is.
const GRID_TTL_MS = 2500;
const gridKept = new Map();          // cfg \0 sock \0 sub -> { at, r, run }
//   A READ THAT ACTS ON WHAT IT SEES ASKS FOR `fresh` (the phone bringing a lead up decides
// between reopen, wake, resume and start from it). It runs now, shares no run that was already
// out (that one may predate the change it is asking about), and what it reads replaces the kept
// one. Through the keep, a lead lost a second ago read as up and nothing was done.
function gridJson(t, sub = '', { fresh = false } = {}) {
  const key = `${t.cfg}\0${t.sock}\0${sub}`;
  const hit = fresh ? null : gridKept.get(key);
  if (hit && hit.run) return hit.run;
  if (hit && Date.now() - hit.at < GRID_TTL_MS) return Promise.resolve(hit.r);
  const e = { at: 0, r: null, run: null };
  e.run = gridRun(t, sub).then((r) => {
    e.run = null; e.r = r; e.at = Date.now();
    if (r.error && gridKept.get(key) === e) gridKept.delete(key);
    return r;
  });
  gridKept.set(key, e);
  return e.run;
}
// `sock` of the fleet that changed, or nothing for all of them (a write that names no project
// this machine can place).
function gridDrop(sock = '') {
  for (const k of [...gridKept.keys()]) if (!sock || k.split('\0')[1] === sock) gridKept.delete(k);
}
// THE DIGEST THE SAME WAY: one run for everyone asking at once, kept for as long as a grid is,
// dropped by any write. It is the same answer for every reader (it takes nothing from the
// request), and every open client asks for it every five seconds: three devices were three
// runs of fleet-digest where one had just finished. A failure is never kept.
let digestKept = null;
function digestOnce() {
  const hit = digestKept;
  if (hit && hit.run) return hit.run;
  if (hit && Date.now() - hit.at < GRID_TTL_MS) return Promise.resolve(hit.out);
  const e = { at: 0, out: null, run: null };
  e.run = callToolAsync('fleet_digest', { json: true, peek: true }, { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }).then(
    (out) => { e.run = null; e.out = out; e.at = Date.now(); return out; },
    (err) => { if (digestKept === e) digestKept = null; throw err; });
  digestKept = e;
  return e.run;
}
// The digest as the project list reads it: its data, or null when it did not come. NEVER A
// REJECTION. The list asks for it first and awaits it last, after every grid, so a rejection in
// between is one nobody is listening for, and Node ends the process on that. It did: under load
// fleet-digest hit its time limit, which arrives as TEXT ("error: ... timed out") and not as an
// error, and the parse that threw on it sat in a `.then(parse, () => null)`, whose second half does
// not catch what the first one throws. The daemon went, and the phone with it. What the digest said
// instead goes to the log, so a list that comes without its sessions has its reason written down.
async function digestJson() {
  let text = '';
  try {
    const out = await digestOnce();
    text = typeof out === 'string' ? out : String(out.text);
    return JSON.parse(text);
  } catch (e) {
    log(`projects: the rows go out without their sessions: ${(text || e.message).trim().split('\n')[0].slice(0, 200)}`);
    return null;
  }
}
function gridRun(t, sub = '') {
  return new Promise((resolve) => {
    // --sub is only passed when the grid knows it: an unknown flag is ignored by --json
    // (it is argv, not a mode), but a sub-grid answered as the top grid would draw the top
    // grid under a sub-lead's name — so an old runtime is refused below instead.
    execFile(process.execPath, [GRID, t.sock, TMUX_CONF, '--json', ...(sub ? ['--sub', sub] : [])],
      // 64 MB. TWO fields in §4 are emitted WHOLE and are user-authored: `msg`, the last
      // assistant line, and since #41 `sched.msg`, the text a scheduled send will deliver.
      // Neither has a bound, and the cards multiply them. Measured on the live fleets:
      // 17.5 KB across six sessions on one fleet, 13.3 KB on another — so this is three orders
      // of magnitude of headroom rather than a guess, and the overflow path below reports
      // itself instead of parsing a payload that was cut off mid-string.
      { encoding: 'utf8', env: gridEnv(t), timeout: 20000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve({ error: 'fleet-grid --json produced more output than this server will buffer — the payload was cut off, so it is refused rather than parsed short' });
        if (err && !stdout) return resolve({ error: `fleet-grid --json failed: ${(stderr || err.message).trim().split('\n')[0]}` });
        let j;
        try { j = JSON.parse(stdout); } catch {}
        // Data that is not a grid is refused here as well: this is a callback, so a TypeError on
        // `null.cards` has no request to fail and ends the process.
        if (!j || typeof j !== 'object' || !Array.isArray(j.cards ?? [])) return resolve({ error: `fleet-grid --json did not print JSON: ${String(stdout).trim().slice(0, 200)}` });
        // Pass the payload through untouched — §4's rules 1-3 exist because collapsing a
        // status client-side is how the summary line starts lying. What we DO add is a
        // complaint when a value is outside the nine: a status this server does not
        // recognise is either their bug or a spec change, and it should be visible rather
        // than rendered as a confident dot it has not earned.
        const bad = [...new Set((j.cards || []).map(c => c && c.status).filter(s => !NINE.has(s)))];
        resolve({ json: bad.length ? { ...j, schema_warnings: [`status values outside the nine: ${bad.join(', ')}`] } : j });
      });
  });
}

// §11.3: pagination is a PERFORMANCE bound, not a security control, and the document is
// explicit that it must not be described as one. Content is served unredacted — the
// secret filter was considered and dropped, because under this transport there is no
// adversary it defends against and masking `sk_live_…` corrupts any session that is
// legitimately about key handling. What pagination is for: the largest transcript
// measured here is 46 MB, and that down a WireGuard tunnel on cellular is slow and
// expensive. So: a bounded page, 20 by default, with an explicit "load more".
//
// Through `fleet-read --json`, not by reading the transcript here. Finding a session's
// transcript on a given fleet is the part with the scars — a status file scoped by
// socket, a fallback rebuilt from session_id and the pane's cwd, and a deliberate refusal
// to take "the newest .jsonl in that directory" because several sessions can share a
// checkout and newest-wins prints a DIFFERENT session's conversation. One reader.
//
// ONE READ PER PAGE, HOWEVER MANY ASK, AND NONE WHEN NOTHING CHANGED. An open chat polls this
// every few seconds from every device it is open on, and the log of the evening this was
// written showed the cost compounding: answers that took under a second took 8-26 s in
// clusters, because each slow read left the next poll arriving while it still ran, and every
// one of them spawned its own fleet-read over the same transcript. So a read already running
// for the same page is joined rather than repeated, and the last answer is kept beside its
// `stamp` — fleet-read's checksum of which file, how big, when written — which goes back as
// `unless`: an unchanged transcript then costs fleet-read its lookup and a stat, and the page
// is the one already here. Still one reader: fleet-read decides what "unchanged" means.
const sessReads = new Map();    // page key -> the read in flight for it
const sessCache = new Map();    // page key -> { stamp, json }, most recent last
const SESS_CACHE_MAX = 64;
function sessionMessages(t, session, limit, before) {
  const key = [t.name, session, limit, before || ''].join('\x1f');
  let p = sessReads.get(key);
  if (!p) {
    p = readSession(t, session, limit, before, key).finally(() => sessReads.delete(key));
    sessReads.set(key, p);
  }
  return p;
}
async function readSession(t, session, limit, before, key, ask = true) {
  const had = ask ? sessCache.get(key) : null;
  const args = { project: t.name, session, json: true, limit, before };
  if (had) args.unless = had.stamp;
  // 32 MB, not the 1 MB default: a page is 20 messages and a message is a whole assistant
  // turn, which is routinely tens of KB and occasionally far more. Overflow is not a
  // truncated page here — the dispatch refuses it by name — but the cap has to sit above
  // what a real conversation produces or an ordinary read starts failing.
  const out = await callToolAsync('fleet_read', args, { timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
  const text = typeof out === 'string' ? out : String(out.text);
  let json;
  try { json = JSON.parse(text); }
  catch {
    // A runtime whose fleet-read predates --json prints its usage line here rather than
    // JSON. Say which flag is missing instead of handing the phone a parse error.
    return { error: /unknown option --json/.test(text)
      ? `this runtime's bin/fleet-read has no --json flag — it carries the per-message timestamp and role /api/session needs`
      : `fleet-read --json did not return JSON: ${text.trim().slice(0, 200)}` };
  }
  if (json && json.unchanged) {
    // The page this said was unchanged has to be the one we hold; anything else (it was
    // evicted while the read ran) is asked for again, in full.
    if (had && json.stamp === had.stamp) return { json: had.json };
    return ask ? readSession(t, session, limit, before, key, false) : { error: 'fleet-read answered unchanged to a read that asked for the page' };
  }
  // The NEWEST page only: it is the one a chat polls, and an older page is asked for once, on
  // a tap. Keeping those too would let a reader paging back through a long transcript fill
  // this with pages of whole assistant turns that nobody will ask for again.
  if (!before && json && typeof json.stamp === 'string' && json.stamp) {
    sessCache.delete(key);
    sessCache.set(key, { stamp: json.stamp, json });
    while (sessCache.size > SESS_CACHE_MAX) sessCache.delete(sessCache.keys().next().value);
  }
  return { json };
}

// AN ETAG OVER THE WHOLE ANSWER, transcript and queue alike, and a 304 to a client that
// already holds it. What it saves is the trip, not the read: the page is the same bytes the
// phone already drew, and on a WireGuard tunnel over cellular that is what costs.
function etagOf(obj) {
  return '"' + crypto.createHash('sha1').update(JSON.stringify(obj)).digest('base64url').slice(0, 22) + '"';
}
function holdsTag(req, tag) {
  const h = String(req.headers['if-none-match'] || '');
  return !!h && h.split(',').some(x => x.trim().replace(/^W\//, '') === tag);
}

// ── what is still WAITING to be delivered ──────────────────────────────────
// Served beside the newest page of the transcript, because the phone draws them as the
// bubbles after it: a prompt sent while the session was mid-turn sits in fleet-send's queue
// until the turn ends, and the chat used to show one of them at most and then lose it. The
// fleet's own nudges are left out — the owner did not write them and cannot edit them.
//   A failure here is an EMPTY queue rather than a failed page: the transcript is the
// screen, and a session asleep or on an agent with no queue simply has nothing waiting.
async function sessionQueue(t, session) {
  const out = await callToolAsync('fleet_queue', { project: t.name, session }, { timeout: 10000 });
  const text = typeof out === 'string' ? out : '';
  const q = [];
  for (const line of text.split('\n')) {
    const [at, b64, kind] = line.split('\t');
    if (!b64 || !/^\d+$/.test(at) || kind === 'nudge') continue;
    q.push({ at: Number(at), text: Buffer.from(b64, 'base64').toString('utf8') });
  }
  return q;
}

function sessionModels(t, session) {
  const dir = path.join(t.cfg, 'fleet');
  const read = (n) => { try { return fs.readFileSync(path.join(dir, `${t.sock}.${session}.${n}`), 'utf8').trim(); } catch { return ''; } };
  const env = { ...process.env, TMUX: '', CLAUDE_FLEET_SOCK: t.sock, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: dir };
  const models = new Promise((resolve) => execFile(path.join(BIN, 'fleet-model'), ['--models', '--json'],
    { encoding: 'utf8', timeout: 8000, env }, (e, out) => { try { resolve(JSON.parse(out)); } catch { resolve({}); } }));
  // Bare -t: the name was held to the session charset above and cannot start with `+` or `_`.
  const launched = new Promise((resolve) => execFile('tmux', ['-u', '-L', t.sock, 'show-environment', '-t', session, 'CLAUDE_FLEET_MODEL'],
    { encoding: 'utf8', timeout: 3000 }, (e, out) => resolve(e ? '' : String(out).trim().replace(/^CLAUDE_FLEET_MODEL=/, '').replace(/^-CLAUDE_FLEET_MODEL$/, ''))));
  // WHAT IT RUNS ON NOW, as `fleet-model <session>` says it (lib/session-model.mjs current): the
  // model its last reply came from, unless it started since, when the launch record says. `model`
  // is the pin or what it was started with, which a session started on the profile default does
  // not have, and which a /model typed in its pane has moved away from.
  const launchRec = new Promise((resolve) => execFile('tmux', ['-u', '-L', t.sock, 'show-environment', '-t', session, 'CLAUDE_FLEET_MODEL_LAUNCH'],
    { encoding: 'utf8', timeout: 3000 }, (e, out) => resolve(e ? '' : String(out).trim().replace(/^CLAUDE_FLEET_MODEL_LAUNCH=/, '').replace(/^-CLAUDE_FLEET_MODEL_LAUNCH$/, ''))));
  // Its conversation from the newest of its session records, read, never asked of a command:
  // fleet-hibernate --resolve would say it too, and corrects the record while it does.
  let tr = '';
  try {
    const dir = path.join(t.cfg, 'fleet');
    let best = null;
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
      if (j && j.sock === t.sock && j.slot === session && (!best || (Number(j.ts) || 0) > (Number(best.ts) || 0))) best = j;
    }
    if (best) tr = transcriptOf(best, t.cfg);
  } catch {}
  return Promise.all([models, launched, launchRec]).then(([m, launchedModel, launch]) => {
    const agent = /^[a-z0-9_-]+$/.test(read('agent')) ? read('agent') : 'claude';
    const pin = read('model');
    const wish = /^([a-z0-9_-]+)(?::([A-Za-z0-9._[\]-]+))?$/.exec(read('switch'));
    let now = null;
    try { now = currentModel(tr && fs.existsSync(tr) ? tr : '-', launch).model || null; } catch {}
    if (!now && agent === 'claude') try { now = JSON.parse(fs.readFileSync(path.join(t.cfg, 'settings.json'), 'utf8')).model || null; } catch {}
    return { models: m, agent, model: (agent === 'claude' && pin) || launchedModel || null, now,
             switching: wish ? { agent: wish[1], model: wish[2] || null } : null, failed: read('switch-failed') || null };
  });
}

// ── the session's real pane ───────────────────────────────────────────────
// The endpoint that made the phone show what the desktop shows. Its whole justification
// is a subtraction: /api/session above cannot carry a command, because fleet-read --json
// emits {ts, role, text} and a tool call is none of those three. Attaching to the pane
// at the desk shows ⏺ bullets, ⎿ tool results, the spinner and the permission dialog;
// capturing it is how that reaches a phone. CLAUDE.md's own rule for every status
// detector in this repo applies unchanged here — THE PANE IS THE TRUTH, and a
// reconstruction of it drifts.
//
// TWO THINGS THIS DELIBERATELY DOES NOT DO, both of which would damage the desk.
//
//   IT DOES NOT ATTACH. `capture-pane` reads; attaching would make this a tmux CLIENT,
//   and a client sizes the window to fit itself. A phone attaching to a 269-column pane
//   reflows the agent's window to ~40 columns — the desktop finds its session cropped,
//   and CLAUDE.md records the neighbouring lesson about what narrow panes then do to the
//   detectors that read them ("a detector measured at full width can go blind in a
//   narrow one"). The phone is a spectator of the grid the desk laid out.
//
//   IT DOES NOT RESIZE. Same reason, said separately because the temptation is
//   different: "just capture it at phone width" sounds like a rendering choice and is
//   actually a write to the fleet.
//
// Scoped by the fleet's SOCKET, like every other reader here: every project has a
// session called `master`, so `-t master` without `-L <sock>` reads whichever project's
// master tmux answers first. And targeted as a BARE `-t "$name"`, which is what the rest
// of the repo does, for the reason bin/fleet-tab documents at length: a session name can
// be tmux target syntax, and a name resolving to a different session's pane is a reader
// that lies without erroring.
const PANE_SCROLLBACK_MAX = 2000;
function paneCapture(t, session, scrollback) {
  let release;
  try { release = accountPaneLease(path.join(t.cfg, 'fleet'), t.sock, session); }
  catch { return Promise.resolve({ error: 'account sign-in is being submitted' }); }
  return new Promise((resolve) => {
    const args = ['-L', t.sock, 'capture-pane', '-p', '-e'];
    // -e is the entire point: it keeps the SGR escapes, and colour and attributes are how
    // the TUI tells a tool header from prose. Without it the phone gets grey text that
    // technically contains the commands and reads like a log file.
    if (scrollback > 0) args.push('-S', String(-scrollback));
    // NOT -J. Joining wrapped lines would un-wrap the grid tmux already laid out, which
    // is the one thing the client cannot recover from — it is rendering a character grid,
    // and a joined line is a row that is no longer a row.
    args.push('-t', session);
    execFile('tmux', args, { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        release();
        if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve({ error: 'that pane produced more output than this server will buffer — ask for less scrollback' });
        // tmux says "can't find pane: x" on stderr and exits non-zero for a session that
        // is gone. Passed through as its own words: the phone's next grid poll will drop
        // the card anyway, and inventing a friendlier sentence here would hide which of
        // the socket or the name was wrong.
        if (err && !stdout) return resolve({ error: `tmux capture-pane failed: ${(stderr || err.message).trim().split('\n')[0]}` });
        resolve({ pane: String(stdout) });
      });
  });
}

// The checkouts the `n` (new session) picker offers. The phone has no filesystem of its
// own, so the daemon has to answer it — and the answer is the TUI's own
// discoverCheckouts(), reached through the flag it already has. Its output is three
// fixed lines; parsing them is still proxying, where a reimplementation of the
// config-then-name-roots-then-cwd search order would be a second answer to "which
// checkouts exist" that could disagree with the picker you are about to use.
function checkouts(t) {
  return new Promise((resolve) => {
    if (!gridHasFlag('--checkouts')) return resolve({ error: 'this fleet-grid.mjs has no --checkouts flag' });
    execFile(process.execPath, [GRID, t.sock, TMUX_CONF, '--checkouts'],
      { encoding: 'utf8', env: gridEnv(t), timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && !stdout) return resolve({ error: `fleet-grid --checkouts failed: ${(stderr || err.message).trim().split('\n')[0]}` });
        const lines = String(stdout).split('\n');
        const rootLine = lines.find(l => l.startsWith('roots:')) || '';
        const roots = rootLine.slice(6).split(',').map(x => x.trim()).filter(x => x && x !== '(none)');
        const i = lines.findIndex(l => l.startsWith('checkouts:'));
        const cks = i < 0 ? [] : lines.slice(i + 1).map(l => l.trim()).filter(l => l && l !== '(none)');
        resolve({ json: { roots, checkouts: cks } });
      });
  });
}

// The per-session auto-nudge state, as the three markers the grid reads. Deliberately
// NOT bolted onto §4 — that schema is "exactly what cardLines() consumes" and this is not
// one of those fields, so widening it would put pressure on the one contract the whole
// design leans on.
//   This reads which marker EXISTS; it does not re-derive the precedence, which is
// fleet-grid.mjs's (most specific wins, then per-project, then the global default). The
// tri-state the client asked for is exactly the file question: `on`, `off`, `inherit`.
function nudgeSettings(t, sessionNames) {
  const dir = path.join(t.cfg, 'fleet');
  const has = (f) => { try { return fs.existsSync(path.join(dir, f)); } catch { return false; } };
  const sessions = {};
  for (const n of sessionNames)
    sessions[n] = has(`${t.sock}.${n}.notify-lead`) ? 'on'
                : has(`${t.sock}.${n}.notify-lead-off`) ? 'off' : 'inherit';
  const projectOff = has(`${t.sock}.notify-lead-off`);
  const projectOn = has(`${t.sock}.notify-lead`);
  let globalDefault = false;
  try { globalDefault = fs.existsSync(path.join(CFG_HOME, 'notify-lead')); } catch {}
  return { global_nudge: projectOff ? false : (projectOn || globalDefault), sessions };
}

// ── HTTP ────────────────────────────────────────────────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4' };

// TEXT GOES OUT COMPRESSED, to a client that says it reads gzip. Nothing did: a phone's first
// load of the app was 885 kB over the wire, 720 kB of it JavaScript, CSS and JSON that gzip takes
// to about a quarter, and every poll after it was its JSON at full length. A browser always
// sends Accept-Encoding; the suite's own client and curl do not, so they get the bytes they
// always got. Small bodies are left alone — under GZIP_MIN the header costs what it saves.
const GZIP_MIN = 1024;
const GZIP_TYPES = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);
const takesGzip = (req) => /\bgzip\b/.test(String((req && req.headers && req.headers['accept-encoding']) || ''));

function send(res, status, obj, extra = {}) {
  let body = Buffer.from(JSON.stringify(obj) + '\n');
  const head = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra };
  if (body.length >= GZIP_MIN && takesGzip(res.req) && !head['content-encoding']) {
    body = zlib.gzipSync(body, { level: 6 });
    head['content-encoding'] = 'gzip';
    head.vary = 'Accept-Encoding';
  }
  res.writeHead(status, { ...head, 'content-length': body.length });
  res.end(body);
}
async function readBody(req, cap = 1024 * 1024, { raw = false } = {}) {
  return new Promise((resolve, reject) => {
    let n = 0, over = false; const parts = [];
    req.on('data', (d) => {
      // REFUSED, THE REST IS DRAINED, NOT PAUSED AGAIN. A caller that answers and then resumes
      // the request (pairAuth does, so the connection lives on) got one more chunk and then a
      // pause from this same check, since every later chunk is over the cap too: the body never
      // finished, and the next request on that kept-alive socket waited out its whole timeout.
      if (over) return;
      n += d.length;
      // PAUSED, NOT DESTROYED. Killing the socket here means the caller's 413 never
      // reaches anybody: the client sees a connection reset and has to guess why, which
      // for an upload that is one megabyte over a limit is the least useful answer there
      // is. The handler answers and then hangs up (see the catch around readBody).
      if (n > cap) { over = true; parts.length = 0; req.pause(); reject(Object.assign(new Error(`body larger than ${cap} bytes`), { tooBig: true, cap })); return; }
      parts.push(d);
    });
    req.on('end', () => {
      if (raw) return resolve(Buffer.concat(parts));
      if (!parts.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); }
      catch (e) { reject(new Error('body is not JSON')); }
    });
    req.on('error', reject);
  });
}

let listening = null;
// EVERY PORT THIS SERVER LISTENS ON, read from each listener once it is up (listensOn). A
// ghost's browser is told them all (lib/ghosts.mjs browserCheck): a page that can reach one is the
// ghost asking this server for what only the owner may, from inside a browser that holds no key.
const heardOn = new Set();
const listensOn = (srv) => { const a = srv && srv.address && srv.address(); if (a && typeof a === 'object' && a.port) heardOn.add(a.port); return srv; };
const localClient = { id: '@localhost', local: true };
function localTrustOn() {
  try { return fs.readFileSync(LOCAL_TRUST, 'utf8').trim() === 'on'; } catch (e) { return e.code === 'ENOENT'; }
}
// Measured against a scratch HTTP server: Tailscale Serve arrived from 127.0.0.1
// with the tailnet Host, X-Forwarded-For/Host/Proto, Tailscale-Headers-Info and
// Tailscale-User-Login/Name/Profile-Pic. peers.mjs peerRequest also arrived from
// 127.0.0.1, Host localhost, but ONLY X-Fleet-Pair/Ts/Nonce/Sig and On-Behalf:
// no X-Forwarded-For. Neither loopback nor absence of that one header proves directness.
// Accept only normal browser headers; an unknown proxy's extra header fails closed too.
const DIRECT_HEADERS = new Set(('host origin connection upgrade user-agent accept accept-encoding accept-language ' +
  'cache-control pragma content-type content-length authorization cookie dnt priority referer ' +
  'if-none-match if-modified-since range te x-fleet-assertion ' +
  'sec-gpc sec-fetch-site sec-fetch-mode sec-fetch-dest sec-fetch-user sec-ch-ua sec-ch-ua-mobile sec-ch-ua-platform ' +
  'sec-ch-ua-full-version-list sec-ch-ua-arch sec-ch-ua-bitness sec-ch-ua-model sec-ch-ua-full-version ' +
  'sec-ch-ua-platform-version sec-ch-ua-wow64 sec-websocket-key sec-websocket-version sec-websocket-protocol sec-websocket-extensions').split(' '));
function localRequest(req, c) {
  if (!localCandidate(req, c)) return false;
  // WHOSE THE CLIENT IS (lib/local-trust.mjs): this account's, and no other account's on the
  // machine. On a Mac that takes a child process, so it was asked before this ran (localUid), and
  // an answer that is not in yet is not this account's.
  if (process.platform === 'linux' && connectingUid(req.socket) !== process.getuid()) return false;
  if (process.platform === 'darwin' && peerUidKnown(req.socket) !== process.getuid()) return false;
  return true;
}
// What a Mac's lookup is awaited on before localRequest reads it: once per socket, and only for
// a request local trust could otherwise apply to. The tailnet listener, a proxied request and
// another site's page never start one. A promise, or null when there is nothing to wait for.
const localUid = (req, c) => process.platform === 'darwin' && localCandidate(req, c) ? peerUidLookup(req.socket) : null;
// Everything localRequest asks except whose the client is.
function localCandidate(req, c) {
  // Verified in serve(): tailnet traffic has its own https.Server and bind. Only
  // listenLocal(), or a configured loopback listener with rp_id localhost, stamps
  // this flag. Host, proxy headers and socket address can never select a listener.
  if (!req.ls?.localhost) return false;
  if (!localTrustOn()) return false;
  const addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (addr !== '::1' && !/^127\./.test(addr)) return false;
  const scope = scopeOf(c, req.ls);
  if (scope.rp_id !== LOCAL_RP) return false;
  const port = req.ls?.port ?? listening?.port ?? c.port;
  const origin = `${req.socket.encrypted ? 'https' : 'http'}://localhost${port === (req.socket.encrypted ? 443 : 80) ? '' : ':' + port}`;
  if (req.headers.host !== new URL(origin).host || !scope.origins.includes(origin)) return false;
  if (Object.keys(req.headers).some(h => !DIRECT_HEADERS.has(h))) return false;
  if ((!['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.headers.upgrade) && req.headers.origin !== origin) return false;
  // A foreign Origin must never obtain even a read using the owner's loopback authority.
  if (req.headers.origin !== undefined && req.headers.origin !== origin) return false;
  // NOR A PAGE OF ANOTHER SITE that sends none: an image or a no-cors fetch is a GET with no Origin,
  // and its answer is opaque but what it asked for is done. The browser names where a request came
  // from; every client of ours sends same-origin, none (a typed address) or nothing (curl, the hooks,
  // the MCP tools, a WebSocket from Chrome), measured. Anything else, same-site included, fails closed.
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

// Which Host headers we answer to. A browser pointed at a name that resolves to our
// address can otherwise be used to reach us from a page we did not serve (DNS
// rebinding), and for an endpoint that spawns processes that is worth two lines.
// The EFFECTIVE bind/port, which --bind/--port can move off what the config says. The
// first cut built this set from the config's port only, so `--port N` started a daemon
// that then 403'd every single request as an unexpected Host — a server that looked up
// and answered nothing.
function allowedHosts(c, ls) {
  const h = new Set();
  // The localhost listener answers to its own name and nothing else — not 127.0.0.1, whose
  // page could not use a passkey anyway (an IP is never an rp_id), and above all not the
  // tailnet's names, which would let one socket stand in for the other.
  if (ls && ls.local) { h.add(`${LOCAL_RP}:${ls.port}`); return h; }
  // A tunnel's requests carry the Host the machine wrote into them, the bootstrap's.
  if (ls && ls.relay) { const r = relayScope(); if (r.host) h.add(r.host); return h; }
  for (const o of c.origins || []) { try { h.add(new URL(o).host); } catch {} }
  const port = listening?.port ?? c.port;
  for (const a of [c.bind, listening?.bind]) {
    const b = String(a || '').replace(/^\[|\]$/g, '');
    if (!b) continue;
    const lit = net.isIPv6(b) ? `[${b}]` : b;
    h.add(lit); h.add(`${lit}:${port}`);
  }
  if (c.rp_id) { h.add(c.rp_id); h.add(`${c.rp_id}:${port}`); }
  return h;
}
// THE HOST GATE, for a request and an upgrade alike: null, or why not, for the log only. No Host is
// refused, and so is every Host at a listener that answers to none (a relay that is off): a skip
// for either is where a name of a page's own got in (DNS rebinding).
function hostRefused(req, c) {
  const hosts = allowedHosts(c, req.ls);
  return req.headers.host && hosts.has(req.headers.host) ? null : `Host '${req.headers.host || '(none)'}' is not one of: ${[...hosts].join(', ') || '(none)'}`;
}

// web/api.js sends `Authorization: Bearer <token>` on everything and nothing else, so
// these three are the only paths reachable without one — they are how a token is
// obtained. Every other /api/* path requires a live, assertion-minted token.
// ── push: the two events worth waking a phone for ───────────────────────────
// docs/mobile.md §9 argued against building this, and it was right at the time. Two
// things changed. The origin is now a real <name>.ts.net with a Let's Encrypt cert, and
// Web Push needs exactly that — a self-signed origin cannot subscribe at all. And the
// events worth a buzz turn out to be the two the fleet already emits, so the expensive
// half was built long ago. What §9 got right and still shapes every line below is the
// throttling: iOS rations pushes and kills the worker aggressively, so this sends RARE,
// HIGH-VALUE events and nothing else. It is a bell, not a feed.
//
// THE PAYLOAD IS THE POINT. It carries a kind, a count, and at most four
// project/session identifiers. There is no field a sentence could live in, which is not
// a filter that could be forgotten but the shape of pushPayload() below: every key is
// written literally, nothing is spread in from the event, and the two strings that do
// travel are matched against NAME_OK first. The sender never opens a transcript — its
// whole input is the status files the hook writes, and those hold a status word, not
// prose.
const PUSH_KINDS = new Set(['needs-you', 'answer', 'account', 'waiting', 'permission', 'watch', 'disk']);
// A permission dialog's tool, as lib/permission-asks.mjs toolKind() words it: an enum, never the label.
const TOOL_KINDS = new Set(['command', 'edit', 'fetch', 'mcp', 'tool']);
// Deliberately narrow, and deliberately NOT a sanitiser: a name that does not look like
// a name is dropped rather than trimmed into one. Project names come from the projects
// file (a space is legal in a folder name) and session names from fleet-rename, which
// already restricts itself to this class.
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9 ._~/-]{0,47}$/;
const safeName = (s) => (NAME_OK.test(String(s || '')) ? String(s) : '');

// ── VAPID: an ES256 JWT, which node:crypto signs natively ───────────────────
// No dependency, and none needed: the whole of VAPID is a JWT with two claims and a
// P-256 signature. `dsaEncoding: 'ieee-p1363'` is the line that matters — node signs
// ECDSA as DER by default, and a push service reading a DER blob where it expects raw
// r||s rejects the token with a 401 that says nothing about why.
function ensureVapid() {
  const c = loadConfig();
  if (c.push.vapid && c.push.vapid.jwk && c.push.vapid.public) return c.push.vapid;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  c.push.vapid = { jwk, public: pub.toString('base64url'), created: now() };
  saveConfig(c);                                  // 0600, beside the other secrets
  log('push: generated a VAPID key pair');
  return c.push.vapid;
}
// THE SUBJECT APPLE ACCEPTS. The JWT's `sub` defaulted to mailto:ghostfleet@<hostname>, and
// on a Mac the hostname is `<name>.local` — an address on a domain that cannot receive mail.
// Measured on the owner's machine: the first push after a real subscription came back
// HTTP 403 from web.push.apple.com, which is the status Apple's service gives a JWT it will
// not accept (its body says BadJwtToken; this daemon was throwing the body away, so the log
// said only "refused with HTTP 403"). RFC 8292 allows an https: URL as the contact, and this
// server always has one that is really its own — the origin the phone was enrolled on. A
// configured `push.subject` still wins; the mailto is the last resort for a config with no
// https origin, and it names this machine's short name rather than a .local one.
export function vapidSubject(c = loadConfig()) {
  if (c.push && c.push.subject) return c.push.subject;
  const https = (c.origins || []).find(o => /^https:\/\//.test(o));
  if (https) { try { return `https://${new URL(https).hostname}`; } catch {} }
  return `mailto:ghostfleet@${os.hostname().replace(/\.local$/i, '') || 'localhost'}.invalid`;
}
function vapidAuth(endpoint) {
  const v = ensureVapid(), c = loadConfig();
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({
    aud: new URL(endpoint).origin,                // the push SERVICE's origin, not ours
    exp: now() + 12 * 3600,
    sub: vapidSubject(c),
  }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), {
    key: crypto.createPrivateKey({ key: v.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363',
  });
  return { auth: `vapid t=${head}.${body}.${sig.toString('base64url')}, k=${v.public}`, key: v.public };
}

// ── the body: RFC 8291 aes128gcm, RFC 8188 framing ──────────────────────────
// Also no dependency: ECDH, HKDF and AES-128-GCM are all node builtins. The two HKDF
// steps look repetitive and are not interchangeable — the first is salted with the
// subscription's `auth` secret and mixes both public keys, the second and third with the
// random record salt. Getting either wrong produces a body the phone silently discards,
// which is why test/helpers/push-probe.mjs decrypts it with an independent
// implementation rather than trusting this one.
function encryptPush(sub, plaintext) {
  const ua = Buffer.from(sub.p256dh, 'base64url');          // 65: 0x04 || x || y
  const authSecret = Buffer.from(sub.auth, 'base64url');    // 16
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const salt = crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 is RFC 8188's "last record" delimiter. Without it the phone decrypts to a
  // JSON.parse error inside the worker, which on iOS is a push that showed nothing.
  const ct = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, ct]);
}

// An endpoint is a URL this daemon will POST to, so it is checked like one. https only:
// every real push service is public and TLS-only, and http would let an enrolled client
// aim the daemon at a plaintext port. The loopback hole is for the suite's fake push
// service and is opt-in through the environment, so it cannot be reached by anything a
// client sends.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
function endpointProblem(u) {
  if (typeof u !== 'string' || !u || u.length > 1024) return 'endpoint must be a URL under 1024 characters';
  let x; try { x = new URL(u); } catch { return 'endpoint is not a URL'; }
  if (x.protocol === 'https:') return null;
  if (x.protocol === 'http:' && process.env.GHOSTFLEET_PUSH_ALLOW_HTTP === '1' && LOOPBACK_HOSTS.has(x.hostname)) return null;
  return 'endpoint must be https — a push service is a public service';
}
function keysProblem(k) {
  if (!k || typeof k !== 'object') return 'keys{p256dh,auth} are required';
  let p, a;
  try { p = Buffer.from(String(k.p256dh || ''), 'base64url'); a = Buffer.from(String(k.auth || ''), 'base64url'); }
  catch { return 'keys are not base64url'; }
  if (p.length !== 65 || p[0] !== 4) return 'p256dh must be a 65-byte uncompressed P-256 point';
  if (a.length !== 16) return 'auth must be 16 bytes';
  return null;
}

// ── who is subscribed, and what makes a subscription die ────────────────────
// Stored ON THE CLIENT, which is what makes `fleet-serve revoke <id>` kill the push with
// the device: a revoked client is skipped here and its rows are dropped there, so a lost
// phone stops receiving fleet state in the same one action that stops it reading it.
function allSubs() {
  const out = [];
  for (const cl of loadConfig().clients) {
    if (cl.revoked) continue;
    for (const s of (cl.push || [])) if (s && s.endpoint) out.push({ client: cl.id, ...s });
  }
  return out;
}
// 404/410 is the push service saying this endpoint is gone for good. Unpruned they
// accumulate and every send "succeeds" while nothing arrives — the silence-as-symptom
// failure CLAUDE.md keeps naming, with a config file that grows.
function dropSub(endpoint, why) {
  const c = loadConfig(); let hit = false;
  for (const cl of c.clients) {
    const before = (cl.push || []).length;
    if (!before) continue;
    cl.push = cl.push.filter(s => s.endpoint !== endpoint);
    if (cl.push.length !== before) hit = true;
    if (!cl.push.length) delete cl.push;
  }
  if (hit) { try { saveConfig(c); } catch (e) { log('push: could not persist a prune:', e.message); } log(`push: dropped a dead endpoint (${why})`); }
  return hit;
}

function pushPost(sub, body) {
  const u = new URL(sub.endpoint), c = loadConfig();
  const { auth } = vapidAuth(sub.endpoint);
  const mod = u.protocol === 'http:' ? http : https;
  return new Promise((resolve) => {
    const req = mod.request({
      method: 'POST', hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      headers: {
        'content-type': 'application/octet-stream',
        'content-encoding': 'aes128gcm',
        'content-length': body.length,
        ttl: String(c.push.ttl || 900),
        urgency: 'high',
        authorization: auth,
      },
      timeout: 10000,
    }, (r) => {
      // THE BODY IS THE REASON, and it used to be discarded: Apple answers a refused push
      // with {"reason":"BadJwtToken"} or similar, and "refused with HTTP 403" alone left
      // nothing to act on. Logged for a refusal only, and short — it is the service's own
      // words about our request, never anything of ours.
      let b = '';
      r.on('data', (d) => { if (b.length < 300) b += d; });
      r.on('end', () => {
        const st = r.statusCode || 0;
        if (st >= 400) log(`push: ${u.host} said HTTP ${st}${b.trim() ? `: ${b.trim().replace(/\s+/g, ' ').slice(0, 200)}` : ''}`);
        resolve(st);
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => resolve({ err: e.message }));
    req.end(body);
  });
}

// ── A NATIVE APP'S DEVICE: ONE MORE KIND OF SUBSCRIPTION (lib/apns.mjs, docs/mobile.md §9) ────
// Kept on the client beside the browsers' (cl.push), so `revoke` ends it the same way, as
// { kind: 'apns', endpoint: 'apns:<device token>', at, workers? }. The endpoint is the name every
// rule here already keys a device by (the window, the workers switch, a dead one dropped), and no
// browser can send one: endpointProblem takes https only. What is NOT in the record is the bundle id
// and the environment. Those are the owner's, from serve.json, whatever a request says.
const isApns = (s) => s.kind === 'apns';
const apnsEndpoint = (token) => `apns:${String(token).toLowerCase()}`;
const apnsToken = (s) => s.endpoint.slice('apns:'.length);
const apnsNow = (c = loadConfig()) => AP.apnsSetup(c.push.apns);
const apns = AP.createApns({ state: APNS_STATE });
// ONE DEVICE THAT HOLDS BOTH KINDS IS TOLD ONCE, by the app. What says it is one device is the
// address it subscribed from, when that is a tailnet address: a tailnet gives each device its own,
// and WireGuard is what proves a request came from it. Nothing else here can say so. Not the
// client: one passkey syncs to a phone and a tablet, and leaving the tablet out would be silence.
// So a subscription made over localhost, a proxy or the relay has no `from`, neither has one made
// before this was recorded, and such a pair is told twice, which docs/mobile.md says.
export const deviceAddress = (ip) => (classifyAddr(ip).kind === 'tailnet' ? String(ip) : '');
//   Returns the subscriptions to decide about, the app standing for the device with its browser
// subscriptions behind it as `also`: they are told only when the app certainly was not. While Apple is
// being left alone (`resting`) the browser speaks for the device instead, by the same rules.
export function oneDevice(subs, resting = () => false) {
  const app = new Map();
  for (const s of subs) if (isApns(s) && s.from && !resting(s)) app.set(s.from, s);
  const web = (s) => !isApns(s) && !!s.from;
  const spoken = new Set(subs.filter(web).map(s => s.from));
  return subs.filter(s => !(web(s) && app.has(s.from)) && !(isApns(s) && s.from && spoken.has(s.from) && !app.has(s.from)))
             .map(s => (app.get(s.from) === s ? { ...s, also: subs.filter(x => web(x) && x.from === s.from) } : s));
}
// The devices a push can reach now. One that needs Apple counts only while the setup is good: with it
// broken, the browser on the same phone goes on as if the app were not there. Said once per problem.
let apnsSaid = '';
function reachable(subs) {
  if (!subs.some(isApns)) return subs;
  const setup = apnsNow();
  if (!setup.ok && setup.problem !== apnsSaid) log(`push: a native app cannot be sent to — ${setup.problem}`);
  apnsSaid = setup.problem;
  return oneDevice(setup.ok ? subs : subs.filter(s => !isApns(s)), s => apns.resting(setup, apnsToken(s)) > 0);
}
// WHERE A TAP ON AN ALERT LANDS. Apple carries an id and nothing else: random, and good for one
// question to this server, GET /api/push/open, asked by the client it was sent to. The place stays
// here, 0600, for a week: an alert can sit on a lock screen that long, and a daemon that restarts
// under it (every deploy does) must still know it. Failing to write it down costs the place, not the push.
const OPENS_KEEP = 7 * 86400, OPENS_MAX = 300;
const readOpens = () => { try { const j = JSON.parse(fs.readFileSync(PUSH_OPENS, 'utf8')); return Array.isArray(j) ? j.filter(x => x && typeof x.id === 'string') : []; } catch { return []; } };
export function openTarget(events, open = '') {
  if (open) return { open };
  const at = new Map(events.map(e => [`${e.sock}/${e.session}`, e]));
  const [e] = at.values();
  return at.size === 1 && e.project && e.session ? { open: 'session', project: e.addr || e.project, session: e.session } : { open: 'home' };
}
function writeOpens(change) {
  const tmp = `${PUSH_OPENS}.${process.pid}.tmp`;
  try {
    const all = change(readOpens().filter(x => now() - x.at < OPENS_KEEP)).slice(-OPENS_MAX);
    fs.writeFileSync(tmp, JSON.stringify(all) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, PUSH_OPENS);
    return true;
  } catch (e) { log('push: could not write down where an alert opens:', e.message); return false; }
}
function openId(client, target) {
  const id = rand(16);
  return writeOpens(all => [...all, { id, client, at: now(), ...target }]) ? id : '';
}
// One alert to one device through Apple. The words come from the same payload a browser is sent, and
// carry its names only when `push.apns.details` is on AND `push.detail` is not anonymous.
//   `alert` is what one of a ghost's requests has of its own: its id, which is its collapse id too, its
// buttons, and whether it makes a sound.
async function apnsPost(s, payload, events, { force = false, alert = {} } = {}) {
  const c = loadConfig(), setup = apnsNow(c), token = apnsToken(s);
  const wait = force ? 0 : apns.resting(setup, token);
  if (!setup.ok || wait) return { outcome: 'no', status: 0, reason: '', wait, ...(setup.ok ? { resting: true } : { why: setup.problem }) };
  const words = AP.alertFor(payload, setup.details && c.push.detail !== 'anonymous');
  const r = await apns.send(setup, token, {
    body: AP.apnsBody(words, alert.id || openId(s.client, openTarget(events, payload.open)), alert),
    ttl: Number(c.push.ttl) || 900, ...(alert.id ? { collapse: alert.id } : {}) }, { force });
  if (r.dead) dropSub(s.endpoint, `Apple: HTTP ${r.status} ${r.reason}`);
  return r;
}
export const apnsSays = (r) => (r.status ? `HTTP ${r.status}${r.reason ? ` ${r.reason}` : ''}` : r.why || 'not asked');

// ONE PUSH TO ONE DEVICE, whichever kind it is, and what became of it: 'sent', 'maybe' (it went out
// and nothing came back, so it may have arrived) or 'no'.
//   A device whose last send did not surely arrive is not one this machine may answer for to the machine
// paired with it (ringsHere).
const pushDoubt = new Set();
async function pushTo(s, ...a) {
  const outcome = await pushOnce(s, ...a);
  if (outcome === 'sent') pushDoubt.delete(s.endpoint); else pushDoubt.add(s.endpoint);
  return outcome;
}
async function pushOnce(s, payload, events, tail = '', alert = {}) {
  if (isApns(s)) {
    const r = await apnsPost(s, payload, events, { alert });
    if (r.outcome === 'sent') log(`push: -> ${s.client} (native app) kind=${payload.kind} n=${payload.n}${tail} id=${r.id}`);
    else if (r.outcome === 'maybe') log(`push: ${s.client} (native app): ${r.why}; it may have arrived, so it is not sent again. id=${r.id}`);
    // THE KEY'S OWN FAULT IS SAID ONCE, not at every push it stops: `fleet-serve push` goes on saying it.
    else if (r.refused) { if (r.say) log(`push: Apple refuses to send — ${apnsSays(r)}: ${r.refused}. Not said again; fleet-serve push shows it`); }
    else if (!r.resting && !r.dead) log(`push: ${s.client} (native app) ${r.status ? 'refused with ' : 'unreachable: '}${apnsSays(r)}${r.wait ? `; Apple is left alone for ${r.wait}s` : ''}`);
    // Left alone is this device's own window, the one deviceSends reads: what is urgent waits it out.
    if (r.wait) pushLastSent.set(s.endpoint, now() + r.wait - (loadConfig().push.debounce ?? 30));
    return r.outcome;
  }
  let st;
  try { st = await pushPost(s, encryptPush(s, Buffer.from(JSON.stringify(payload)))); }
  catch (e) { log(`push: ${s.client} encrypt/post failed: ${e.message}`); return 'no'; }
  if (st && st.err) { log(`push: ${s.client} unreachable: ${st.err}`); return 'no'; }
  if (st === 404 || st === 410) { dropSub(s.endpoint, `HTTP ${st}`); return 'no'; }
  if (st >= 200 && st < 300) {
    // The one trace that a push happened. Without it, "my phone did not buzz" has
    // nothing on the Mac to check it against — and this repo's recurring failure is
    // the silent path, not the loud one. It names the kind and the count, never the
    // session: a log file is a surface too.
    log(`push: -> ${s.client} kind=${payload.kind} n=${payload.n}${tail}`);
    return 'sent';
  }
  log(`push: ${s.client} refused with HTTP ${st}`);
  return 'no';
}
// ...and to the DEVICE: the browser on the same phone is asked only when the app certainly was not
// told. Returns the endpoints that were, or may have been, so their windows start.
async function tell(s, payload, events, tail) {
  if (await pushTo(s, payload, events, tail) !== 'no') return [s.endpoint];
  const told = [];
  for (const w of s.also || []) if (await pushTo(w, payload, events, tail) !== 'no') told.push(w.endpoint);
  return told;
}

// EVERY KEY IS WRITTEN HERE, LITERALLY. Nothing is spread in from an event, so a field
// that appears in a status file — a note, a message, a transcript path — has no route
// into this object even if someone adds one to the hook tomorrow. That is Pablo's stated
// requirement made structural rather than reviewed.
export function pushPayload(events, detail) {
  const kinds = new Set(events.map(e => (PUSH_KINDS.has(e.kind) ? e.kind : 'answer')));
  const out = { v: 1, kind: kinds.size === 1 ? [...kinds][0] : 'mixed', n: events.length, at: now() };
  // WHERE A TAP SHOULD LAND, as one word from an enum rather than a name: an answer from
  // Jarvis opens the Jarvis screen, anything else opens the app where it was. Present in
  // anonymous mode too — it says which screen, not which project.
  let jm = null; try { jm = jarvis.readMarker(); } catch {}
  if (events.some(e => e.login || e.orgStopped || e.disk)) out.open = 'waiting';
  else if (jm && events.some(e => e.sock === jm.sock)) out.open = 'jarvis';
  // A push that is only about items a master holds for the owner opens the list of them (the
  // Projects screen), wherever the app was left: the answer is a reply to the item, not
  // whatever session happened to be on screen.
  else if (events.length && events.every(e => e.kind === 'waiting' || e.login)) out.open = 'waiting';
  // A push that is only about permission dialogs opens the first page, where their card is: each
  // one is answered there with Approve or Deny (web/ui/asks.jsx), whatever screen the app was on.
  else if (events.length && events.every(e => e.kind === 'permission')) out.open = 'asks';
  // AN ACCOUNT NOTICE (fleet-accounts) is the one kind that is not about a session: which
  // profile moved to which login, or ran out until when. Same rule as the rest — every key
  // literal, every name through NAME_OK, numbers as numbers — so web/sw.js composes the
  // sentence and the payload still has nowhere to put one. Names are dropped in anonymous
  // mode; the event word and the time are not, since neither says whose they are.
  //   Sessions stopped by the switch come before the switch itself: both are in one burst, and only
  // the first of the two is something to do.
  const acct = events.find(e => e.orgStopped && e.account) || events.find(e => e.kind === 'account' && e.account);
  if (acct) {
    const a = acct.account, named = detail !== 'anonymous';
    const EV = new Set(['switched', 'exhausted', 'needs-login', 'blocked', 'resumed', 'org-stopped']);
    const CAUSE = new Set(['limit', 'needs-login', 'blocked', 'by-hand', 'none-active']);
    out.account = { event: EV.has(a.event) ? a.event : 'switched' };
    if (CAUSE.has(a.cause)) out.account.cause = a.cause;
    if (a.limit === '5h' || a.limit === '7d') out.account.limit = a.limit;
    if (Number.isFinite(a.pct)) out.account.pct = Math.max(0, Math.min(100, Math.floor(a.pct)));
    if (Number.isFinite(a.until) && a.until > 0) out.account.until = Math.floor(a.until);
    if (['paused', 'running', 'mixed'].includes(a.workers)) out.account.workers = a.workers;
    if (Number.isInteger(a.stopped) && a.stopped > 0) out.account.stopped = Math.min(a.stopped, 999);
    if (named) {
      for (const k of ['profile', 'from', 'to', 'account']) { const v = safeName(a[k]); if (v) out.account[k] = v; }
      const nl = (Array.isArray(a.needs_login) ? a.needs_login : []).map(safeName).filter(Boolean).slice(0, 4);
      if (nl.length) out.account.needs_login = nl;
    }
  }
  // A PR WATCH THAT FIRED (lib/pr-watch.mjs): the number, what was watched for and what it came to,
  // each an enum or a number, and the project by name outside anonymous mode. Not the repository:
  // owner/name is a name this payload has no field for, and the project already says which.
  const pw = events.find(e => e.kind === 'watch');
  if (pw && Number.isInteger(pw.pr) && pw.pr > 0) {
    out.watch = { pr: pw.pr, when: PW.WHEN.includes(pw.when) ? pw.when : 'merged', outcome: PW.OUTCOMES.includes(pw.outcome) ? pw.outcome : 'merged' };
    if (detail !== 'anonymous' && safeName(pw.project)) out.watch.project = safeName(pw.project);
  }
  // A MACHINE'S DISK FILLING UP (lib/disk.mjs): what is free, and the few largest things that could
  // go, each a project and a worktree by name with a size in bytes (absent: not measured). The names
  // go in anonymous mode, and the machine's comes only when there is more than one to tell apart.
  const dk = events.find(e => e.kind === 'disk');
  if (dk) {
    out.disk = { free: Math.max(0, Math.floor(Number(dk.free) || 0)), total: Math.min(Math.max(0, Math.floor(Number(dk.total) || 0)), 9999) };
    if (detail !== 'anonymous') {
      if (safeName(dk.host)) out.disk.host = safeName(dk.host);
      const items = (dk.items || []).slice(0, disk.MOST).map(i => ({ project: safeName(i.project), name: safeName(i.name), ...(i.kind === 'docker' ? { docker: true } : {}), ...(Number.isFinite(i.bytes) ? { bytes: Math.floor(i.bytes) } : {}) })).filter(i => i.project && i.name);
      if (items.length) out.disk.items = items;
    }
  }
  if (detail !== 'anonymous') {
    const sessions = [];
    for (const e of events.slice(0, 4)) {
      const project = safeName(e.project), session = safeName(e.session);
      if (project && session) sessions.push({ project, session, kind: PUSH_KINDS.has(e.kind) ? e.kind : 'answer',
        ...(e.login && safeName(e.server) ? { server: safeName(e.server) } : {}),
        ...(e.kind === 'permission' && TOOL_KINDS.has(e.tool) ? { tool: e.tool } : {}) });
    }
    if (sessions.length) out.sessions = sessions;
  }
  return out;
}

// ── the watcher ─────────────────────────────────────────────────────────────
// EVERY PROFILE, because a push channel scoped to one fleet dir is the failure CLAUDE.md
// describes: work projects would notify and personal ones would be silent, with no error
// and nothing to grep. The dirs come from projects(), the same list the rest of this
// server resolves against, so a new profile cannot be missing from one and present in
// the other.
function fleetDirs() { return scanDirs(projects()); }
function sockProjects() {
  const m = new Map();
  for (const t of projects()) m.set(t.sock, t.name);
  return m;
}
// The hook's status files are the whole input: {sock, slot, status, ts, …}. Only those
// four fields are read, and `turn` — a resume turn's verdict — when the record has one. There is no transcript in a status file and this never opens one.
//
// NEWEST PER (sock, slot), which is not tidiness — it is the difference between a bell
// and a phone that buzzes every thirty seconds forever. Status files are keyed by SESSION
// ID, and two of them can name one session: a worker killed without a SessionEnd leaves
// its file behind with its last status, and the next session in that slot writes a second
// one. Both then answer for the same key, so every scan sees the status flip and every
// flip looks like a transition. Measured while building this, with a leftover need-you
// beside a live working: one push per scan, naming a session that was doing nothing.
// fleet-grid.mjs's fleetBySlot() has had this fix for a while — "keeping the newest entry
// per slot (avoids a stale/duplicate file shadowing the live one)" — and a second reader
// of the same files needs the same rule, or the two disagree about what the fleet is.
//   THE READER NOW LIVES IN lib/fleet-scan.mjs, because fleet-digest is that second
// reader: it wants exactly this scan, and a copy of it would be the drift described above
// with a third participant. The four-field rule is kept there, with the reason.
function scanFleet() { return scanStatus(fleetDirs()); }

const pushState = new Map();      // "<sock>/<slot>" -> the status we last saw
const waitBegan = new Map();      // ...and, of one that needs him, since when
const lastRead = new Map();       // client id -> when it last polled anything
const pushLastSent = new Map();   // endpoint -> when that device was last sent a push (deviceSends)
// The POSTs that are the owner typing on the web surface (lib/since-you-left.mjs): everything
// but what a device does on its own — its push subscription, its sign-in, a connected app's
// handshake — and the card's own read.
const WEB_TYPED = (p) => !/^\/api\/(push|auth|connect|pair|since|lock)(\/|$)/.test(p);

// ── SINCE YOU LEFT, ON THE PHONE: one push per absence ─────────────────────────
// The owner has been away when nothing was typed on ANY surface — the web app, the grid, a
// fleet pane, the Mac's own keyboard — for the away threshold (lib/since-you-left.mjs). When
// that is so and something now waits on them (a master's for-you item, a held PR, a session
// stopped on a prompt), ONE push goes, and no second one until they have been back: the
// absence is named by the moment they were last active, and a push is recorded against it.
// A phone that polled a moment ago is being looked at, so the absence is marked as seen
// instead of rung. Nothing at all is said while the owner was never seen anywhere: with no
// "when did they leave" there is no absence to be away for.
//   PURE, so the suite can walk it: `idle` seconds since the owner was active, `pushed` when
// the last since-push went, `readAt` the newest poll, `quiet` how recent a poll silences.
export function sinceStep({ idle, away, waits, pushed = 0, now: t, readAt = 0, quiet = 30 }) {
  if (!Number.isFinite(idle) || idle < away) return { send: false, why: 'here' };
  const left = t - idle;
  if (pushed >= left) return { send: false, why: 'told' };
  if (!waits) return { send: false, why: 'nothing waits' };
  if (readAt >= left && t - readAt < quiet) return { send: false, mark: true, why: 'looking' };
  return { send: true, left };
}
let sinceLook = 0;                // when sincePush last asked the keyboards (at most once a minute)
async function sincePush(subs, c) {
  const p = SYL.readPresence();
  const away = SYL.awaySecs();
  // The file first: typing on the web or in the grid within the threshold settles it, and the
  // keyboards (a Mac's HID, tmux, a paired host) are asked only when it does not.
  //   At most once a minute, and the keyboards are read WITHOUT filling the hold's 5s caches.
  // This runs on every tick, and the hold reads a cached value as current: a reading taken here
  // a second before a keystroke was what the next tick's hold decided on, so an event raised
  // while the owner typed went to the phone. An absence is 30 minutes; a minute's lag is nothing.
  const fileIdle = SYL.ownerIdle({ p, now: now() });
  // A return re-arms it, so the next absence is asked about on its first tick, not a minute in.
  if (fileIdle < away) { sinceLook = 0; return; }
  if (now() - sinceLook < 60) return;
  sinceLook = now();
  const readings = await presenceReadings({ keep: false });
  const kb = readings.filter(r => Number.isFinite(r.idle) && !r.locked).map(r => r.idle);
  const idle = Math.min(fileIdle, ...kb);
  const readAt = Math.max(0, ...subs.map(s => lastRead.get(s.client) || 0));
  const pre = sinceStep({ idle, away, waits: 1, pushed: Number(p.pushed) || 0, now: now(), readAt, quiet: c.push.quiet_after_poll ?? 30 });
  if (!pre.send && !pre.mark) return;
  const shown = shownToPhone();
  const card = await SYL.gatherCard(now() - idle, { list: shown, waiting: heldScan(shown).rows.filter(x => x.state === 'question' || x.state === 'waiting') });
  const step = sinceStep({ idle, away, waits: card.waits, pushed: Number(p.pushed) || 0, now: now(), readAt, quiet: c.push.quiet_after_poll ?? 30 });
  if (step.mark) { SYL.markPushed(now()); log(`push: since — the phone is open, ${card.waits} waiting shown there`); return; }
  if (!step.send) return;
  SYL.markPushed(now());
  sinceLook = 0;
  const payload = { v: 1, kind: 'since', n: card.waits, at: now() };
  for (const s of subs) await tell(s, payload, [], ` (away ${Math.round(idle / 60)}m)`);
}

// Which transitions are worth a phone buzzing. Both are Pablo's own words: "has an
// answer for me" and "is blocked on me".
//
// DERIVED FROM THE STATUS TRANSITION rather than from a new event in the hook, and the
// master is the reason. hooks/fleet-event.sh gates its inbox block on `SLOT != master`
// deliberately — that inbox exists for things needing the master, and a master's own
// turns do not belong in it — but an answer from the MASTER is exactly what was asked
// for. Deleting the gate would pollute the inbox to feed the phone; adding a second
// emitter would put a new write on the hottest path in the repo. The status file the
// hook already writes for every session, master included, carries the transition
// itself, so nothing new has to be emitted at all.
// A TRANSITION, WHICH MEANS THE FIRST SIGHT OF A SESSION IS A BASELINE AND NEVER A BUZZ.
// That is not only about the daemon's first scan. A status file that cannot be parsed on
// one tick — read while a writer had truncated it and not yet written — drops out of the
// scan, and a key that drops out is pruned; without this rule it comes back as brand new
// and a `need-you` sitting there since yesterday reads as a fresh block. Measured while
// building this: a non-atomic writer produced a second notification for a session nothing
// had happened to. The hook writes its files atomically (tmp + mv) so a real fleet does
// not tear them, and one MISSED buzz in the case where something else does is much
// cheaper than a phantom one — a bell that rings for nothing is a bell you learn to
// ignore, and §9's whole argument is that these have to be rare and true.
//   `state` and `silent` are for the rows of a paired machine (lib/paired-push.mjs), which have a map of
// their own: this machine's are read before that one is asked. What a silent machine had is kept, or it
// would all be a first sight, which rings for nothing, when it is back.
//   UNLESS THE DATE SAYS OTHERWISE (`last`, lib/push-state.mjs): a session that began to need him since the last
// look is a transition nobody saw, whether or not it was there then. A torn record that is back has its old date.
export function pushEvents(rows, { state = pushState, silent = new Set(), last = () => null } = {}) {
  const names = sockProjects(), events = [], seen = new Set();
  for (const r of rows) {
    const key = `${r.sock}/${r.slot}`;
    seen.add(key);
    const needs = r.status === 'need-you', at = r.began || r.ts, since = needs && PS.beganSince(at, last(r.host || ''), waitBegan.get(key));
    const known = since || state.has(key);
    const prev = since ? 'working' : state.get(key);
    if (needs && at > 0) waitBegan.set(key, at); else waitBegan.delete(key);
    // A RESUME TURN IS NOT AN ANSWER UNLESS IT MADE ONE. Every park and resume ends in a
    // turn, and a worker with nothing to pick up says so and stops: that was a buzz per
    // resume. The hook files the turn's verdict in the record (hooks/fleet-event.sh,
    // RESUME_TAG) — but the mod writes `ready` from inside Claude Code and can land before
    // the hook's Stop has judged the turn, so a `ready` still marked `resume` is not decided
    // yet: the old status is kept, and the next scan, which sees the verdict, decides.
    if (known && prev === 'working' && r.status === 'ready' && r.turn === 'resume') continue;
    // A HEARTBEAT THE SAME WAY (hooks/fleet-event.sh HEARTBEAT_PROMPT): held while undecided, and
    // a turn that said only HEARTBEAT_OK is not an answer anybody is waiting for.
    if (known && prev === 'working' && r.status === 'ready' && r.turn === 'heartbeat') continue;
    state.set(key, r.status);
    if (!known || prev === r.status) continue;
    const project = r.project || names.get(r.sock) || r.sock.replace(/^cf-/, '');
    const from = r.host ? { host: r.host, addr: r.addr, ...(r.ghost ? { ghost: true } : {}) } : {};
    if (r.status === 'need-you') events.push({ kind: 'needs-you', project, session: r.slot, sock: r.sock, ...from });
    // working -> ready is a turn that ENDED. `idle` (SessionStart) is not an answer, and
    // ready -> ready is the same session sitting where it was.
    else if (r.status === 'ready' && prev === 'working' && r.turn !== 'resumed' && r.turn !== 'heartbeat-ok') events.push({ kind: 'answer', project, session: r.slot, sock: r.sock, ...from });
  }
  for (const k of [...state.keys()]) if (!seen.has(k) && !silent.has(k.split('/')[0])) { state.delete(k); waitBegan.delete(k); }
  return events;
}

// ── "NOTIFY ME ABOUT WORKERS TOO": ONE SWITCH PER DEVICE, OFF UNLESS IT WAS TURNED ON ─────
// Every session in the fleet used to reach every device: a worker ending a turn, or stopping on a
// permission prompt that its lead approves anyway, buzzed the phone like a lead's answer did. So a
// device says whether it wants those, as `workers: true` on its subscription record (beside its
// endpoint and keys, cl.push in serve.json), and ONLY true is on: a record written before the
// switch existed has no field and gets no worker pushes, on purpose. What a device that said no
// still gets is everything that is not a worker's turn or block:
//   - a MASTER's answer and need-you, and a wake that could not reach it (its `undelivered`
//     event, which names the master and not the worker that sent it). A SUB-LEAD IS A WORKER HERE,
//     whatever its .parent tags say elsewhere: one helper made a worker a lead, and every turn it
//     ended buzzed a device that had said no, up to 35 times in an hour;
//   - a ghost (any session of the ghosts project, its holds, crashes and sign-ins);
//   - a secret, a login, an account notice, a master's waiting item, and a machine whose disk is
//     filling up.
// `worker(sock, slot)` is the one question asked of the fleet, so the rule above is testable as a
// table with no fleet dir behind it.
export function isWorkerEvent(ev, worker) {
  if (ev.secret || ev.login || ev.ghostHold || ev.ghostCrash || ev.ghostSignin || ev.ghostOpening || ev.ghost) return false;
  // A WORKER'S PERMISSION DIALOG IS ITS LEAD'S FIRST, AND IS NEVER LOST. No lead may approve one
  // (bin/fleet-answer refuses an agent's key), so the owner has to hear of it from somebody: from the
  // lead when its wake for that dialog landed, and otherwise from here, as the `untold` copy
  // lib/permission-asks.mjs untoldEvents makes of it.
  if (ev.untold) return false;
  if (ev.kind !== 'answer' && ev.kind !== 'needs-you' && ev.kind !== 'permission') return false;   // account, waiting
  return !!ev.sock && !!ev.session && worker(ev.sock, ev.session);
}
// The fleet's answer to "is this session a worker": anything that is neither a master nor a ghost.
export function fleetWorker({ ghostSock = '' } = {}) {
  return (sock, slot) => slot !== 'master' && !(ghostSock && sock === ghostSock);
}
export const workersOn = (sub) => sub.workers === true;
// Whether a device with that switch is told of this event at all.
export const hears = (workers, ev, worker) => (workers ? !ev.untold : !isWorkerEvent(ev, worker));
// A device's name on the wire: the first 16 characters of its endpoint's SHA-256, base64url.
// web/src/push.js computes the same from the endpoint it holds (deviceId there).
export const pushDeviceId = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest('base64url').slice(0, 16);
// WHAT EACH DEVICE IS SENT THIS TICK, AND WHO WAITS. Filtered per subscription BEFORE anything is
// sent, never in the service worker: iOS can revoke a subscription whose worker takes a push and
// shows nothing (the quiet_after_poll check in pushTick says the same of suppression).
//   THE BURST DEBOUNCE IS ONE PER BURST PER DEVICE. A device's window starts when IT was sent
// something, so a device whose list was empty has spent nothing: with one device that wants
// workers and one that does not, a worker finishing buzzes the first, and a lead answering five
// seconds later still reaches the second. One shared stamp would have let the first device's
// worker push swallow the second device's lead.
//   Returns `due` (each {s, events} to send now) and `waiting`: true when some device had
// something and every such device is inside its own window, which is the case the old single
// window handled by holding a release and the secrets for the next tick (pushTick keeps that).
//   And `late`: the dialogs nobody was told of (`untold`) that no device takes now, for pushTick to
// hold until one can: they wait a window out instead of being stragglers it drops. Only while some
// device has workers off, which is who they are for: with the last one switched on nobody will ever
// take them, and holding them again was a release and a log line on every scan.
//   `takes` leaves out what this kind of device hears of in another way (tellRequests).
export function deviceSends(subs, events, { now: t, debounce, last, worker, takes = () => true }) {
  const lists = subs.map(s => ({ s, events: events.filter(e => takes(s, e) && hears(workersOn(s), e, worker)) }))
                    .filter(x => x.events.length);
  const due = lists.filter(x => t - (last.get(x.s.endpoint) || 0) >= debounce);
  const late = subs.every(workersOn) ? [] : events.filter(e => e.untold && !due.some(x => x.events.includes(e)));
  return { due, waiting: lists.length > 0 && !due.length, late };
}

// ── A WAKE THAT NEVER LANDED IS A NEED-YOU FOR THE LEAD ─────────────────────
// The worker's own need-you buzzes above; what nothing announced is that its lead was never
// woken to deal with it. hooks/fleet-event.sh's deferred wake retries while the lead's input
// box reads occupied, and at ten minutes appends a line to <sock>.<kind>.undelivered (and goes
// on holding the wake: heldWakes, below) —
// a file nobody reads, so a worker sat on a permission prompt behind four of them until it
// was found by hand. That marker GROWING is the event: no status changes (the lead is
// idle, as it was), so the transition rule above cannot see it.
//   The kind names the target: `notify`, `jarvis` and `needyou` wake the socket's master, a
// sub-lead's is `<lead>.notify` or `<lead>.needyou` (a worker's need-you has a wake of its own,
// hooks/fleet-event.sh _needyou_nudge, so it cannot be held behind a finish's). A socket can carry dots no better than a session can be trusted not
// to, so the socket is matched against the ones the scan KNOWS, longest first.
//   SAME BASELINE RULE: the first sight of a marker is its size, never a buzz — a daemon
// starting next to a week of expiries must not ring for all of them.
export function undeliveredTarget(name, socks, suf = '.undelivered') {
  if (!name.endsWith(suf)) return null;
  const base = name.slice(0, -suf.length);
  const sock = [...socks].filter(s => base.startsWith(`${s}.`)).sort((a, b) => b.length - a.length)[0];
  if (!sock) return null;
  const kind = base.slice(sock.length + 1);
  if (kind === 'notify' || kind === 'jarvis' || kind === 'needyou') return { sock, session: 'master' };
  for (const k of ['.notify', '.needyou'])
    if (kind.endsWith(k) && kind.length > k.length) return { sock, session: kind.slice(0, -k.length) };
  return null;
}
export function undeliveredEvents(dirs, socks, sizes, names = new Map()) {
  const events = [], present = new Set();
  for (const dir of dirs) {
    let list = [];
    try { list = fs.readdirSync(dir); } catch { continue; }
    for (const n of list) {
      const t = undeliveredTarget(n, socks);
      if (!t) continue;
      const p = path.join(dir, n);
      let size;
      try { size = fs.statSync(p).size; } catch { continue; }
      present.add(p);
      const known = sizes.has(p), before = sizes.get(p);
      sizes.set(p, size);
      if (!known || size <= before) continue;
      const project = names.get(t.sock) || t.sock.replace(/^cf-/, '');
      events.push({ kind: 'needs-you', project, session: t.session, sock: t.sock, undelivered: true });
    }
  }
  for (const p of [...sizes.keys()]) if (!present.has(p)) sizes.delete(p);
  return events;
}
const undeliveredSizes = new Map();  // marker path -> its size at the last scan

// ── A WAKE STILL HELD IS ON THE OWNER'S LIST UNTIL IT LANDS ──────────────────
// The buzz above is one moment, at the timeout. The wake itself is not dropped there any more:
// hooks/fleet-event.sh goes on retrying for as long as the lead's box holds something, and
// rewrites <sock>.<kind>.blocked on every poll. One fleet's master sat 13 days with a stray
// character in its box, 14 wakes expiring behind it, and nothing a person would look at said
// so. So while the file is fresh the lead is a row in the queue (/api/waiting), worded as what
// the person can do about it — the box is theirs, and the fleet never clears or sends it.
//   ONE ROW PER LEAD, the earliest hold: a need-you and a finish held behind the same box are
// one thing to go and fix. FRESH means rewritten within HELD_STALE_MS (four of the retry's
// default polls): a retry killed without its trap leaves a file that is not a hold.
export const HELD_STALE_MS = 120_000;
export function heldWakes(list, nowMs = Date.now(), dirs = scanDirs(list)) {
  const bySock = new Map(list.map(t => [t.sock, t]));
  const socks = [...bySock.keys()];
  const by = new Map();
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const t = undeliveredTarget(n, socks, '.blocked');
      if (!t) continue;
      const p = path.join(dir, n);
      let st, text;
      try { st = fs.statSync(p); text = fs.readFileSync(p, 'utf8'); } catch { continue; }
      if (nowMs - st.mtimeMs > HELD_STALE_MS) continue;
      const [since, why] = text.split('\n')[0].split('\x1f');
      const s = Number(since) || 0;
      if (!s) continue;
      const key = `${t.sock}/${t.session}`, prev = by.get(key);
      if (prev && prev.since <= s) continue;
      const proj = bySock.get(t.sock);
      by.set(key, {
        project: proj.name, profile: proj.profile, session: t.session, key: `held:${key}`, id: 'held', state: 'held',
        text: why === '1' ? `${t.session}'s input box has unsent text` : `${t.session} shows no input box`,
        reason: 'a fleet wake is waiting for that box to be empty; send or clear what is there yourself — the fleet never will',
        at: s, since: s,
      });
    }
  }
  return [...by.values()].sort((a, b) => a.since - b.since);
}

// ── an account notice is a line in <fleet dir>/accounts.notify ──────────────
// lib/accounts.mjs appends one JSON line per switch / exhausted / needs-login / blocked / resumed.
// Read by growth, exactly as the undelivered markers are: the first sight of a file is a
// baseline (yesterday's switch is not news), and only the bytes added since are read. Each
// line becomes one event; pushPayload() copies its fields out by name, never by spreading.
export function accountEvents(dirs, sizes) {
  const events = [], present = new Set();
  for (const dir of dirs) {
    const p = path.join(dir, 'accounts.notify');
    let size;
    try { size = fs.statSync(p).size; } catch { continue; }
    present.add(p);
    const known = sizes.has(p), before = sizes.get(p) || 0;
    sizes.set(p, size);
    if (!known || size <= before) continue;
    let chunk = '';
    try {
      const fd = fs.openSync(p, 'r');
      try { const b = Buffer.alloc(Math.min(size - before, 65536)); fs.readSync(fd, b, 0, b.length, before); chunk = b.toString('utf8'); }
      finally { fs.closeSync(fd); }
    } catch { continue; }
    for (const line of chunk.split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j && typeof j === 'object') events.push({ kind: 'account', project: '', session: '', account: j });
    }
  }
  for (const p of [...sizes.keys()]) if (!present.has(p)) sizes.delete(p);
  return events;
}
const accountSizes = new Map();

// ── what each master holds for the owner: its ledger's FOR YOU items ────────
// mods/ghostfleet/hooks/ledger.js keeps what waits on the owner in the same ledger as what the
// session owes, told apart by one rule (forYou): the questions it asked them, each numbered one
// its own item, and the requests it holds until they decide. This is where they leave the
// session, and ONLY they do: what the session owes (an open ask, its promises) is its work, not
// the owner's, and listing it here is how a band said "3 open" over twenty questions. One
// reader for the list (/api/waiting) and the bell (waitingEvents), so the phone's list and
// the push cannot disagree about what is waiting. MASTERS ONLY: a worker's asks reach the
// owner through its master, and listing both would be the same ask twice.
//   The ledger is read whole, through the mod's own parseLedger/forYouItems, never a copy of
// their rules here. A file is re-read only when its mtime or size moved: the push watcher
// asks every few seconds and a master's ledger changes once a turn.
//   Rows carry the ask's TEXT, which is why they travel only on the authenticated read
// (/api/waiting, beside /api/session's transcript) and never into a push payload: the
// event below names a project and a kind, and pushPayload() copies nothing else out.
//   IMPORTED, NOT REQUIRED: the ledger's vocabulary is the mod's file, staged beside bin/ by
// cf-sync and shipped in the package, and a copy of the daemon without it (an older runtime,
// a hand-copied bin/) must still serve the phone everything else. So a failed import is the
// one feature off and a line in serve.log saying why — and /api/waiting says it too, rather
// than answering an empty list that would read as "nothing is waiting".
let L = null, ledgerWhy = '';
try { L = await import('../mods/ghostfleet/hooks/ledger.js'); }
catch (e) { ledgerWhy = `the mod's ledger.js could not be loaded (${String(e && e.message || e).split('\n')[0]})`; }
const ledgerCache = new Map();    // ledger path -> { st, l }
export function heldScan(list, nowMs = Date.now(), cache = ledgerCache, missed = undefined) {
  const bySock = new Map(list.map(t => [t.sock, t]));
  // `led`: the sockets whose lead has a ledger to read. `socks` is every lead there is.
  const rows = [], socks = new Set(), led = new Set(), live = new Set();
  if (!L) return { rows, socks, led };
  const { ledgerFile, parseLedger, forYouItems } = L;
  for (const m of masterRecords(scanDirs(list), missed)) {
    const t = bySock.get(m.sock);
    if (!t) continue;
    socks.add(m.sock);
    const file = ledgerFile(m.dir, m.sessionId);
    const st = stampOf(file);
    if (!st) continue;
    live.add(file);
    let hit = cache.get(file);
    if (!hit || hit.st !== st) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (missed && e.code !== 'ENOENT') missed(e); continue; }
      hit = { st, l: parseLedger(text) };
      cache.set(file, hit);
    }
    led.add(m.sock);
    for (const i of forYouItems(hit.l, nowMs))
      rows.push({ project: t.name, profile: t.profile, sock: m.sock, session: 'master', key: `${m.sessionId}:${i.id}`, ...i });
  }
  for (const f of [...cache.keys()]) if (!live.has(f)) cache.delete(f);
  rows.sort((a, b) => a.since - b.since || a.project.localeCompare(b.project));
  return { rows, socks, led };
}
// An item NEWLY waiting is the event, ONE per project however many entered at once (a turn
// that asks three things is one thing to come and answer). The same baseline rule as every
// other event here: the first sight of a master is what is already there, never a buzz, so
// the daemon starting beside yesterday's items does not ring for them; they are on the list.
// Keyed by the master's session and the item, so a restarted master (a new ledger whose ids
// start again at 1) cannot hide its first item behind the old session's.
//   An item the owner replied to that then waits again HAS newly entered waiting: it rings.
//   A master never seen before rings when one of its items began to wait since the last look.
export function waitingEvents({ rows, socks }, seen, silent = new Set(), last = () => null) {
  const cur = new Map([...socks].map(s => [s, new Set()]));
  const project = new Map();
  for (const r of rows) {
    if ((r.state !== 'waiting' && r.state !== 'question') || !cur.has(r.sock)) continue;
    cur.get(r.sock).add(r.key);
    project.set(r.sock, r);
  }
  const events = [];
  for (const [sock, keys] of cur) {
    const before = seen.get(sock), look = before ? null : last(project.get(sock)?.host || '');
    seen.set(sock, keys);
    if (before ? [...keys].some(k => !before.has(k)) : rows.some(r => r.sock === sock && keys.has(r.key) && PS.beganSince(r.since / 1000, look))) {
      const { project: name, host, addr } = project.get(sock);
      events.push({ kind: 'waiting', project: name, session: 'master', sock, ...(host ? { host, addr } : {}) });
    }
  }
  for (const k of [...seen.keys()]) if (!cur.has(k) && !silent.has(k.split('/')[0])) seen.delete(k);
  return events;
}
const waitingSeen = new Map();    // sock -> the waiting keys at the last scan
// The projects the owner can see: Jarvis switched off takes its project off the phone
// (/api/projects), and its master's items with it.
function shownToPhone() {
  const jHide = jarvis.enabled() ? null : jarvis.readMarkerFile();
  return projects().filter(t => !(jHide && t.name === jHide.name && t.profile === jHide.profile));
}

// ── PERMISSION DIALOGS, fleet-wide (lib/permission-asks.mjs) ──────────────────
// Every tool call a session is waiting on a human for, across the projects `list` names, read off
// the need-you panes with the same detector and the same capture /api/pane serves the phone — so a
// card's fingerprint is the one fleet-answer --expect compares against, and an Approve from the card
// lands only on the dialog the card showed. One cache for the push and the route: a scan every three
// seconds and an open card polling beside it capture a need-you pane once per record change between them.
const askCache = new Map();
const askSeen = new Map();
const askWait = new Map();        // the workers' dialogs whose lead has not been heard to be told
export async function fleetAsks(list = shownToPhone(), rows = scanFleet(), cache = askCache, more = {}) {
  const bySock = new Map(list.map(t => [t.sock, t]));
  const projectOf = new Map(list.map(t => [t.sock, t.name]));
  return PA.collectAsks(rows, { projectOf, cache, now: now(), ...more,
    capture: async (sock, slot) => { const t = bySock.get(sock); if (!t) return null; const r = await paneCapture(t, slot, 0); return r.error ? null : r.pane; } });
}

// ── the Claude accounts each listed profile runs on (fleet-accounts) ─────────
// What `fleet-accounts list` says, for the profiles this daemon already shows the phone and no
// other: A.describe() is the list's own words for each account, so the phone cannot word one
// differently from the desk. With the experiment off, that sentence and nothing else — no
// state file is read. Labels, figures, times and states only; describe() picks each field by
// name, and a login, an address or an organization is never one of them.
export function usageReport(list = shownToPhone(), now = A.nowS()) {
  const thr = A.threshold();
  if (!X.enabled('accounts')) return { ok: true, at: now, enabled: false, off: X.disabledWhy('accounts', 'accounts'), threshold: thr, profiles: [] };
  // Every profile the fleet shows, in the order the fleet lists them. One set up for switching is
  // described as `list` describes it; one that is not (no accounts.json) is a single account,
  // read from its own sessions' records (A.describeSingle) — so a profile running on one sign-in
  // is on the sheet too, and one hidden from the phone is on neither path.
  const managed = new Set(A.profiles());
  const shown = [...new Set(list.map(t => (t.profile === 'default' ? 'work' : t.profile)))];
  return { ok: true, at: now, enabled: true, threshold: thr,
           profiles: shown.map(p => (managed.has(p) ? A.describe(p, thr, now) : A.describeSingle(p, thr, now))) };
}

// ── at the Mac ──────────────────────────────────────────────────────────────
// A PHONE THAT BUZZES WHILE HE IS TYPING AT THE MAC is telling him what the screen in front
// of him already says. The poll-based quiet above cannot see this: the phone is in a pocket,
// not polling. So the Mac itself is asked whether anyone is at it — keyboard or mouse input
// within at_mac_idle seconds AND the screen unlocked — and while the answer is yes a push is
// HELD rather than sent. Held, not dropped: if he walks away (idle crosses the threshold, or
// the screen locks) while what was held is still unseen, ONE push goes then for what is left.
//   Both readings are ioreg, which needs no permission and costs ~10ms: HIDIdleTime on the
// IOHIDSystem class (nanoseconds since the last HID event, which is what the screensaver
// times), and IOConsoleLocked on the registry root (what loginwindow sets on a lock). They
// are read at most once per AT_MAC_CACHE seconds and only when a tick has something to
// decide — never per subscription.
//   macOS only. Elsewhere the reading is null and nothing is ever held, which is the old
// behaviour exactly. GHOSTFLEET_AT_MAC_FILE replaces both readings with a JSON file
// ({"idle": seconds, "locked": bool}) so the suite can drive the decision both ways.
const AT_MAC_CACHE = 5;
let macCache = { at: 0, v: null };
export function parseHidIdle(out) {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(out || ''));
  return m ? Number(m[1]) / 1e9 : null;
}
export function parseConsoleLocked(out) {
  const m = /"IOConsoleLocked"\s*=\s*(Yes|No)\b/.exec(String(out || ''));
  return m ? m[1] === 'Yes' : null;
}
const ioreg = (args) => new Promise((resolve) => {
  execFile('ioreg', args, { encoding: 'utf8', timeout: 3000, maxBuffer: 1024 * 1024 }, (e, out) => resolve(e ? '' : out));
});
async function readAtMac({ keep = true } = {}) {
  const inj = process.env.GHOSTFLEET_AT_MAC_FILE;
  if (inj) {
    try { const j = JSON.parse(fs.readFileSync(inj, 'utf8')); return { idle: Number(j.idle), locked: !!j.locked }; }
    catch { return null; }
  }
  if (process.platform !== 'darwin') return null;
  if (now() - macCache.at < AT_MAC_CACHE) return macCache.v;
  const [hid, root] = await Promise.all([ioreg(['-c', 'IOHIDSystem', '-r', '-k', 'HIDIdleTime', '-d', '1']), ioreg(['-n', 'Root', '-d', '1'])]);
  const idle = parseHidIdle(hid), locked = parseConsoleLocked(root);
  const v = idle == null ? null : { idle, locked: !!locked };
  if (keep) macCache = { at: now(), v };
  return v;
}
// A reading that could not be taken is "not at the Mac": an unreadable sensor must fail
// toward the old behaviour (a push), never toward silence.
export function atMac(reading, limit) {
  return !!(reading && limit > 0 && Number.isFinite(reading.idle) && reading.idle < limit && !reading.locked);
}

// ── at the keyboard: tmux, and the paired host ───────────────────────────────
// HID IS ONE KEYBOARD, AND A LINUX HOST HAS NONE. A fleet on a VM is typed into over SSH
// from another machine, so the VM has no ioreg and its reading was null — every push went to
// the phone while he was typing into that very fleet. Two more sources, and `here` is ANY of
// them saying yes (keyboardStep below); each one that cannot be read is simply absent, so
// atMac()'s rule holds for all three: no reading never holds.
//
// TMUX: the newest `client_activity` of an ATTACHED client on any socket this server serves.
// Measured on 3.7b: it is set when the client attaches and moved by its KEYSTROKES only —
// not by pane output, not by a resize, not by a command client like `display-message` — so a
// build printing into a pane nobody is at does not read as somebody there. `list-clients`
// lists attached clients and nothing else; no attached client is no reading, never "idle".
// The two fields are split by a TAB, the one byte every tmux this repo supports prints
// verbatim (CLAUDE.md, the tmux 3.4 vis(3) entry) — `\x1f` would come back as `\037`.
//   THE PHONE'S OWN TERMINAL IS A TMUX CLIENT TOO (a `-C` control client per open web
// terminal), and its keystrokes are the phone, not a keyboard. Its pid is left out, by pid:
// "control mode" would also drop a desktop terminal's tmux integration, which IS a keyboard.
//   No `locked` here: tmux cannot know, and an SSH session typing into a VM is a person at a
// keyboard whatever any screen says.
//
// THE PAIRED HOST: GET /api/presence answers {idle, locked} from that host's OWN readings —
// HID and tmux, never its own peers', so two hosts cannot answer each other in a circle, and
// the threshold is the ASKER's (each host's serve.json has its own). Asked over the pairing's
// signed request with a short timeout, cached like the HID reading, and a peer that does not
// answer is a reading that could not be taken.
const STACK_SOCK = process.env.CLAUDE_FLEET_STACK_SOCK || 'cf-stack';
const PEER_PRESENCE_TIMEOUT = 1500;
let tmuxCache = { at: 0, v: null };
const peerPresence = new Map();     // peer key -> { at, v }
export function parseClientActivity(out, skip = new Set()) {
  let newest = null;
  for (const line of String(out || '').split('\n')) {
    const [pid, at] = line.split('\t');
    if (!/^\d+$/.test(at || '') || skip.has(Number(pid))) continue;
    newest = Math.max(newest ?? 0, Number(at));
  }
  return newest;
}
const tmuxOut = (args) => new Promise((resolve) => {
  execFile('tmux', args, { encoding: 'utf8', timeout: 2000, maxBuffer: 1024 * 1024 }, (e, out) => resolve(e ? '' : out));
});
// The fleet sockets, plus the stack's: a stack's panes attach to the fleets, so a key typed
// there reaches the fleet's own client as well — but the stack's client is the one he holds.
async function readTmuxPresence({ keep = true } = {}) {
  if (now() - tmuxCache.at < AT_MAC_CACHE) return tmuxCache.v;
  const socks = [...new Set([...sockProjects().keys(), STACK_SOCK])];
  const mine = new Set([...terms].map(b => b.pid).filter(Boolean));
  const outs = await Promise.all(socks.map(s => tmuxOut(['-u', '-L', s, 'list-clients', '-F', '#{client_pid}\t#{client_activity}'])));
  let newest = null;
  for (const o of outs) { const n = parseClientActivity(o, mine); if (n != null) newest = Math.max(newest ?? 0, n); }
  const v = newest == null ? null : { idle: Math.max(0, now() - newest), locked: false };
  if (keep) tmuxCache = { at: now(), v };
  return v;
}
async function localPresence(o) {
  const [mac, tmux] = await Promise.all([readAtMac(o), readTmuxPresence(o)]);
  return [mac && { source: 'mac', ...mac }, tmux && { source: 'tmux', ...tmux }].filter(Boolean);
}
// What /api/presence answers: the freshest unlocked reading; a locked screen only when that
// is all there is; and nulls — which atMac() never counts — when nothing could be read.
export function presenceAnswer(readings) {
  const ok = readings.filter(r => r && Number.isFinite(r.idle));
  const open = ok.filter(r => !r.locked);
  if (open.length) return { idle: Math.min(...open.map(r => r.idle)), locked: false };
  if (ok.length) return { idle: Math.min(...ok.map(r => r.idle)), locked: true };
  return { idle: null, locked: null };
}
async function peerPresenceReadings(v = peers(), { keep = true } = {}) {
  return (await Promise.all(v.peers.map(async (peer) => {
    const hit = peerPresence.get(peer.key);
    if (hit && now() - hit.at < AT_MAC_CACHE) return hit.v;
    const r = await callPeer(peer, { pathq: '/api/presence', timeout: PEER_PRESENCE_TIMEOUT }, { fan: true });
    const j = r.status === 200 && r.json ? r.json : null;
    const val = j && Number.isFinite(j.idle) ? { source: 'peer', label: peer.label, idle: j.idle, locked: !!j.locked } : null;
    if (keep) peerPresence.set(peer.key, { at: now(), v: val });
    return val;
  }))).filter(Boolean);
}
// `keep: false` reads WITHOUT filling the caches — a fresh value is still served from them.
// The caches exist for the hold, and a reading the hold did not ask for must not stand in for
// one it will: see sincePush.
async function presenceReadings({ keep = true } = {}) {
  const [local, remote] = await Promise.all([localPresence({ keep }), peerPresenceReadings(undefined, { keep })]);
  return [...local, ...remote];
}
// One reading in the words serve.log uses. The HID one keeps its old wording exactly —
// "(idle 14s)" — so a log line from before this change reads the same after it.
export function describeReading(r) {
  const what = r.locked ? 'screen locked' : `idle ${Math.round(r.idle)}s`;
  return r.source === 'tmux' ? `tmux, ${what}` : r.source === 'peer' ? `peer ${r.label}, ${what}` : what;
}
// THE PRESENCE HALF OF THE DECISION, PURE: whether any reading holds, which one, and how the
// log line should name the place. "the Mac" only when the Mac's own HID is the reading that
// speaks — a VM's tmux client is a keyboard, not a Mac.
export function keyboardStep(readings, limit) {
  const holder = readings.find(r => atMac(r, limit)) || null;
  const macOnly = readings.length > 0 && readings.every(r => r.source === 'mac');
  const place = holder ? (holder.source === 'mac' ? 'the Mac' : 'the keyboard') : macOnly ? 'the Mac' : 'the keyboard';
  const why = holder ? ` (${describeReading(holder)})` : readings.length ? ` (${readings.map(describeReading).join(' · ')})` : '';
  return { here: !!holder, holder, place, why };
}
// Whether the session has moved on from the event: a need-you that is no longer need-you
// was answered (at the Mac, most likely), and an answer whose session is working again was
// read and replied to. A session that is gone has nothing left to tell him about.
//   An UNDELIVERED wake is about a lead that is idle, and idle is the state it was stuck in,
// so it is resolved only by the lead taking a turn — "not need-you" would drop it at once.
export function pushResolved(ev, status) {
  // A ghost's held call is answered in its chat, and only that answers it: the turn that made the
  // call ended on it, so its session reads idle from the moment it was held.
  if (ev.ghostHold) return ev.request ? !requestOpen(ev.request) : !ghostHoldLive.has(ev.ghostHold);
  if (ev.ask) return !requestOpen(ev.ask);
  // ...and a crashed ghost only by being started or removed: its session is gone either way.
  if (ev.ghostCrash) return !ghostCrashLive.has(ev.ghostCrash);
  // ...and one asking for a sign-in by being signed in, started or removed.
  if (ev.ghostSignin) return !ghostSigninLive.has(ev.ghostSignin);
  // ...and one that waits on Claude's own question by that question being answered, whichever way.
  if (ev.ghostOpening) return !ghostOpeningLive.has(ev.ghostOpening);
  if (ev.secret) {
    const expires = secretLive.get(ev.id);
    return !expires || expires <= Date.now();
  }
  if (ev.login) return false;
  // Stopped on the other-organization dialog, until none of that profile's sessions is.
  if (ev.orgStopped) return !orgSeen.has(ev.orgStopped);
  // A full disk, until there is room on it again.
  if (ev.disk) return !diskLive.has(ev.disk);
  // An account notice belongs to no session, so no status can answer it: only the phone
  // polling (readAt) or the hold expiring does.
  if (ev.kind === 'account') return false;
  // Nor can a master's waiting item: the master is often working on other things while one
  // waits, so its status says nothing about whether the owner has seen the item.
  if (ev.kind === 'waiting') return false;
  // Nor what a ghost learned: it is told in the morning, to a ghost that sleeps as to one that works.
  if (ev.told) return false;
  if (status === undefined) return true;
  if (ev.undelivered) return status === 'working';
  return ev.kind === 'needs-you' || ev.untold ? status !== 'need-you' : status === 'working';
}
// THE DECISION, PURE, so the suite can drive every rule without a clock or a Mac.
//   held     [{ev, at}] waiting for him to leave
//   events   this tick's fresh transitions
//   here     atMac() now          readAt   newest poll by any subscribed phone (seconds)
//   status   (key) -> the session's status now, for pushResolved()
// Returns what is still held, what to send now, and one log line per decision.
//   place    how the log names where he is ('the Mac', or 'the keyboard' — keyboardStep)
export function holdStep(held, { events, here, now: t, hold, readAt, status, place = 'the Mac' }) {
  const log = [], keep = [];
  let expired = 0, seen = 0;
  const key = (e) => e.secret ? `secret/${e.id}` : e.ask ? `ask/${GA.keyOf(e.ask)}` : e.ghostHold ? `ghost/${e.ghostHold}` : e.ghostCrash ? `ghost-crash/${e.ghostCrash}` : e.orgStopped ? `org/${e.orgStopped}` : e.disk ? `disk/${e.disk}` : `${e.sock}/${e.session}`;
  // An `untold` copy is for other devices than its original, so it does not stand in for it here.
  //   Nor does one sent again for one device alone (PP.recheck), for the others.
  const line = (e) => (e.only ? `only/${e.only}/${key(e)}` : e.untold ? `untold/${key(e)}` : key(e));
  const newer = new Set(events.map(line));
  for (const h of held) {
    if (t - h.at >= hold) { expired++; continue; }
    // "Seen": the phone polled after it, or the session has moved on, or a newer event for
    // the same session supersedes it (one session, one line on the lock screen).
    //   A poll says that he looks at the app, not that what began while nobody looked was on its list.
    if ((readAt > h.at && !h.ev.missed) || pushResolved(h.ev, status(key(h.ev))) || newer.has(line(h.ev))) { seen++; continue; }
    keep.push(h);
  }
  if (expired) log.push(`push: expired ${expired} held after ${hold}s at ${place}`);
  if (seen) log.push(`push: dropped ${seen} held as seen`);
  if (here) {
    // A credential request expires while its agent waits. Keyboard activity is not
    // evidence that its modal was seen; authenticated screen reads still silence it.
    //   Nor that a full disk was: nothing on the screen he is at says it, it is sent once, and
    // held it would expire unsent after ten minutes of him working.
    const urgent = keep.filter(h => urgentEvent(h.ev));
    const ordinary = keep.filter(h => !urgentEvent(h.ev));
    for (const ev of events) (urgentEvent(ev) ? urgent : ordinary).push({ ev, at: t });
    const n = events.filter(e => !urgentEvent(e)).length;
    if (n) log.push(`push: held ${n} — at ${place}`);
    return { held: ordinary, send: urgent.map(h => h.ev), released: urgent.length, kept: [...ordinary, ...urgent], log };
  }
  if (keep.length) log.push(`push: released ${keep.length} held — left ${place}`);
  return { held: [], send: [...keep.map(h => h.ev), ...events], released: keep.length, kept: keep, log };
}
// The two that go out while he is at the keyboard, and that a burst's window delays and never drops.
const urgentEvent = (e) => !!(e.secret || e.disk);
// ...and one more kind is never dropped by it: what a look after a gap found.
const staysEvent = (e) => urgentEvent(e) || e.missed === true;
let pushHeld = [];
// Nor by a push that reached nobody, for a machine that starts is often not on the network yet: tried again
// after a while, for as long as the desk would have held it.
let pushLater = [];               // [{ ev, at, after }]
const TRY_AGAIN = 30;
const secretSeen = new Set();
const secretLive = new Map();
//   `silent`: the machines that gave no answer now, whose requests are neither gone nor, later, new again.
export function secretPushEvents(rows, silent = new Set()) {
  if (!rows) { try { rows = secrets.pendingRequests(secrets.secretDir()); } catch { rows = []; } }
  const key = r => `${r.host_key || ''}/${r.id}`;
  const quiet = (id) => silent.has(id.slice(0, id.indexOf('/')));
  for (const id of secretLive.keys()) if (!quiet(id)) secretLive.delete(id);
  for (const r of rows) secretLive.set(key(r), r.expires);
  const live = new Set(rows.map(key));
  for (const id of secretSeen) if (!live.has(id) && !quiet(id)) secretSeen.delete(id);
  return rows.flatMap(r => {
    const id = key(r);
    if (secretSeen.has(id)) return [];
    secretSeen.add(id);
    // Only an enum and an opaque id reach the push machinery; no reason or value.
    return [{ kind: 'needs-you', secret: true, sock: '', session: '', id }];
  });
}
// ASK ME FIRST: a call a ghost made and Ghostfleet held for the owner (lib/ghosts.mjs guardCheck)
// is a need-you on that ghost's session, once per held call. Only its id and the session's name
// reach the payload; what the call would do stays in the chat.
const ghostHoldSeen = new Set();
const ghostHoldLive = new Set();
export function ghostHoldEvents(rows) {
  if (!rows) {
    rows = [];
    try {
      const t = ghosts.ghostsProject();
      if (t) for (const a of ghosts.list()) for (const h of a.holds) if (!h.state) rows.push({ id: h.id, sock: t.sock, project: t.name, session: a.slug });
    } catch {}
  }
  ghostHoldLive.clear();
  for (const r of rows) ghostHoldLive.add(r.id);
  for (const id of ghostHoldSeen) if (!ghostHoldLive.has(id)) ghostHoldSeen.delete(id);
  return rows.flatMap((r) => {
    if (ghostHoldSeen.has(r.id)) return [];
    ghostHoldSeen.add(r.id);
    return [{ kind: 'needs-you', ghostHold: r.id, sock: r.sock, project: r.project, session: r.session }];
  });
}
// A GHOST THAT CRASHED THREE TIMES (lib/ghosts.mjs keep) is left stopped, and that is one
// need-you on its session: said once per give-up, open until the owner starts it again or removes
// it. Nothing of what its pane said reaches the payload; that is on its card.
const ghostCrashSeen = new Set();
const ghostCrashLive = new Set();
export function ghostCrashEvents(rows) {
  if (!rows) {
    rows = [];
    try {
      const t = ghosts.ghostsProject();
      if (t) for (const a of ghosts.list()) if (a.crashed) rows.push({ id: `${a.slug}@${a.crashed.at}`, sock: t.sock, project: t.name, session: a.slug });
    } catch {}
  }
  ghostCrashLive.clear();
  for (const r of rows) ghostCrashLive.add(r.id);
  for (const id of ghostCrashSeen) if (!ghostCrashLive.has(id)) ghostCrashSeen.delete(id);
  return rows.flatMap((r) => {
    if (ghostCrashSeen.has(r.id)) return [];
    ghostCrashSeen.add(r.id);
    return [{ kind: 'needs-you', ghostCrash: r.id, sock: r.sock, project: r.project, session: r.session }];
  });
}
// A GHOST WHOSE CLAUDE IS NOT SIGNED IN (lib/ghosts.mjs keep) is not restarted, and that is one
// need-you on its session, the same shape as a crash: said once per time it was found asking, open
// until its pane stops asking, the owner starts it, or it is removed. Its session, when it has one,
// is at the sign-in screen, which the account scan below would say a second time: that one is
// left out for a ghost this already said it about.
const ghostSigninSeen = new Set();
const ghostSigninLive = new Set();
function ghostSigninRows() {
  const rows = [];
  try {
    const t = ghosts.ghostsProject();
    if (t) for (const a of ghosts.list()) if (a.signin) rows.push({ id: `${a.slug}@${a.signin.at}`, sock: t.sock, project: t.name, session: a.slug });
  } catch {}
  return rows;
}
export function ghostSigninEvents(rows = ghostSigninRows()) {
  ghostSigninLive.clear();
  for (const r of rows) ghostSigninLive.add(r.id);
  for (const id of ghostSigninSeen) if (!ghostSigninLive.has(id)) ghostSigninSeen.delete(id);
  return rows.flatMap((r) => {
    if (ghostSigninSeen.has(r.id)) return [];
    ghostSigninSeen.add(r.id);
    return [{ kind: 'needs-you', ghostSignin: r.id, sock: r.sock, project: r.project, session: r.session }];
  });
}
// A GHOST CLAUDE ASKS SOMETHING OF ITS OWN BEFORE IT STARTS (lib/ghosts.mjs opening): no hook of ours has
// run in that session yet, so nothing else says that it waits. The same shape once more: said once per wait,
// open until it is answered, which the keeper sees.
const ghostOpeningSeen = new Set();
const ghostOpeningLive = new Set();
export function ghostOpeningEvents(rows) {
  if (!rows) {
    rows = [];
    try {
      const t = ghosts.ghostsProject();
      if (t) for (const a of ghosts.list()) if (a.opening?.state === 'asking') rows.push({ id: `${a.slug}@${a.opening.at}`, sock: t.sock, project: t.name, session: a.slug });
    } catch {}
  }
  ghostOpeningLive.clear();
  for (const r of rows) ghostOpeningLive.add(r.id);
  for (const id of ghostOpeningSeen) if (!ghostOpeningLive.has(id)) ghostOpeningSeen.delete(id);
  return rows.flatMap((r) => {
    if (ghostOpeningSeen.has(r.id)) return [];
    ghostOpeningSeen.add(r.id);
    return [{ kind: 'needs-you', ghostOpening: r.id, sock: r.sock, project: r.project, session: r.session }];
  });
}
// The account rows a ghost's own need-you already covers, as loginPushEvents keys them.
// One whose sign-in ran out is the keeper's to write down within a tick, and is said then: not here first,
// which would ring twice for one thing.
export const ghostSaidSignin = (rows = ghostSigninRows()) => {
  const said = new Set(rows.map(r => `${r.sock}/account:${r.session}`));
  if (ghosts.keeping() && ghosts.seenRanOut().length) { try { const t = ghosts.ghostsProject(); if (t) for (const s of ghosts.seenRanOut()) said.add(`${t.sock}/account:${s}`); } catch {} }
  return said;
};
const loginSeen = new Set();
async function loginPushEvents() {
  const { items, stopped } = await loginsNow(shownToPhone(), { fresh: true });
  // The subscribed phone may belong only to this Linux host. Read its peer's pending
  // logins on the same signed, scoped channel the app uses, without a second hop.
  const asked = now(), fan = await loginFan({ client: { id: 'push' } }, 5000), got = now();
  for (const { peer, r } of fan || []) if (r.status === 200 && Array.isArray(r.json?.items))
    for (const item of r.json.items) items.push({ ...item, project: addrOf(item.project, peer), sock: `${peer.key}/${item.sock}` });
  // The other-organization dialog, off the same two reads. A machine that did not answer has said
  // nothing about its sessions, so what was already pushed for it is kept.
  const silent = new Set();
  const low = lowDisks(shownToPhone());
  for (const { peer, r } of fan || []) if (r.status === 200) { stopped.push(...peerStopped(r.json, peer)); low.push(...peerDisk(r.json, peer)); } else silent.add(peer.key);
  // What the ghosts there wait on their owner for, by the same rule about a machine that did not answer.
  // What a machine that did answer could not read (PP.HALVES) is kept in the same way, that half alone.
  const unread = new Map((fan || []).filter(f => f.r.status === 200).map(({ peer, r }) => [peer.key, PP.cleanUnread(r.json?.unread)]));
  const without = (half) => new Set([...silent, ...[...unread].filter(([, u]) => u.has(half)).map(([k]) => k)]);
  peerRequests = { silent: without('ghosts'), rows: (fan || []).flatMap(({ peer, r }) => (r.status === 200 ? GA.cleanRows(r.json?.ghosts, peer.key) : [])), hosts: (fan || []).map(f => f.peer.key) };
  // Its sessions, its leads' items and its dialogs, and the devices it rings itself (lib/paired-push.mjs).
  const said = (fan || []).filter(f => f.r.status === 200).map(({ peer, r }) => ({ key: peer.key, ...PP.incoming(r.json?.push, peer.key, got), noAsks: unread.get(peer.key).has('push') || unread.get(peer.key).has('asks'), rings: PP.cleanDevices(r.json?.rings) }));
  peerPush = { silent, unread: without('push'), said, asked };
  // A sign-in on a pane that could not be read, or on a machine that said nothing, has not been taken care of.
  const blind = new Set(stopped.filter(r => r.unread).map(r => `${r.host_key ? `${r.host_key}/` : ''}account-profile:${r.profile}`));
  return [...diskEventsFrom(low, diskPushed(), silent, { hosts: 1 + peers().peers.length, keep: keepDiskPushed }),
          ...loginEventsFrom(items, loginSeen, ghostSaidSignin(), { signinPane: ghosts.SIGNIN_PANE, ghostProject: ghosts.projectName(), keep: k => blind.has(k) || silent.has(k.split('/')[0]) }),
          ...orgEventsFrom(stopped, orgSeen, silent)];
}
// ONE PUSH PER PROFILE for sessions stopped on the other-organization dialog (lib/org-dialog.mjs).
// About ten stop together when a login changes organization, and more join as each gets its next
// message: that is one thing to tell the owner, once. The card on the Queue is read live, so it
// gains and loses sessions without a push. The key is forgotten when no session of that profile is
// on the dialog, so the next change is news again; never on a read that failed, or a machine that
// slept through one scan would ring again for sessions already told.
const orgSeen = new Set();
const orgKey = (r) => `${r.host_key || ''}/${r.profile}`;
export function orgEventsFrom(rows, seen, silent = new Set()) {
  const live = new Set(rows.filter(r => r.sessions.length || r.unread).map(orgKey));
  for (const key of seen) if (!live.has(key) && !silent.has(key.slice(0, key.indexOf('/')))) seen.delete(key);
  return rows.flatMap((r) => {
    const key = orgKey(r);
    if (!r.sessions.length || seen.has(key)) return [];
    seen.add(key);
    return [{ kind: 'account', orgStopped: key, project: '', session: '',
              account: { event: 'org-stopped', profile: r.profile, stopped: r.sessions.length } }];
  });
}
// ONE PUSH FOR A MACHINE WHOSE DISK IS FILLING UP. lib/disk.mjs decides when that is news, once for
// every governor on the machine, and names each warning with a key of its own; this sends each key
// once. WRITTEN DOWN, unlike the sets above: a warning can stay open for days, and a daemon that
// restarts under it (every deploy does) would ring again for the same one.
const diskLive = new Set();
const diskPushedFile = () => path.join(disk.stateDir(), 'pushed.json');
function diskPushed() {
  try { const v = JSON.parse(fs.readFileSync(diskPushedFile(), 'utf8')); return new Set(Array.isArray(v) ? v.filter(k => typeof k === 'string') : []); } catch { return new Set(); }
}
function keepDiskPushed(seen) {
  try {
    fs.mkdirSync(disk.stateDir(), { recursive: true });
    fs.writeFileSync(`${diskPushedFile()}.${process.pid}`, JSON.stringify([...seen]));
    fs.renameSync(`${diskPushedFile()}.${process.pid}`, diskPushedFile());
  } catch (e) { log('push: could not write down a disk warning as sent:', e.message); }
}
export function diskEventsFrom(rows, seen, silent = new Set(), { hosts = 1, keep = () => {} } = {}) {
  const key = (r) => `${r.host_key || ''}/${r.id}`, live = new Set(rows.map(key)), was = [...seen].join('\n');
  for (const k of seen) if (!live.has(k) && !silent.has(k.slice(0, k.indexOf('/')))) seen.delete(k);
  for (const k of diskLive) if (!live.has(k) && !silent.has(k.slice(0, k.indexOf('/')))) diskLive.delete(k);
  const events = rows.flatMap((r) => {
    const k = key(r);
    diskLive.add(k);
    if (seen.has(k)) return [];
    seen.add(k);
    return [{ kind: 'disk', disk: k, project: '', session: '', free: r.free, total: r.total, items: r.items, ...(hosts > 1 ? { host: r.host } : {}) }];
  });
  if ([...seen].join('\n') !== was) keep(seen);
  return events;
}
// ONE PUSH PER PROFILE for a Claude account that needs signing in. A login belongs to the profile
// (its config dir), not to a session, so when it runs out every worker on it stops together:
// eight workers on an expired login were eight pushes saying one thing. The key is the profile
// (a paired machine's own, prefixed by its key); it is forgotten once no session of that profile
// asks, so the next time it runs out is news again. A row with no profile keeps its session's key.
export function loginEventsFrom(items, seen, saidByGhost = new Set(), { signinPane = '', ghostProject = '', now = Date.now(), keep = () => false } = {}) {
  const accountKey = item => `${item.sock}/account:${item.session}`;
  const profileKey = item => (item.profile
    ? `${String(item.sock).includes('/') ? String(item.sock).split('/')[0] + '/' : ''}account-profile:${item.profile}`
    : accountKey(item));
  const activeAccounts = new Set(items.filter(i => i.kind === 'account' && !i.used
    && (i.status === 'needs-login' || i.expires > now)).map(profileKey));
  for (const key of seen) if ((key.includes('/account:') || key.includes('account-profile:')) && !activeAccounts.has(key) && !keep(key)) seen.delete(key);
  const events = [];
  for (const item of items) {
    const key = item.kind === 'account' ? profileKey(item) : `${item.sock}/${item.id}`;
    if (item.kind === 'account' && saidByGhost.has(accountKey(item))) continue;
    // The sign-in sheet's own pane (lib/ghosts.mjs SIGNIN_PANE) is asked for by a person at that
    // sheet: a push telling them so is noise.
    if (item.kind === 'account' && item.session === signinPane && item.project.split('@')[0] === ghostProject) continue;
    if (item.used || (item.status !== 'needs-login' && item.expires <= now) || seen.has(key)) continue;
    seen.add(key);
    events.push({ kind: 'needs-you', login: true, server: item.server, project: item.project.split('@')[0], session: item.session, sock: item.sock });
  }
  return events;
}

// ── A PAIRED MACHINE'S SESSIONS RING HERE TOO (lib/paired-push.mjs) ───────────────────────────
// The phone is subscribed on one machine and the sessions run on both. That machine's rows come with its
// sign-ins (loginPushEvents), and the rules above run over them.
//   `silent` gave no answer; `unread` is those and the ones that could not read their own sessions.
let peerPush = { silent: new Set(), unread: new Set(), said: [], asked: 0 };
let peerLeft = [];                                                    // left to the other machine: PP.recheck
const peerState = new Map(), peerWaiting = new Map(), peerAsks = new Map(), peerHoldLook = GA.createLook();
const statusOf = (k) => pushState.get(k) ?? peerState.get(k);
function peerForget() { peerState.clear(); peerWaiting.clear(); peerAsks.clear(); peerHoldLook.clear(); peerLeft = []; }
function pairedEvents({ filtering, worker, requests, grace, last }) {
  const { silent, unread, said } = peerPush, events = pushEvents(said.flatMap(p => p.rows), { state: peerState, silent: unread, last });
  events.push(...waitingEvents({ rows: said.flatMap(p => p.held.rows), socks: new Set(said.flatMap(p => [...p.held.socks])) }, peerWaiting, unread, last));
  // A DIALOG THERE CANNOT BE ANSWERED FROM HERE (no fleet_answer in PAIR_VERBS, and /api/asks is not for a
  // paired machine), so it is a need-you and not "open to approve". The session's own need-you, when both
  // are news in one scan, is that same thing.
  const rang = new Set(events.map(e => `${e.kind}/${e.sock}/${e.session}`));
  for (const k of [...peerAsks.keys()]) if (!silent.has(k) && !said.some(p => p.key === k)) peerAsks.delete(k);
  for (const p of said) {
    if (!peerAsks.has(p.key)) peerAsks.set(p.key, { seen: new Map(), wait: new Map() });
    if (p.noAsks) continue;
    const { seen, wait } = peerAsks.get(p.key), at = new Map(p.asks.map(a => [`${a.sock}/${a.session}`, a]));
    const news = PA.askEvents(p.asks, seen).map(({ tool, ...e }) => ({ ...e, kind: 'needs-you', host: p.key, addr: at.get(`${e.sock}/${e.session}`).addr, ...(p.rows.some(r => r.ghost && r.sock === e.sock) ? { ghost: true } : {}) }));
    events.push(...news.filter(e => !rang.has(`needs-you/${e.sock}/${e.session}`)));
    if (filtering) events.push(...PA.untoldEvents(news, p.asks, wait, { worker, wake: a => a.lead, now: now(), grace })); else wait.clear();
  }
  // For a browser, a held act of a ghost there is what one of a ghost here is. The app has it from tellRequests.
  const holds = requests.rows.filter(r => r.host && r.what === 'hold');
  events.push(...peerHoldLook.next(holds, { now: now(), silent: peerRequests.silent, hosts: said.map(p => p.key) })
    .map(r => ({ kind: 'needs-you', ghostHold: GA.keyOf(r), request: r, host: r.host, sock: `${r.host}/ghosts`, session: r.ghost,
                 project: `${ghosts.projectName()} on ${r.host}`, addr: P.joinAddr(ghosts.projectName(), r.host) })));
  return events;
}
// WHO RINGS FOR THE OTHER MACHINE'S EVENT, when the phone is subscribed on both: that machine, if it says it
// rings this very device for this kind of event. `test` is that kind. It is remembered, and looked at again:
// is the device still named there at all. Not `test` again, or a switch turned meanwhile would ring twice.
const deviceIds = (s) => ({ app: isApns(s) ? pushDeviceId(s.endpoint) : '', from: PP.deviceMark(s.from) });
const ringsThere = (s, ev, test) => !!peerPush.said.find(p => p.key === ev.host)?.rings.some(d => PP.sameDevice(d, deviceIds(s)) && test(d));
function leftThere(s, ev, test) {
  if (!ev.host || !ringsThere(s, ev, test)) return false;
  const was = peerLeft.find(l => l.ev === ev && l.endpoint === s.endpoint);
  if (was) was.at = now(); else peerLeft.push({ ev, endpoint: s.endpoint, at: now() });
  return true;
}
// ...and what this machine says of itself to the other. A device is named by the app only while its app is
// told, and by its address only while something on it is.
function ringsHere() {
  try {
    const setup = apnsNow();
    return reachable(allSubs()).map((s) => {
      const app = isApns(s) && !pushDoubt.has(s.endpoint) && !apns.resting(setup, apnsToken(s)), web = (isApns(s) ? s.also || [] : [s]).some(x => !pushDoubt.has(x.endpoint));
      return app || web ? { ...(app ? { app: pushDeviceId(s.endpoint) } : {}), ...(s.from ? { from: PP.deviceMark(s.from) } : {}), workers: workersOn(s) } : null;
    }).filter(d => d && (d.app || d.from)).slice(0, PP.MOST.devices);
  } catch { return []; }
}
// What waits here for the one that asks, and which halves of it could not be read (PP.HALVES). Whether the
// ghosts are shared is set in the same folders, so without them nothing can be said of the ghosts either.
//   FOR FIVE MINUTES AND NO LONGER: a file that nobody will ever be able to read must not keep a whole machine
// silent. After that, what can be read is the answer.
const pairAskCache = new Map(), pairLedgerCache = new Map(), BLIND = 300;
let blindSince = 0;
async function pushFacts(shown) {
  let missed = null;
  const blind = (e) => {
    if (!blindSince) { blindSince = now(); log('push: could not read what waits here for a paired machine:', e.message); }
    return now() - blindSince < BLIND;
  };
  try {
    const dirs = fleetDirs(), note = (e) => { missed ||= e; }, rows = scanStatus(dirs, note), held = heldScan(shown, Date.now(), pairLedgerCache, note);
    if (!missed) blindSince = 0; else if (blind(missed)) return { push: null, unread: ['push', 'ghosts'] };
    let ghostSock = '', told = []; try { ghostSock = ghosts.ghostsProject()?.sock || ''; if (ghostSock) told = ghosts.toldLately(PP.TOLD_S * 1000); } catch {}
    const asks = await pairAsks(shown, rows);
    return { push: PP.outgoing({ now: now(), rows, shown, ghostSock, held, told, asks: (asks || []).map(a => ({ ...a, lead: PA.leadWake(dirs, a) })) }), unread: asks ? [] : ['asks'] };
  } catch (e) { return { push: null, unread: blind(e) ? ['push', 'ghosts'] : [] }; }
}
// THE DIALOGS HAVE A TIME OF THEIR OWN. Each is a process that reads a pane, and the machine that asks waits
// 5 s for the whole answer: a few slow panes would lose it the sign-ins and the disks too. Past the time they
// are not read (null), and the look goes on: the next answer finds what it read. One look at a time, or a slow
// machine would start the same captures again every three seconds.
const ASKS_WAIT = 1500, LATE = Symbol('late');
let pairLook = null;
async function pairAsks(shown, rows) {
  let timer;
  const up = new Promise(r => { timer = setTimeout(r, ASKS_WAIT, LATE); });
  try {
    if (pairLook && await Promise.race([pairLook, up]) === LATE) return null;
    pairLook = fleetAsks(shown, rows, pairAskCache, { keep: true, reread: r => PP.goodFor(r.ts, now()) })
      .catch((e) => { log('push: the dialogs here could not be read:', e.message); return null; }).finally(() => { pairLook = null; });
    const got = await Promise.race([pairLook, up]);
    return got === LATE ? null : got;
  } finally { clearTimeout(timer); }
}

// ── WHAT A GHOST ASKS OF HIM, ON A NATIVE APP (lib/ghost-alerts.mjs) ───────────────────────────
// Each request is an alert of its own there, with its own buttons, from the ghosts of this machine and of
// the machines paired with it: the app holds one computer at a time, and the ghost may run on the other.
// A browser is sent what it always was, a held act of a ghost here, among everything else in its burst.
let peerRequests = { rows: [], silent: new Set(), hosts: [] };
let askHeld = [], askLater = 0, requestLive = new Set(), requestSilent = new Set();
const requestLook = GA.createLook();
const requestOpen = (r) => requestLive.has(GA.keyOf(r)) || requestSilent.has(r.host || '');
const requestRecords = (s) => { const to = pushDeviceId(s.endpoint); return readOpens().filter(x => x.request && x.to === to); };
// "on", not the address's @: a payload has no name with one in it (NAME_OK), and would leave this out.
const requestEvent = (r) => ({ kind: 'needs-you', ask: r, ...(r.host ? { host: r.host } : {}), ...(r.only ? { only: r.only } : {}), ...(r.missed ? { missed: true } : {}), sock: r.sock || '', session: r.ghost, project: r.host ? `${ghosts.projectName()} on ${r.host}` : ghosts.projectName() });
function requestsNow() {
  const silent = new Set(peerRequests.silent), rows = [...peerRequests.rows];
  try {
    const t = ghosts.ghostsProject();
    if (t) rows.unshift(...GA.cleanRows(ghosts.openRequests(), '').map(r => ({ ...r, sock: t.sock })));
  } catch { silent.add(''); }
  requestLive = new Set(rows.map(GA.keyOf)); requestSilent = silent;
  return { rows, silent, hosts: ['', ...peerRequests.hosts] };
}
const requestPlan = (s, news) => GA.plan(news, requestRecords(s), { now: now(), open: requestOpen, readAt: lastRead.get(s.client) || 0 });
const editRequests = (recs, change) => writeOpens(all => all.map(x => (recs.some(k => k.id === x.id) ? { ...x, ...change } : x)));
// The desk holds these as it holds everything (holdStep, with a list of its own), and so does an app that
// asked for something a moment ago. What they do not have is the burst's window: they neither wait for it
// nor use it up.
async function tellRequests(apps, every, news, { c, kb, detail }) {
  const step = holdStep(askHeld, { events: news.map(requestEvent), here: kb.here, now: now(), hold: Number(c.push.at_mac_hold) || 600,
                                   readAt: Math.max(0, ...apps.map(s => lastRead.get(s.client) || 0)), status: () => undefined, place: kb.place });
  for (const l of step.log) log(l.replace('push: ', "push: ghosts' requests: ") + (/ (held|released) \d+ —/.test(l) ? kb.why : ''));
  askHeld = step.held;
  for (const s of apps) {
    const quiet = now() - (lastRead.get(s.client) || 0) < (c.push.quiet_after_poll ?? 30);
    const due = step.send.filter(e => (!quiet || e.missed) && (e.only ? e.only === s.endpoint : !leftThere(s, e, d => !!d.app)));
    const plan = requestPlan(s, due.map(e => e.ask));
    // Not now, for what is still to be said either; looked at again in a minute, not at every scan of a
    // day at the desk.
    if (kb.here || (quiet && !due.length)) { if (plan.any) askLater = now() + 60; continue; }
    const record = (r, more) => ({ id: rand(16), client: s.client, to: pushDeviceId(s.endpoint), at: now(), open: r.what, ghost: r.ghost, request: r.request, ...(r.host ? { host: r.host } : {}), ...more });
    const own = plan.solo.map(r => record(r)), joined = plan.join.map(r => record(r, { group: true }));
    if (own.length + joined.length) writeOpens(all => [...all, ...own, ...joined]);
    for (const rec of [...plan.again, ...own]) {
      const ev = requestEvent({ ...rec, what: rec.open }), one = pushPayload([ev], detail);
      const said = await pushTo(s, { ...one, kind: rec.open }, [ev], '', { id: rec.id, category: rec.open === 'hold' ? 'n1' : 'n2' });
      if (said !== 'no') { if (rec.failed) editRequests([rec], { failed: false }); continue; }
      // APPLE CERTAINLY DID NOT TAKE IT. The browser on that phone is told of a held act here, as it would
      // be without the app; anything else is tried again while it waits.
      let told = false;
      if (rec.open === 'hold' && !rec.host && !rec.failed) for (const w of every.filter(x => !isApns(x) && x.from && x.from === s.from)) {
        // Not behind the app in this scan: it speaks for the phone already, and has the event in its burst.
        if (!(s.also || []).some(x => x.endpoint === w.endpoint)) told = true;
        else if (await pushTo(w, one, [ev]) !== 'no') { told = true; pushLastSent.set(w.endpoint, now()); }
      }
      editRequests([rec], { failed: !told, tried: now() });
    }
    if (!plan.tell) continue;
    const rows = [...plan.group.filter(k => k.id), ...joined];
    const said = await pushTo(s, pushPayload(rows.map(k => requestEvent({ ...k, what: k.open })), detail), [], plan.sound ? '' : ' (no sound)', { sound: plan.sound });
    if (plan.sound) editRequests(rows, said === 'no' ? { tried: now() } : { heard: now() });
  }
}

// ── WHAT THE WATCH KNEW, OVER A RESTART (lib/push-state.mjs) ─────────────────────────────────────
// Every list above that says what is not news any more, what the desk holds, and when each machine was last
// read. Written at the end of a tick, so after its push was sent or held: a stop in between rings once more,
// and never leaves him without.
const looks = PS.createLooks(), toldSeen = new Map();
const KEPT = {
  maps: { looked: looks.at, sessions: pushState, paired: peerState, began: waitBegan, undelivered: undeliveredSizes, accounts: accountSizes, told: toldSeen },
  sets: { logins: loginSeen, secrets: secretSeen, orgs: orgSeen, holds: ghostHoldSeen, crashes: ghostCrashSeen, signins: ghostSigninSeen, openings: ghostOpeningSeen,
          requests: requestLook.seen, asked: requestLook.known, pairedHolds: peerHoldLook.seen, held: peerHoldLook.known },
  lists: { leads: waitingSeen, pairedLeads: peerWaiting },
  asks: (h) => { if (!h) return { seen: askSeen, wait: askWait }; if (!peerAsks.has(h)) peerAsks.set(h, { seen: new Map(), wait: new Map() }); return peerAsks.get(h); },
};
let keptText = null, keptAt = 0;                        // null: the file is to be read first
const keptSaid = new Set(), keptFault = (what, e) => { if (!keptSaid.has(what)) log(`push: ${what}: ${e.message}`); keptSaid.add(what); };
const keptEvents = () => ({ held: [...pushHeld, ...pushLater], asks: askHeld, left: peerLeft });
function resumePush(every) {
  if (keptText !== null) return;
  keptText = '';
  try {
    const got = PS.unpack(fs.readFileSync(PUSH_KEPT, 'utf8'), { ...KEPT, events: keptEvents() },
      { t: now(), device: id => every.find(s => pushDeviceId(s.endpoint) === id)?.endpoint });
    const still = (list) => list.filter(h => !got.long || !PS.passes(h.ev));
    pushHeld = still(got.events.held); askHeld = still(got.events.asks); peerLeft = still(got.events.left);
    looks.resume(now());
  } catch (e) { if (e.code !== 'ENOENT') keptFault(`${path.basename(PUSH_KEPT)} cannot be used, so this is a first look`, e); }
}
function keepPush() {
  const { maps: { looked, ...maps }, ...rest } = PS.pack({ ...KEPT, hosts: ['', ...peerAsks.keys()], events: keptEvents() }, pushDeviceId);
  const text = JSON.stringify({ ...rest, maps });
  if (text === keptText && now() - keptAt < PS.REWRITE) return;
  try { PS.save(PUSH_KEPT, JSON.stringify({ ...rest, maps: { ...maps, looked } }) + '\n'); keptText = text; keptAt = now(); }
  catch (e) { keptFault('could not write down what it knows, so a restart will not know it', e); }
}
function forgetPush() {
  if (keptText !== 'none') try { fs.rmSync(PUSH_KEPT, { force: true }); } catch {}
  keptText = 'none'; looks.clear(); waitBegan.clear();
}

async function pushTick() {
  let c;
  try { c = loadConfig(); } catch { return; }
  const every = allSubs(), subs = reachable(every);
  if (subs.length) resumePush(every);
  await lookAndTell(c, every, subs);
  // With the owner's Apple key broken nobody can be told, and the file still says what he knows. With no device
  // left it is taken away, or the next one would ring for all that waited meanwhile.
  if (subs.length) keepPush(); else if (every.length) keptText = null; else forgetPush();
}
async function lookAndTell(c, every, subs) {
  // Nothing subscribed: do no work at all, and forget the baseline so the first
  // subscription starts from what is on disk instead of replaying the day.
  if (!subs.length) { pushState.clear(); undeliveredSizes.clear(); accountSizes.clear(); waitingSeen.clear(); secretSeen.clear(); ghostHoldSeen.clear(); ghostCrashSeen.clear(); ghostSigninSeen.clear(); ghostOpeningSeen.clear(); orgSeen.clear(); askSeen.clear(); askSeen.primed = false; askWait.clear(); pushLastSent.clear(); pushHeld = []; pushLater = []; watchFired.length = 0; requestLook.clear(); askHeld = []; toldSeen.clear(); peerForget(); return; }
  for (const ep of [...pushLastSent.keys()]) if (!every.some(s => s.endpoint === ep)) pushLastSent.delete(ep);
  // No separate seeding pass: pushEvents() treats every key's first sight as a baseline,
  // so the first scan after a subscription is silent by the same rule that keeps a
  // reappearing file quiet. One rule is one thing to get right.
  const before = new Map(), look = (h, t) => { before.set(h, looks.last(h, t)); looks.read(h, t); };
  const last = h => before.get(h) || null, missed = h => !!last(h)?.gap;
  look('', now());
  const rows = scanFleet(), names = sockProjects();
  const socks = new Set([...names.keys(), ...rows.map(r => r.sock)]);
  const unheard = new Set(), asks = secretMetadata({ client: { id: subs[0].client } }, unheard).then(r => r.pending, () => []);
  // A held act goes to a browser in its burst; an app has it from tellRequests below.
  const held = ghostHoldEvents(), holds = subs.some(s => !isApns(s)) ? held : [];
  let fresh = [...pushEvents(rows, { last }), ...undeliveredEvents(fleetDirs(), socks, undeliveredSizes, names),
                 ...accountEvents(fleetDirs(), accountSizes), ...waitingEvents(heldScan(shownToPhone()), waitingSeen, undefined, last), ...await loginPushEvents(), ...watchFired.splice(0),
                 ...holds, ...ghostCrashEvents(), ...ghostSigninEvents(), ...ghostOpeningEvents()];
  for (const p of peerPush.said) if (!peerPush.unread.has(p.key)) look(p.key, peerPush.asked);
  for (const h of peerPush.unread) looks.silent(h);
  looks.only(new Set([...peerPush.unread, ...peerPush.said.map(p => p.key)]));
  // Every app, one that Apple is being left alone for too: what it could not be told of waits for it.
  const apps = apnsNow(c).ok ? every.filter(isApns).map(s => subs.find(x => x.endpoint === s.endpoint) || s) : [];
  const requests = requestsNow(), asked = apps.length ? requests : null;
  if (!asked) { requestLook.clear(); askHeld = []; }
  const news = asked ? requestLook.next(asked.rows, { now: now(), ...asked }).map(r => (missed(r.host) ? { ...r, missed: true } : r)) : [];
  const mine = (l) => every.find(x => x.endpoint === l.endpoint);
  const after = PP.recheck(peerLeft, { now: now(), covered: l => (peerPush.silent.has(l.ev.host) ? null : ringsThere(mine(l), l.ev, d => !l.ev.ask || !!d.app)),
    // Unsubscribed, seen in the app since, answered, or still held here and decided when it is let go.
    done: l => !mine(l) || (lastRead.get(mine(l).client) || 0) > l.at || pushResolved(l.ev, statusOf(`${l.ev.sock}/${l.ev.session}`)) || pushHeld.some(h => h.ev === l.ev) });
  peerLeft = after.left;
  if (after.send.length) log(`push: ${after.send.length} left to a paired machine and not sent there; sent from here`);
  for (const { ev, endpoint } of after.send) if (ev.ask) news.push({ ...ev.ask, only: endpoint }); else fresh.push({ ...ev, only: endpoint });
  const askDue = !!asked && (news.length > 0 || askHeld.length > 0 || (now() >= askLater && apps.some(s => requestPlan(s, []).any)));
  // Which socket the ghosts live on, once per tick and only if a device is filtering at all.
  const filtering = subs.some(s => !workersOn(s));
  let ghostSock = '';
  if (filtering) try { ghostSock = ghosts.ghostsProject()?.sock || ''; } catch {}
  const local = fleetWorker({ ghostSock }), farGhosts = new Set(peerPush.said.flatMap(p => p.rows.filter(r => r.ghost).map(r => r.sock)));
  const worker = (sock, slot) => local(sock, slot) && !farGhosts.has(sock);
  fresh.push(...pairedEvents({ filtering, worker, requests, last, grace: Number(c.push.lead_grace) || PA.LEAD_GRACE }));
  // ONE PUSH PER DIALOG (PA.askEvents): a session showing a permission dialog it was not showing at
  // the last scan. A device with workers off gets a worker's only when its lead was not told of it
  // (PA.untoldEvents), which can be a few scans later.
  try {
    const shown = await fleetAsks(shownToPhone(), rows), news = PA.askEvents(shown, askSeen);
    fresh.push(...news);
    if (filtering) fresh.push(...PA.untoldEvents(news, shown, askWait, { worker, wake: a => PA.leadWake(fleetDirs(), a), now: now(), grace: Number(c.push.lead_grace) || PA.LEAD_GRACE }));
    else askWait.clear();
  } catch (e) { log('push: asks failed:', e.message); }
  fresh.push(...learnEvents(last, peerPush.said));
  const pending = await asks;
  fresh.unshift(...secretPushEvents(pending, unheard));
  // WHAT WAS FOUND AFTER A GAP goes out as one push, as all that one scan finds does. After a long one, only what
  // still waits for him. It is `missed`: neither a poll, nor the burst's window, nor a send that failed drops it.
  fresh = fresh.filter(e => !last(PS.hostOf(e))?.long || !PS.passes(e));
  for (const e of fresh) if (missed(PS.hostOf(e))) e.missed = true;
  // Keep transition sampling before the peer await, and put authorizations in the bounded
  // named payload first so an answer in the same burst cannot hide their server names.
  fresh.sort((a, b) => Number(!!b.login) - Number(!!a.login));
  // Beside the events, never instead of them: the absence's one push is its own decision.
  try { await sincePush(subs, c); } catch (e) { log('push: since failed:', e.message); }
  pushHeld.push(...pushLater.filter(l => now() >= l.after)); pushLater = pushLater.filter(l => now() < l.after);
  if (!fresh.length && !pushHeld.length && !askDue) return;
  // AT THE KEYBOARD: what would have been sent is held instead, and what was held goes when
  // he leaves (see holdStep). Read only when there is something to decide, and once per tick.
  // The keys keep their at_mac_ names: they are in owners' serve.json files, and on a host
  // with no Mac in it they mean the same thing about whichever keyboard is there.
  const limit = Number(c.push.at_mac_idle) || 0;
  const kb = keyboardStep(limit > 0 ? await presenceReadings() : [], limit);
  const readAt = Math.max(0, ...subs.map(s => lastRead.get(s.client) || 0));
  const step = holdStep(pushHeld, { events: fresh, here: kb.here, now: now(), hold: Number(c.push.at_mac_hold) || 600, readAt,
                                    status: statusOf, place: kb.place });
  for (const l of step.log) log(/^push: (held|released)/.test(l) ? l + kb.why : l);
  pushHeld = step.held;
  const events = step.send;
  const detail = c.push.detail === 'anonymous' ? 'anonymous' : 'named';
  if (askDue) await tellRequests(apps, every, news, { c, kb, detail });
  if (!events.length) return;
  // ONE NOTIFICATION PER BURST, leading edge — the same shape and the same default
  // window as the master nudge in hooks/fleet-event.sh, for the same reason: five
  // workers finishing is one thing to look at, not five. A scan that sees all five at
  // once sends one push that says so; stragglers inside the window are dropped, and the
  // stamp is NOT moved when nothing was sent, so the next event is not also swallowed.
  // A RELEASE inside the window waits it out rather than being swallowed: it was held for
  // him, not merely late, and the next tick sends it.
  //   THE WINDOW IS EACH DEVICE'S OWN, and so is the list (deviceSends): a device that turned
  // workers off is sent only what is not about a worker, and a device whose list is empty is
  // sent nothing and has spent no window. The release and the secrets wait only when every
  // device with something to receive is inside its window; while another device can take them
  // now they go to that one, so a hold never ends up sent twice to the device that got it.
  const plan = deviceSends(subs, events, { now: now(), debounce: c.push.debounce ?? 30, last: pushLastSent, worker,
                                          takes: (s, e) => (!isApns(s) || !(e.ghostHold || (asked && GA.endedOnRequest(e, asked.rows, now()))))
                                                          && hears(workersOn(s), e, worker) && (e.only ? e.only === s.endpoint : !leftThere(s, e, d => hears(d.workers, e, worker))) });
  const late = plan.late.map(ev => ({ ev, at: now() }));
  if (plan.waiting) {
    pushHeld = step.released ? step.kept : [];
    pushHeld.push(...events.filter(e => staysEvent(e) && !pushHeld.some(h => h.ev === e)).map(ev => ({ ev, at: now() })));
    pushHeld.push(...late.filter(l => !pushHeld.some(h => h.ev === l.ev)));
    return;
  }
  pushHeld.push(...late);
  let sent = 0;
  for (const { s, events: mine } of plan.due) {
    // SUPPRESSION HAPPENS HERE, BEFORE SENDING, and it can happen nowhere else: iOS may
    // revoke a subscription whose worker takes a push and shows no notification, so
    // "decide not to bother him" inside the worker costs the subscription. If he polled
    // a moment ago he is holding the phone with the app open, and the answer is already
    // on his screen.
    const seen = Math.max(...[s, ...(s.also || [])].map(x => lastRead.get(x.client) || 0));
    const due = now() - seen < (c.push.quiet_after_poll ?? 30) ? mine.filter(e => e.missed) : mine;
    if (!due.length) continue;
    const told = await tell(s, pushPayload(due, detail), due);
    for (const ep of told) pushLastSent.set(ep, now());
    // The browser spoke for the app: that is the device told, so the app's window starts too.
    if (told.length) { pushLastSent.set(s.endpoint, Math.max(now(), pushLastSent.get(s.endpoint) || 0)); sent++; }
  }
  if (sent) return;
  pushHeld.push(...events.filter(urgentEvent).map(ev => ({ ev, at: now() })));
  pushLater.push(...events.filter(e => e.missed && !urgentEvent(e)).map(ev => ({ ev, at: step.kept.find(h => h.ev === ev)?.at ?? now(), after: now() + TRY_AGAIN })));
}

// ── automations (lib/automations.mjs) ──────────────────────────────────────────
// The module decides WHEN; this is everything it may do. A step is a verb through runVerb and
// the same one-at-a-time chain as a tap, its client named for the automation so the audit row
// and the inbox say who acted. A passkey verb carries the approval its save recorded instead of
// a tap's assertion — the module refuses to run one that has none.
const automations = createAutomations({
  perform: (tool, args, { id, name, approved }) => serialize(async () => {
    const r = await runVerb({ tool, rawArgs: args, client: { id: `automation:${name}`, automation: id }, ip: 'local', session: null,
                              assertion: approved ? { purpose: `automation:${id}@${approved.at}` } : null });
    return { ok: !!r.json.ok, text: r.json.text };
  }),
  // What the grid says, every project the phone can see: the same --json it renders from, so
  // Jarvis switched off is gone from here too, not only from the Projects screen.
  // `share` is what may leave for the draft model: only a project plainly on `include`, so a
  // setting that cannot be read keeps it here (lib/automations.mjs, the draft).
  fleet: () => Promise.all(shownToPhone().map(async (t) => {
    const g = await gridJson(t);
    let share = false;
    try { share = K.privacyFor(path.join(t.cfg, 'fleet'), t.sock).mode === 'include'; } catch {}
    return { name: t.name, share, sessions: g.error ? [] : (g.json.cards || []).map(x => ({ name: x.name, status: x.status, lead: !!x.lead })) };
  })),
  audit: (row) => auditAppend({ ts: now(), ip: 'local', ...row }),
  clientLive: (id) => { if (id === localClient.id) return localTrustOn(); const cl = clientById(id); return !!cl && !cl.revoked; },
  log,
});

// ── PR WATCHES (lib/pr-watch.mjs, bin/fleet-notify) ─────────────────────────────────────────
// One `gh` call a minute for every watch there is, none when there is none. A watch that fired
// has written its inbox line and left the file before its push is queued here, and the push goes
// out with the next scan: so a phone that subscribes later is not told yesterday's merge, and a
// daemon that stops between the two has lost a push and not a watch's inbox line.
const watchFired = [];
export async function watchTick(opts = {}) {
  const fired = await PW.tick({ log, ...opts });
  for (const { watch: w, outcome } of fired) {
    log(`watch: ${w.repo}#${w.pr} ${outcome} (watched for ${w.when})`);
    watchFired.push({ kind: 'watch', project: w.project || '', session: '', pr: w.pr, when: w.when, outcome });
  }
  return fired;
}
function armWatchPoller() {
  const every = Math.max(5, Number(process.env.CLAUDE_FLEET_WATCH_EVERY) || 60) * 1000;
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    watchTick().catch(e => log('watch: tick failed:', e.message)).finally(() => { running = false; });
  }, every).unref();
}

function armPushWatch() {
  const c = loadConfig();
  const every = Math.max(1, Number(c.push.scan) || 3) * 1000;
  let running = false;
  setInterval(() => {
    if (running) return;                      // a slow push service must not stack ticks
    running = true;
    pushTick().catch(e => log('push: tick failed:', e.message)).finally(() => { running = false; });
  }, every).unref();
}

// ── GHOSTS COME BACK (lib/ghosts.mjs keep) ───────────────────────────────────────────────────
// Every five seconds the ghosts fleet is looked at, and one ghost that should be running and is
// not is started again on its own conversation. Through `serialize`, the queue every change to a
// ghost takes, so a restart and an owner's tap never write the same .ghost.json at once. The wait
// for a start's prompt, up to half a minute, is NOT in that queue: keep() decides and records in
// it and waits outside it, so one ghost that will not come up holds neither the owner's taps nor
// another ghost's restart (lib/ghosts.mjs keep says how a ghost is not started twice). Each restart, each
// wait for memory and each give-up is a row of the audit, by the keeper. This daemon is what runs
// inside a team member's space as well, so the ghosts in a space that restarted come back too.
//   CLAUDE_FLEET_GHOSTS_KEEP=off switches it off (the suite's scratch daemon, whose ghosts are
// stubs that never ran).
// One tick, apart so the suite can drive it with a start of its own and the real queue.
export function ghostKeepTick(opts = {}) {
  return ghosts.keep({
    serialize,
    audit: (row) => auditAppend({ ts: now(), client: 'keeper', ip: 'local', verb: row.verb, project: ghosts.projectName(), subject: row.subject,
      by: 'ghostfleet', result: row.ok ? 'ran' : 'refused', output: String(row.output || '').slice(0, 500) }),
    ...opts,
  });
}
// The queue itself, for the same suite row: a write that waits behind a start is the failure.
export const ghostQueue = (fn) => serialize(fn);
function armGhostKeeper() {
  if (!ghosts.keeping()) { log('  ghosts: not kept (CLAUDE_FLEET_GHOSTS_KEEP=off): a ghost that dies stays stopped'); return; }
  setInterval(() => {
    ghostKeepTick().then((did) => { if (did && did.length) gridDrop(); })
      .catch(e => log('ghosts: keep failed:', e.message));
  }, 5000).unref();
}

// ── GHOSTS LEARN FROM THEIR OWNER'S CORRECTIONS (lib/ghost-learn.mjs) ────────────────────────
// Looked at once a minute, which is a stat per ghost: a reading is due once a day, when its owner has
// written since the last one, and takes one small model call. What it learned is told in the morning, the way
// a ghost's answer is: the same push, by the same rules, and one line on Telegram where that is set up, which
// says there is something to look at and never what. That line goes by the shared planner, as a session's own
// fleet_telegram_send does: this file runs no command of its own for it, and no request can start it.
//   RUNG ONCE, NEAR WHEN IT WAS TOLD, OR NOT AT ALL, for a ghost here and one of a paired machine by one rule
// (PP.toldEvents). What was told here is read off the ghosts' own files, as it is for that machine (pushFacts): a
// list in memory lost what was told in the last seconds before a stop.
const toldHere = () => { try { const t = ghosts.ghostsProject(); return t ? ghosts.toldLately(PP.TOLD_S * 1000).map(x => ({ project: t.name, sock: t.sock, session: x.slug, id: PP.toldId(x) })) : []; } catch { return []; } };
export const learnEvents = (last, said = []) => PP.toldEvents([{ key: '', told: toldHere() }, ...said], toldSeen, { now: now(), last });
export function ghostLearnTick(opts = {}) {
  return ghosts.learnTick({
    serialize,
    audit: (row) => auditAppend({ ts: now(), client: 'learner', ip: 'local', verb: row.verb, project: ghosts.projectName(), subject: row.subject,
      by: 'ghostfleet', result: row.ok ? 'ran' : 'refused', output: String(row.output || '').slice(0, 500) }),
    told: (x) => {
      if (!fs.existsSync(path.join(voice.telegramDir(), 'config.json'))) return;
      callToolAsync('fleet_telegram_send', { text: x.line }, { timeout: 60000, status: true })
        .then(r => { if (r.code !== 0) log(`ghosts: the line on Telegram was not sent: ${r.isError ? 'refused' : `exit ${r.code}`}`); }, e => log('ghosts: the line on Telegram was not sent:', e.message));
    },
    ...opts,
  });
}
function armGhostLearner() {
  if (!ghosts.learning()) return;
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    ghostLearnTick().then((did) => { if (did.length) gridDrop(); }).catch(e => log('ghosts: learn failed:', e.message)).finally(() => { running = false; });
  }, 60000).unref();
}

// /api/pair/accept is the fourth: the host that printed a pairing code has no token for the
// host typing it in, and the code is what authorises it — the same shape as register.
const OPEN = new Set(['/api/auth/challenge', '/api/auth/register', '/api/auth/assert', '/api/pair/accept']);

function serveStatic(req, res, pathname) {
  // The app shell is unauthenticated on purpose: the passkey prompt lives inside it, so
  // it has to load before there is anything to authenticate with. Everything the shell
  // can actually DO is behind /api, which is where §5's enforcement belongs.
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch { res.writeHead(400).end('bad path\n'); return; }
  // Decoded FIRST, on purpose. `new URL` collapses ../ in the path it parses, so the
  // check below would never fire on the obvious spelling and would be dead code you
  // could not tell from a working guard — but %2e%2e%2f survives that parse, and a proxy
  // in front of us can forward it untouched. Decode, resolve, then insist on the prefix.
  if (rel.includes('\0')) { res.writeHead(400).end('bad path\n'); return; }
  const full = path.resolve(WEB, rel);
  if (full !== WEB && !full.startsWith(WEB + path.sep)) { res.writeHead(403).end('no'); return; }
  let st;
  try { st = fs.statSync(full); } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(webPresent
      ? 'not found\n'
      : `fleet-serve ${VERSION} is up, but there is no client in ${WEB}. The API is at /api.\n` +
        `If this is the staged runtime, cf-sync has to copy web/ into it — check that its dir list includes it.\n`);
    return;
  }
  if (st.isDirectory()) { res.writeHead(404).end('not found\n'); return; }
  // An ES module served as text/plain is REFUSED by the browser, with a console error and
  // a blank page — and a blank page looks like the server is fine. MIME above has the
  // .js and .webmanifest types the client needs; anything not in it falls back to
  // octet-stream rather than to a guess.
  // A VIDEO IS READ IN RANGES. The Reviews screen's fixture recording comes through here
  // when fixtures are forced, and a file served whole with no Accept-Ranges cannot be
  // seeked: a tap on chapter 3 set currentTime to 6s and the player went on from 0:00. iOS
  // goes further and will not play it at all. The media route's own Range handling serves it.
  if (req.headers.range) return shots.serveFile(req, res, full, MIME[path.extname(full)] || 'application/octet-stream');
  const ext = path.extname(full);
  if (GZIP_TYPES.has(ext) && st.size >= GZIP_MIN && takesGzip(req)) {
    const body = gzipped(full, st);
    if (body) {
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': body.length,
        'content-encoding': 'gzip', vary: 'Accept-Encoding', 'cache-control': 'no-cache' });
      res.end(body);
      return;
    }
  }
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': st.size, 'cache-control': 'no-cache', 'accept-ranges': 'bytes' });
  fs.createReadStream(full).pipe(res);
}

// A shell file, compressed once and kept until the file changes (its size and mtime are the
// key, so a cf-sync is seen on the next request). The shell is a dozen files; nothing is evicted.
const gz = new Map();
function gzipped(full, st) {
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = gz.get(full);
  if (hit && hit.key === key) return hit.body;
  try {
    const body = zlib.gzipSync(fs.readFileSync(full), { level: 9 });
    gz.set(full, { key, body });
    return body;
  } catch { return null; }
}

// The assertion check, shared by "let me in" (/api/auth/assert) and "authorise this
// action" (the X-Fleet-Assertion header on a destructive verb). One implementation, so
// the second factor cannot end up weaker than the first — which is the shape this kind of
// bug takes.
function verifyAssertion(body, c, ls) {
  for (const k of ['id', 'client_data', 'authenticator_data', 'signature'])
    if (typeof body[k] !== 'string' || !body[k]) return { error: `assertion is missing '${k}'` };
  const cl = clientByCredential(body.id);
  if (!cl) return { error: 'that credential is not enrolled here (or its client is revoked)' };
  // Inside a tunnel, only the passkey of the device whose key opened it.
  if (ls?.relay && cl.id !== ls.client) return { error: 'that passkey belongs to another device' };
  const cred = (cl.creds || []).find(x => x.id === body.id);
  if (!ALG_OK.has(cred.alg)) return { error: `credential algorithm ${cred.alg} is not supported` };
  const { rp_id } = scopeOf(c, ls);
  if (rpOfRow(c, cred) !== rp_id) return { error: `that passkey was enrolled for '${rpOfRow(c, cred)}', not for this listener's '${rp_id}'` };
  const clientData = Buffer.from(body.client_data, 'base64url');
  const cd = checkClientData(clientData, c, 'webauthn.get', ls);
  if (cd.error) return { error: cd.error };
  let ad;
  try { ad = parseAuthData(Buffer.from(body.authenticator_data, 'base64url')); } catch (e) { return { error: e.message }; }
  if (!sameSecret(ad.rpIdHash.toString('hex'), sha256(rp_id))) return { error: `authenticator signed for a different rpId than '${rp_id}'` };
  if (!ad.up) return { error: 'user-presence flag is not set — the authenticator was not touched' };
  // Over the relay the passkey is the second factor beside the device key, and a touch alone
  // proves only that somebody holds the phone (relay.md §7).
  if (ls?.relay && !ad.uv) return { error: 'over the relay a passkey has to verify who is holding it (user verification)' };
  const data = Buffer.concat([Buffer.from(body.authenticator_data, 'base64url'),
                              crypto.createHash('sha256').update(clientData).digest()]);
  let ok = false;
  try { ok = verifySig(cred.jwk, cred.alg, data, Buffer.from(body.signature, 'base64url')); } catch (e) { return { error: `signature check failed: ${e.message}` }; }
  if (!ok) return { error: 'signature does not verify' };
  // A counter that goes backwards means two authenticators are answering for one
  // credential, i.e. a clone. Authenticators that do not implement counters leave it at
  // zero, and WebAuthn says to skip the check then rather than lock the user out.
  if (ad.signCount > 0 || cred.counter > 0) {
    if (ad.signCount <= cred.counter) return { error: `signature counter did not advance (${ad.signCount} <= ${cred.counter}) — possible cloned credential` };
    cred.counter = ad.signCount;
    try { saveConfig(c); } catch (e) { log('warn: could not persist signature counter:', e.message); }
  }
  return { client: cl, purpose: typeof body.purpose === 'string' ? body.purpose.slice(0, 40) : '', uv: ad.uv };
}

// A new passkey, checked the same way wherever it arrives: the register route, and a relay
// tunnel's `register` record (RELAY, below). Returns the credential row to store, or an error.
function verifyRegistration(body, c, ls) {
  for (const k of ['id', 'attestation', 'client_data'])
    if (typeof body[k] !== 'string' || !body[k]) return { error: `registration is missing '${k}'` };
  const { rp_id } = scopeOf(c, ls);
  const clientData = Buffer.from(body.client_data, 'base64url');
  const cd = checkClientData(clientData, c, 'webauthn.create', ls);
  if (cd.error) return { error: cd.error };
  let ad, key;
  try {
    const { value } = cborDecode(Buffer.from(body.attestation, 'base64url'));
    const authData = value.get('authData');
    if (!Buffer.isBuffer(authData)) return { error: 'attestationObject has no authData' };
    ad = parseAuthData(authData);
    if (!ad.at || !ad.cose) return { error: 'no attested credential data' };
    key = coseToJwk(ad.cose);
  } catch (e) { return { error: `attestation could not be parsed: ${e.message}` }; }
  if (!sameSecret(ad.rpIdHash.toString('hex'), sha256(rp_id))) return { error: `credential was created for a different rpId than '${rp_id}'` };
  if (!ad.up) return { error: 'user-presence flag is not set' };
  if (ls?.relay && !ad.uv) return { error: 'over the relay a passkey has to verify who is holding it (user verification)' };
  if (!ALG_OK.has(key.alg)) return { error: `algorithm ${key.alg} is not supported (ES256 or RS256)` };
  if (b64u(ad.credId) !== body.id) return { error: "the credential id does not match the authenticator's own" };
  return { cred: { id: b64u(ad.credId), jwk: key.jwk, alg: key.alg, counter: ad.signCount, created: now(), rp_id } };
}

// Resolving a project is the one place SCOPE and ROOT come from, so it is also the place
// to refuse when they cannot be resolved. A registered project whose root has been moved
// or deleted still appears in the list; shelling out with it would hand fleet-grid.mjs a
// CLAUDE_FLEET_ROOT that resolves to nothing, and its free-worktree list is computed by
// pairing that root against the sessions on the socket — a mismatched pair cannot see the
// sessions, so OCCUPIED worktrees come back as free. On the phone that is a "reuse this
// free worktree" card naming a checkout with a live agent in it, and fleet_spawn --reuse
// behind it. Nothing about that response is malformed, which is exactly why it has to be
// refused here instead of returned.
//   A PROJECT HIDDEN FROM THE PAIRING IS UNKNOWN HERE, to a request a paired machine signed
// (`scope`, from peerScope): it is never found, so every route that resolves a project
// answers it exactly as it answers a name this machine never had — the same status, the same
// words — and nothing in the refusal says there is a project, let alone a session, behind it.
// Filtered inside the find, not after it: two profiles can each have a project of one name,
// and a paired machine asking for it must get the shared one, never a refusal over the other.
function resolveProject(name, scope = null) {
  if (!name) return { error: "'project' is required" };
  const t = projects().find(x => (x.name === name || x.sock === name) && (!scope || scope.sees(x)));
  if (!t) return { error: `unknown project '${name}'` };
  if (!t.path) return { error: `project '${t.name}' has no root in the projects file` };
  try { if (!fs.statSync(t.path).isDirectory()) throw new Error('not a directory'); }
  catch { return { error: `project '${t.name}' has root ${t.path}, which is not a directory on this machine — refusing to run against it rather than inherit a root that resolves to nothing` }; }
  return { t };
}
const proj = (name) => resolveProject(name).t || null;
// WHAT A PAIRED MACHINE MAY HAVE OF THIS ONE, per request (lib/projects.mjs, pairScope). null
// for every request this machine makes of itself — its phone, its web client, an automation —
// so nothing any of them sees changes; only a request a paired machine signed gets a scope.
// Decided once per request and kept on it, so one answer cannot read the setting twice and
// list a project its own rows then refuse.
const scopeOfClient = (client) => (client && client.pair ? pairScope(projects(), client.pair) : null);
const peerScope = (req) => (req && req.client && req.client.pair ? (req.pairScope ||= scopeOfClient(req.client)) : null);
// The projects a request may be told about: the phone's (shownToPhone), narrowed to the
// pairing's for a paired one.
const shownTo = (req) => { const sc = peerScope(req); const all = shownToPhone(); return sc ? all.filter(sc.sees) : all; };

// ── attachments: a photo from the phone, as a file on this machine ─────────
// "can I send a picture?", twice. docs/attachments.md measured the hard part and found it
// already works: fleet-send pastes TEXT, so a photo has to become a file here and the
// prompt has to name its path — and given a path, claude and codex both read the pixels
// (opencode is model-dependent, which the composer warns about).
//
// THE ORIGINAL BYTES COME UP AND THE CONVERSION HAPPENS HERE, which is a deliberate
// departure from what that document recommended. Its plan was to downscale on the phone
// with createImageBitmap, and every measurement behind that was taken in Chrome on macOS.
// iOS hands out HEIC, and whether Safari's createImageBitmap decodes a HEIC Blob is STILL
// unmeasured — scripts/heic-probe.mjs exists to answer it and has not been run. Designing
// around the answer costs a bigger request body; designing on top of it risks the whole
// feature failing on the one device it is for. macOS has had /usr/bin/sips forever and it
// speaks HEIC.
//
// THE COST IS THE BODY, AND IT IS REAL: an unconverted iPhone photo is 2-5 MB and base64
// adds a third. So this ONE path gets a bigger cap and every other route keeps the 1 MB
// that has always protected it — a cap is per purpose here, not global, and the refusal
// says the number rather than dying opaquely.
const ATTACH_BODY_CAP = 9 * 1024 * 1024;   // 6 MB of photo is 8 MB of base64, plus room
// The decoded cap, the per-message count, the quota and the converter live in
// lib/attach.mjs now, shared with the Telegram channel: one store behind both doors.
// Re-exported because the phone's count is held to the server's by name (attach-quota).
export { ATTACH_PER_MESSAGE, enforceQuota };
// A voice note is as long as one sent from Telegram may be: the 20 MB that channel downloads,
// which is ten minutes of 16 kHz 16-bit mono (web/ui/voice.js NOTE_MAX_MS stops there). It was
// 4 MB, two minutes, sized for speak mode's utterances, which end at a pause and still fit; a
// note held past two minutes would have been refused whole, after it was spoken.
const HEAR_BODY_CAP = ATTACH_FILE_MAX_BYTES;
// Both spellings of hearing: /api/voice/hear is the Mac's ears, answered with Jarvis on or
// off; /api/jarvis/hear is the same handler under the old name, kept for an installed phone
// still running a client from before the split, and gone with Jarvis like the rest of it.
const HEAR_PATHS = new Set(['/api/voice/hear', '/api/jarvis/hear']);
let hearChain = Promise.resolve();
// HEARING: one utterance in, its words out. The bytes are the WAV the client encoded (16
// kHz mono PCM) and the transcriber is whisper.cpp ON THIS MACHINE — the audio goes no
// further than this process and a private temp dir that is gone before the reply is. The
// words go back to the phone, which shows them and sends them itself, so what a session is
// told is exactly what the owner saw they said.
async function hear(req, res, body) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
  const r = await heard(body);
  return send(res, r.status, r.json);
}
// THE ONE PLACE THIS MACHINE HEARS, for the phone's route above and a connected app's
// (/api/connect/hear, CONNECTED APPS below): the same checks, the same queue, the same whisper
// call. Returns { status, json } in the phone's shape; the app's route puts it in its own.
async function heard(body) {
  if (!Buffer.isBuffer(body) || !body.length) return { status: 400, json: { ok: false, text: 'no audio in the body — POST the WAV bytes themselves (audio/wav)' } };
  if (!jarvis.isWav(body)) return { status: 415, json: { ok: false, text: 'that is not a WAV file — the body is read for RIFF/WAVE, not trusted from its content-type' } };
  const v = jarvis.voiceStatus();
  if (!v.ready) return { status: 503, json: { ok: false, text: v.why, needs: 'voice' } };
  const t0 = Date.now();
  // One at a time: whisper uses every core it is given, and two at once would each take
  // twice as long while the owner waits on both.
  const run = () => jarvis.transcribeAsync(body, { prompt: vocabulary(), log: (line) => log(`voice: ${line}`) });
  const r = await (hearChain = hearChain.then(run, run));
  const ms = Date.now() - t0;
  if (r.error) return { status: 502, json: { ok: false, text: r.error } };
  // The size and the time, never the words: a log file is a surface too.
  log(`voice: heard ${Math.round(body.length / 1024)} KB in ${ms}ms -> ${r.text.length} chars`);
  return { status: 200, json: { ok: true, text: r.text, ms } };
}
// One line per sentence spoken, saying which voice read it and whether it was made or
// replayed — the record that proves a mixed reply really did switch voices.
const speakLog = (job, m) => log(`speak: ${job.it.id.slice(0, 8)} ${job.it.lang} ${job.it.voice} ${job.it.text.length} chars ${m.ok ? (m.cached ? 'cached' : `synth ${m.ms}ms`) : `FAILED ${m.error}`}`);

// ── PAIRED HOSTS: one web client, several machines (lib/peers.mjs) ───────────
// The phone logs in to ONE host — its passkey cannot work anywhere else — and that host
// answers for its peers by proxying, signed with the credential the two exchanged at
// pairing. Each control below answers its own question:
//
//   THE SIGNATURE       is this request from the host we paired with, made just now, once
//   THE SCOPE           is this something a paired host may ask for at all (PAIR_READS,
//                       PAIR_VERBS): normally no passkey verb (a passkey is bound to the host it
//                       was made on, so the remote could not check one), never the terminal,
//                       never another hop onwards. A photo crosses wherever a send does
//                       (pairAllows below)
//   THE PROJECT         is this project one it may have (peerScope; `fleet-project … pair`).
//                       A hidden one is filtered out of every list and refused by every route
//                       that names one, in the words a project this host never had gets
//   THE ON-BEHALF NAME  which person on the home host asked. Taken ONLY from a signed
//                       request; the host half of the identity comes from this host's own
//                       record of the pairing, never from anything the request says
//   BOTH AUDIT LOGS     the home host records that it forwarded, the remote that it ran, and
//                       each row names the originating host and client
//   THE RATE LIMITS     the home host's buckets saw the phone's request before it was
//                       forwarded; the remote's see the forwarded one, per address AND per
//                       `<host>/<client>`, so a paired host is not a way around either
//
// A machine with no peers is untouched by all of it: no field is added to any payload,
// and an address without an `@` is this host's, exactly as before.
// /api/presence is here ON PURPOSE, and it is the one read that exists FOR a paired host
// rather than for a phone it proxies: the push hold on each machine asks the other whether
// he is at a keyboard, because he types into a VM's fleet from the Mac and its own phone
// should not buzz about a screen he is looking at. It answers two fields, {idle, locked},
// computed from this host's own readings — no project, no session, no name — so what it
// tells a paired host is only "someone touched a key here N seconds ago".
// REVIEWS (lib/shots.mjs, "PAIRED HOSTS"), so one app reviews every machine's runs. Each
// is safe to hand a paired host for its own reason, and none needs a passkey:
//   /api/shots        the run list: branch names, commits, states and step counts — what
//                     /api/grid already tells a paired host about the same branches
//   /api/shots/run    one run's steps, requests and provenance: the URLs fleet-shots drove
//                     and what they answered, recorded for a human to read, in the same
//                     fleet whose conversations /api/session already shares
//   /api/shots/media  one run's recording or stills, by name, matched against the media
//                     pattern and resolved inside THAT run's own dir on this host — the same
//                     checks a ticketed phone request gets, with the signature standing in for
//                     the ticket. It is a read of a file this host made to be watched
//   /api/know/events  the fleet's memory (docs/MEMORY.md): this host's recorded events after
//                     a time, so the other side's fleet-know can answer about this machine's
//                     projects. Never a private or excluded project's (eventsForPeer), and
//                     never a third host's: what this host fetched from ITS peers stays here
// LOGIN EXCEPTION: the home host checks the fresh passkey where it was made; the remote
// checks the pair signature and its OWN pending record. fleet_login_finish checks the
// state and loopback target; fleet_account_login_finish checks the session, pane,
// issuing server and current login prompt. fleet_account_login_start addresses ONE
// nonbusy session, with the same scope as fleet_send.
// A paired host can already fleet_send arbitrary prompts to remote sessions, strictly more
// power than completing an authorization the remote started with state it issued. Residual
// risk: a compromised paired host could sign a session into an account
// it controls. That grants no wider power than fleet_send already grants to that host.
// REOPEN AND A LEAD'S START cross so the phone, which reaches this host THROUGH a paired one,
// can bring a lead up in every state it can be down in (web/src/lead.js: asleep → fleet_wake,
// parked → fleet_resume, lost → fleet_reopen, no lead → fleet_lead_start). Neither takes
// anything from the paired host but a name, and neither carries words:
//   fleet_reopen      restarts a session THIS host recorded — under its own name, on its own
//                     conversation by id, in its recorded folder, as its recorded agent
//                     (fleet-restart --reopen). The class of the wake that already crosses:
//                     what comes back is what was there, and a name with no record is refused
//   fleet_lead_start  a project's NAME, which must already be in this host's projects file —
//                     and in the pair scope, which answers a hidden project as one this host
//                     never had. It runs that project's own agent in its own checkout with no
//                     prompt, and refuses a lead a wake or a reopen would bring back (runVerb)
// fleet_project_add does NOT cross, and that is the line: it takes a PATH, and a paired host
// must never choose a folder this machine runs code in. Neither does fleet_spawn, which makes
// a worktree. The widening, stated: before, a project with no session at all was one where a
// paired host could run nothing; now it can start that project's idle lead and then send it
// work, as it could already send to every other session it reaches. It stays bounded by what
// the owner registered and shares: a project whose pair setting is `hide` is out of reach.
// GHOSTS CROSS AS THEIR CHAT DOES, never as their settings (GHOSTS below, lib/ghosts.mjs
// PAIR_VERBS): the roster is a read, and a ghost's conversation, its messages and its photos are
// the ghosts project's session, pane and attach — the same rows every shared project already
// crosses with. What a ghost may DO is decided on the machine it runs on and nowhere else.
const PAIR_READS = new Set(['/api/logins', '/api/projects', '/api/grid', '/api/session', '/api/pane', '/api/ports', '/api/settings', '/api/waiting', '/api/status', '/api/usage', '/api/presence',
                            '/api/shots', '/api/shots/run', '/api/shots/media', '/api/know/events', '/api/secrets', '/api/connect/registry', '/api/ghosts']);
const PAIR_VERBS = new Set(['fleet_send', 'fleet_ledger', 'fleet_wake', 'fleet_pause', 'fleet_resume', 'fleet_reopen', 'fleet_lead_start',
                            'fleet_login_finish', 'fleet_account_login_start', 'fleet_account_login_finish']);
// THE ONE WRITE OUTSIDE /api/verb. A verdict is what `fleet-shots --check` reads, so this
// lets one machine write a merge-gating file on another — which is the point: the verdict
// has to land where the run and its --check are. It is safe to expose because it is no more
// than the phone on THIS host could already write here: the route takes no passkey for a
// phone either (lib/shots.mjs, the verdict route), it writes one file, verdict.json, only
// inside a run dir this host's own runDir() resolves, with a body cleanVerdict() checks
// against this host's own manifest — and it is serialized and audited here with the paired
// host's label and the client it acted for, exactly as a paired send is.
// Secret answers and deletion use their own memory-only route, never the verb audit path.
// A connected app's four: a token minted for a session the owner picked on the other machine,
// a revoke from its Settings, its sign-in switch from its Settings (an ON only from a pairing this
// host lets act on it, connectRoutes), and the app's own request relayed with its bearer inside
// the signed body (CONNECTED APPS, below). Each checks this host's own registration and token file.
// A SIGN-IN CODE THAT CAME BY TEXT (docs/ghosts/browser.md §7, signInCodeTake below): the machine a
// ghost runs on asks this one for the newest code a text brought here, from the sign-in's sender,
// after the moment the fill asked. It is the one way a code crosses, and it crosses toward the
// ghost's own fill only: the code is in no row on either machine, and the take REMOVES it here, so
// a code is used once wherever it landed. Nothing else about a text crosses (no text, no sender,
// no list), and a phone or a connected app asking this route is refused: it answers a pairing.
const PAIR_POSTS = new Set(['/api/shots/verdict', '/api/voice/ask', '/api/secrets/answer', '/api/secrets/forget',
                            '/api/connect/mint', '/api/connect/revoke', '/api/connect/signin-switch', '/api/connect/hop',
                            '/api/sign-in-codes/take']);
// A SESSION'S TOOLS, FROM THE OTHER MACHINE (mcp/fleet-remote.mjs; the on-behalf name is
// `agent:<socket>/<session>`, peers.mjs AGENT_OK). The owner's ask: the master on either machine
// works the other. It is its OWN allowlist, not PAIR_VERBS widened, because the two answer
// different questions — the phone's proxy forwards what a person tapped, and this is what a lead
// may do unattended:
//   AGENT_READS  list, read, inbox — and GET /api/projects and the other PAIR_READS — as a paired
//                host's reads always were: no switch
//   AGENT_ACTS   send, interrupt, spawn — only while THIS machine's pairing with that one has its
//                agents switch on (`fleet-serve pair --agents on <host>`, stored as `agents: true`
//                on the peer record; absent is off). Run on the machine being acted on, so the
//                machine that would be worked decides whether it can be
//   A FILE       fleet_send_file's first half: POST /api/attach with kind 'file', behind the same
//                switch as a send, because a file exists here only to be named in the send that
//                follows it (the photo's reasoning, pairAllows below). A photo stays the phone's:
//                a session's attach is a file, stored as the bytes it sent and never converted
// Everything else is refused by name — adding a project, choosing a folder (spawn's reuse, in
// runVerb), and every passkey verb but spawn, whose gate here is the switch. A refusal names the
// switch, so the lead that hits one can tell the owner exactly what to type, and where.
//   THE SWITCH IS POLICY, NOT A SANDBOX. A process running as the owner on the other machine can
// read the pairing secret, and with it sign as the phone's proxy instead of as a session; what
// the switch governs is what the fleet's own tools do, which is the ask. Said in docs/mobile.md.
const AGENT_READS = new Set(['fleet_list', 'fleet_read', 'fleet_inbox']);
const AGENT_ACTS = new Set(['fleet_send', 'fleet_interrupt', 'fleet_spawn']);
const AGENT_WORDS = 'list, projects, read and inbox to read; send, a file, interrupt and spawn to act, while this machine allows it';
// THE REFUSAL NAMES THE MACHINE TWICE, because it is read on the OTHER one. It used to say
// "run on 'vm' (this machine)", and the session reading it sits on the laptop, where "this
// machine" means the laptop: the one place the command does nothing. So it names the machine to
// type it on and the one not to, and `needs`/`cmd`/`machine` ride beside the words for a caller
// that wants to say it in its own terms (mcp/fleet-remote.mjs refusal).
function switchedOff(what, peer) {
  const here = P.selfLabel(peers());
  const cmd = `fleet-serve pair --agents on${peer ? ` ${peer.key}` : ''}`;
  return { needs: 'agents', cmd, machine: here,
           text: `${what} from a session on ${peer ? `'${peer.label}'` : 'a paired machine'} is switched off on '${here}': its sessions may read here, not act. `
             + `To let them send, hand over files and ask for one here, interrupt and spawn, type this on '${here}', the machine being acted on${peer ? ` (not on '${peer.label}', where the session is)` : ''}: ${cmd}` };
}
// The folders Claude and the fleet keep on this machine, wherever its settings put them, by the name
// they are given and by where a link takes it: nothing in them is ever handed over. Never one that
// HOLDS the home folder, which would refuse every file there is.
function ownFolders(all) {
  const at = [CFG_HOME, path.dirname(CONFIG), path.dirname(AUDIT), defaultFleetDir(), process.env.CLAUDE_CONFIG_DIR, ...all.map(t => t.cfg)].filter(Boolean);
  const real = (d) => { try { return fs.realpathSync(d); } catch { return d; } };
  const home = [HOME, real(HOME)];
  return [...new Set(at.flatMap(d => [path.resolve(d), real(d)]))].filter(d => !home.some(h => h === d || h.startsWith(d.endsWith('/') ? d : `${d}/`)));
}
// null when a session's tools may make this request, or why not: the words, or {text, needs,
// cmd, machine} when what is missing is this machine's switch.
export function agentRefuses(method, p, body, peer) {
  if (method === 'GET') return PAIR_READS.has(p) ? null : `GET ${p} is not something a paired machine's session may ask for — its tools cross with ${AGENT_WORDS}`;
  if (method === 'POST' && p === '/api/attach') {
    if (body?.kind !== 'file') return `a photo is the phone's to send — a session's tools hand over a file (fleet_send_file), which crosses as kind 'file'`;
    return peer && peer.agents === true ? null : switchedOff('a file', peer);
  }
  // A file the person named there that is here (lib/named-files.mjs): the same thing the other way round,
  // so the same switch.
  if (method === 'POST' && p === '/api/hand-over') return peer && peer.agents === true ? null : switchedOff('a request for a file', peer);
  const tool = method === 'POST' && p === '/api/verb' ? String(body?.tool || '') : '';
  if (!tool) return `${method} ${p} does not cross for a session's tools — they cross with ${AGENT_WORDS}`;
  if (AGENT_READS.has(tool)) return null;
  if (AGENT_ACTS.has(tool)) return peer && peer.agents === true ? null : switchedOff(tool, peer);
  return `${tool || 'that'} does not cross to another machine for a session's tools — they cross with ${AGENT_WORDS}. Adding a project, choosing a folder and anything that needs a passkey stay on '${P.selfLabel(peers())}'`;
}
const PAIR_SCOPE_WORDS = 'terminals, editors, projects with their pull requests and last deploy, grids, conversations, panes, the queue, pending logins, usage, reviews, secret request/name metadata, the fleet\'s memory, ghosts and whether someone is at a keyboard to read; send (photos too), wake, park, resume, reopen, start a registered project\'s lead, finish a pending login, answer or delete a secret and a review verdict to act; for a ghost, make one, start it, stop its turn and answer what it held or asked, never its settings; and for a connected app, its registration, a token for a session the owner picked, a revoke, its sign-in switch (on only where this host lets that one act on it), and the app\'s own requests; and a sign-in code that came by text, taken once';
// WHAT A PAIRED HOST MAY ASK FOR, IN ONE PLACE. The home host asks it before it forwards and
// the remote asks it before it serves, so the two cannot drift into one forwarding what the
// other refuses. A photo is a WRITE — after it there are bytes on the remote's disk — and it
// crosses exactly where a send crosses, because a photo exists only to be named in a send:
// the attach puts the file on the machine whose session will read it, and the fleet_send
// after it hands that path over. So it is keyed on fleet_send being in PAIR_VERBS rather
// than listed beside it: make the pairing read-only and the photo goes with the send, with
// no second list for somebody to forget.
// (`verbs` is a parameter only so the suite can ask what a read-only pairing would allow.)
export function pairAllows(method, p, body, verbs = PAIR_VERBS) {
  if (method === 'GET') return PAIR_READS.has(p);
  if (method !== 'POST') return false;
  if (p === '/api/verb') return verbs.has(body?.tool);
  if (p === '/api/attach' || p === '/api/term/open') return verbs.has('fleet_send');
  if (p.startsWith('/api/ghosts/')) return ghosts.PAIR_VERBS.has(p.slice('/api/ghosts/'.length));
  return PAIR_POSTS.has(p);
}
// The words a paired host gets for anything outside the pairing: pairAuth's own refusal, and a
// ghosts roster this host keeps from paired machines (ghostPairServe), so the two read the same.
const notForPair = (method, p) => `${method} ${p} is not something a paired host may ask for — the pairing covers ${PAIR_SCOPE_WORDS}`;
// THE TIME A FORWARDED PHOTO GETS. The body can be ATTACH_BODY_CAP, and the remote may run a
// converter on it before it answers, so a flat 15 s would cut a big photo off over a slow
// link while the remote was still writing it. Budgeted at 256 KB/s plus half a minute for the
// conversion: the 9 MB cap gets ~66 s, a small PNG the half minute.
export const attachForwardTimeout = (bytes) => 30000 + Math.ceil(Math.max(0, bytes) / (256 * 1024)) * 1000;
const pairNonces = new Map();       // "<pid>:<nonce>" -> expiry: the replay table for signed requests
const peerLive = new Map();         // key -> { online, why, at, down_until }: what the last call found
let peerSeen = null, peerSeenTimer = null;
function peers() {
  try { return P.loadPeers(PEERS); }
  catch (e) { log(`peers: ${e.message}`); return { self: '', open: null, peers: [] }; }
}
function seenAt(key) { if (!peerSeen) peerSeen = P.loadSeen(PEERS_SEEN); return Number(peerSeen[key]) || 0; }
function markPeer(peer, ok, why = '', refused = false) {
  const t = now();
  const prev = peerLive.get(peer.key) || {};
  // `refused`: it answers, and takes this pairing for none. Only a signed answer ends that (lookAgain).
  peerLive.set(peer.key, { online: ok, why: ok ? '' : why, at: t, down_until: ok ? 0 : t + PEER_REST, refused: !ok && (refused || !!prev.refused) });
  if (ok) peerHeard.set(peer.id, (peerHeard.get(peer.id) || 0) + 1);
  // BACK. What was asked of it while it was away says nothing now: not shared by the next read, and its
  // silence, when that comes, neither marks the machine nor rests the read.
  if (ok && prev.online === false) {
    peerBack.set(peer.id, (peerBack.get(peer.id) || 0) + 1);
    for (const k of [...peerRests.keys()]) if (k.startsWith(`${peer.key}\0`)) peerRests.delete(k);
  }
  if (ok !== prev.online && prev.at) log(`peer ${peer.label}: ${ok ? 'back online' : `offline — ${why}`}`);
  if (!ok) return;
  if (!peerSeen) peerSeen = P.loadSeen(PEERS_SEEN);
  peerSeen[peer.key] = t;
  // A poll every few seconds is a heartbeat; the file only has to be right to the minute.
  if (!peerSeenTimer) { peerSeenTimer = setTimeout(() => { peerSeenTimer = null; P.saveSeen(PEERS_SEEN, peerSeen); }, 5000); peerSeenTimer.unref?.(); }
}
// SLOW IS NOT GONE, AND ONE TIMEOUT CANNOT SAY WHICH. A list a loaded machine takes 9 s to put
// together and a machine that is asleep both read "no answer in 8000ms" here, and each used to be
// marked offline and left alone for ten seconds: a machine under load, answering all the while, went
// offline and came back about once a minute, and the phone showed it as not answering.
//   So a timeout is only the first of two. The second is asked for AT ONCE, by us: the cheapest thing
// a fleet-serve answers (/healthz: no session, no command, no log line), on a clock of its own. An
// answer, whatever it says, is a machine that is there. None is the second silence in a row, and it
// is gone, PEER_LOOK_MS after the first and without waiting for some later poll to find out.
// Everything that is not a timeout (refused, no route, no such name) says so itself and counts at once.
//   Nobody waits for the look: whoever asked has their answer already. One at a time per machine, and
// a good answer to any other call while it was out is worth more than its silence.
//   IT IS ALSO HOW ONE THAT IS AWAY IS FOUND BACK (lookSoon). Every list that asked it again once in ten
// seconds waited its whole limit for it, five seconds or eight, and a laptop that woke for a moment every few
// minutes started that over each time. So no read a person waits for asks a machine known to be away: it
// answers at once and starts this look, at most one in PEER_REST. The push watch still asks as it did.
const PEER_LOOK_MS = 4000;
// Seconds. How long the read a machine was too slow for is left alone, how long the push watch leaves alone one
// that just failed, and the least there is between two looks at one that is away.
const PEER_REST = 10;
const peerLooks = new Set();          // the peers being looked at now
const peerLooked = new Map();         // key -> when the last look at it began, ms
const peerLookNext = new Map();       // key -> the timer of a look a read asked for a little too soon
const peerRests = new Map();          // key \0 path -> { until, error }: one read a machine was too slow for
const peerHeard = new Map();          // pairing id -> how many times it has been heard from
const peerBack = new Map();           // pairing id -> how many times it has come back
const timedOut = (r) => !r.status && /no answer in/.test(r.error || '');
const peerThere = (peer) => peerLive.get(peer.key)?.online === true;
const peerAway = (peer) => peerLive.get(peer.key)?.online === false;
async function lookAgain(peer, why) {
  if (peerLooks.has(peer.key)) return;
  peerLooks.add(peer.key);
  peerLooked.set(peer.key, Date.now());
  const was = peerLive.get(peer.key);
  let r;
  try {
    r = await answerIn(PEER_LOOK_MS, why, (onAnswer) => P.request(peer.url, { pathq: '/healthz', timeout: PEER_LOOK_MS, onAnswer }));
    // One that refused the pairing was never gone, and /healthz cannot say whether it still refuses.
    if (r.status && was?.refused) {
      r = await answerIn(PEER_LOOK_MS, why, (onAnswer) => P.peerRequest(peer, { pathq: '/api/presence', timeout: PEER_LOOK_MS, onAnswer }));
      if (unpairedThere(r)) r = { status: 0, error: was.why };
    }
  } catch (e) { r = { status: 0, error: e.message }; }
  peerLooks.delete(peer.key);
  if (r.status) markPeer(peer, true);
  else if (!peerThere(peer) || peerLive.get(peer.key) === was) markPeer(peer, false, timedOut(r) ? why : r.error);
}
// A call that has to begin to answer within `ms`. Timed here: the request's own limit is an idle one and does
// not run while it is connecting, which is all a machine that is asleep ever lets it do.
async function answerIn(ms, error, call) {
  let t;
  const late = new Promise((done) => { t = setTimeout(() => done({ status: 0, error }), ms); });
  try { return await Promise.race([call(() => clearTimeout(t)), late]); }
  finally { clearTimeout(t); }
}
const lookNow = (peer, why) => { lookAgain(peer, why).catch((e) => log(`peer ${peer.label}: could not look again: ${e.message}`)); };
// The look at a machine that is away, for a read that does not wait for it. A screen polls every four or five
// seconds: left to the first poll after the ten seconds, a machine that came back just after a look was on
// the screen up to twenty seconds later. So the poll before that one sets the look for the moment it is due.
// With no read there is none, but for the one the last read may have set, a few seconds on.
const LOOK_AHEAD_MS = 5500;
function lookSoon(peer) {
  const why = () => peerLive.get(peer.key)?.why || 'no answer';
  const left = (peerLooked.get(peer.key) ?? -Infinity) + PEER_REST * 1000 - Date.now();
  if (left <= 0 || left > PEER_REST * 1000) return lookNow(peer, why());      // more than that is a clock set back
  if (left > LOOK_AHEAD_MS || peerLookNext.has(peer.key)) return;
  const t = setTimeout(() => {
    peerLookNext.delete(peer.key);
    if (peerAway(peer) && peers().peers.some(x => x.id === peer.id)) lookNow(peer, why());
  }, left);
  t.unref?.();
  peerLookNext.set(peer.key, t);
}
// What one call to a peer says about the peer.
function heardFrom(peer, r) {
  if (timedOut(r)) {
    // One already gone is still gone: re-marked now, and looked at when that is due, which is how it comes back.
    if (peerAway(peer)) { markPeer(peer, false, r.error); lookSoon(peer); }
    else lookNow(peer, r.error);
  } else if (!r.status) markPeer(peer, false, r.error || 'no answer');
  else if (unpairedThere(r)) markPeer(peer, false, `it no longer accepts this pairing — unpair it here: fleet-serve unpair ${peer.key}`, true);
  else markPeer(peer, true);
}
// The rows behind every host label the client draws: this host first, then each peer with
// whether the last call reached it and when one last did. `online: null` is "not asked yet".
function hostRows(v = peers()) {
  return [{ key: '', label: P.selfLabel(v), self: true, online: true },
    ...v.peers.map(p => {
      const l = peerLive.get(p.key);
      const seen = seenAt(p.key) || p.created || 0;
      return { key: p.key, label: p.label, self: false, online: l ? l.online : null,
               last_seen: seen, last_seen_ago: A.ago(seen), ...(l && !l.online ? { why: l.why } : {}) };
    })];
}
// A request that came back with the remote's own "who are you?" is a pairing the OTHER side
// has dropped — not an outage, and the fix is different, so it is told apart here.
const unpairedThere = (r) => r.status === 401 && r.json && r.json.needs === 'pairing';
// What a tap is told when its machine gave no answer: offline when it is, and when the machine was there
// a moment ago and this one call ran out of time, that.
function noAnswer(peer, r) {
  const seen = seenAt(peer.key) || peer.created, late = timedOut(r) && peerThere(peer);
  return { ok: false, offline: !late, host: peer.label, last_seen: seen,
           text: `${peer.label} ${late ? 'did not answer this in time' : 'is offline'} (${r.error}) · last seen ${A.ago(seen)}` };
}
// A tap that can answer something waiting on that machine: a write to one of its sessions, a ghost's verb, a
// verdict. (A secret's answer goes past callPeer, and says so itself.) A verb that is not in TOOLS_ALLOWED counts:
// the sign-in verbs cross and have handlers of their own, and a finished sign-in was drawn again as still open.
const answersSomething = ({ method, pathq, body }) => method === 'POST'
  && (pathq === '/api/verb' ? (!TOOLS_ALLOWED[body?.tool] || !!TOOLS_ALLOWED[body.tool].write) : pathq === '/api/shots/verdict' || pathq.startsWith('/api/ghosts/'));
//   `fan`: a read nobody tapped for. `beside`: one that runs beside its answer (askBeside), so its limit holds
// while it is still connecting too.
async function callPeer(peer, opts, { fan = false, beside = false } = {}) {
  // A fan-out read skips a peer that just failed, for a few seconds: what is left that waits for its whole
  // limit here is the push watch and a few calls of this machine's own, and a sleeping laptop asked each
  // time would hold up each of their rounds. A tap (fan=false) always asks.
  const l = peerLive.get(peer.key);
  if (fan && l && !l.online && l.down_until > now()) return { status: 0, error: l.why || 'offline' };
  // ...and a SLOW one is asked everything except what it was just too slow for: that one read rests
  // as long. Asked again on every poll, it would put another run of its costliest read on a machine
  // that has not finished the last one.
  const read = `${peer.key}\0${opts.pathq}`, rest = peerRests.get(read);
  if (fan && rest && rest.until > now()) return { status: 0, error: rest.error };
  const back = peerBack.get(peer.id), tap = !fan && answersSomething(opts);
  if (tap) peerTapped(peer, opts.body);
  let r;
  try {
    r = beside ? await answerIn(opts.timeout, `no answer in ${opts.timeout}ms`, (onAnswer) => P.peerRequest(peer, { ...opts, onAnswer }))
      : await P.peerRequest(peer, opts);
  } catch (e) { r = { status: 0, error: e.message }; }
  if (tap) peerTapped(peer, opts.body);
  if (beside && !r.status && peerBack.get(peer.id) !== back) return r;      // asked while it was away (markPeer)
  if (fan && timedOut(r)) peerRests.set(read, { until: now() + PEER_REST, error: r.error });
  else peerRests.delete(read);
  heardFrom(peer, r);
  return r;
}
// PENDING SIGN-INS, AND THE SESSIONS STOPPED ON THE OTHER-ORGANIZATION DIALOG, one row per profile. What the
// panes say is lib/signin-look.mjs's, which decides what is read again and when. The records are a directory
// read and never kept: other processes write them (a hook capturing a sign-in, a record marked used), and
// kept, a sign-in captured a moment after the last read was missing from the list for as long.
const signins = createLook();
async function loginsNow(shown, how) {
  const { needs, stopped } = await signins.ask(shown, how);
  // A ghost whose sign-in ran out is up and says so only in its last answer: the keeper is told to look.
  const gt = needs.some(n => n.ran) ? (() => { try { return ghosts.ghostsProject(); } catch { return null; } })() : null;
  if (gt && ghosts.keeping()) for (const n of needs) if (n.ran && n.sock === gt.sock) ghosts.sawRanOut(n.session);
  return { items: loginList(shown, Date.now(), needs), stopped };
}
// A paired machine's rows, its projects by their address here. Each field is copied by name: what
// another machine answers with is not passed on whole.
function peerStopped(json, peer) {
  const str = (v) => (typeof v === 'string' ? v : '');
  return (Array.isArray(json?.stopped) ? json.stopped : []).map(r => ({
    id: str(r?.id), profile: str(r?.profile), unread: !!r?.unread, host: peer.label, host_key: peer.key,
    sessions: (Array.isArray(r?.sessions) ? r.sessions : []).filter(s => s && safeName(s.project) && safeName(s.session))
      .map(s => ({ project: addrOf(s.project, peer), session: s.session, sock: str(s.sock), row: str(s.row), from: str(s.from).slice(0, 300), to: str(s.to).slice(0, 300) })),
  }));
}
// THIS MACHINE'S LOW-DISK WARNINGS (lib/disk.mjs), for the Queue's card and the push: what is free
// now, and what could go. Only the projects `shown` are named: a project hidden from the one asking
// is left off the list and out of its count, and the lead is named only when it is one of them.
function lowDisks(shown) {
  if (!shown.length) return [];
  const name = new Map(shown.map(t => [t.sock, t.name]));
  let open = []; try { open = disk.openNow(); } catch {}
  return open.map(e => {
    const items = e.items.filter(i => name.has(i.sock));
    return { id: e.key, free: e.free, limit: e.limit, at: e.at, total: Math.max(items.length, shown.reduce((n, t) => n + (e.counts?.[t.sock] || 0), 0)),
      lead: name.get(e.lead) || '', host: P.selfLabel(peers()), host_key: '',
      items: items.map(i => ({ kind: i.kind, project: name.get(i.sock), name: i.name, bytes: i.bytes, state: i.state, ...(i.pr ? { pr: i.pr } : {}), ...(i.kind === 'docker' ? { containers: i.containers, volumes: i.volumes } : {}) })) };
  });
}
// A paired machine's, field by field for peerStopped's reason.
const DISK_STATES = new Set(['merged', 'closed', 'nothing', 'since', 'pushed']);
function peerDisk(json, peer) {
  const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return (Array.isArray(json?.disk) ? json.disk : []).filter(r => r && typeof r.id === 'string' && r.id).slice(0, 8).map(r => ({
    id: r.id.slice(0, 300), free: num(r.free), limit: num(r.limit), at: num(r.at), total: num(r.total),
    lead: safeName(r.lead) ? addrOf(r.lead, peer) : '', host: peer.label, host_key: peer.key,
    items: (Array.isArray(r.items) ? r.items : []).filter(i => i && safeName(i.project) && safeName(i.name)).slice(0, disk.MOST).map(i => ({
      kind: i.kind === 'docker' ? 'docker' : 'worktree', project: addrOf(i.project, peer), name: i.name, bytes: Number.isFinite(i.bytes) ? num(i.bytes) : null,
      state: DISK_STATES.has(i.state) ? i.state : 'pushed', ...(num(i.pr) ? { pr: num(i.pr) } : {}), ...(i.kind === 'docker' ? { containers: num(i.containers), volumes: num(i.volumes) } : {}) })),
  }));
}
// The other machines' half of the same question, for the PUSH WATCH, which waits for each machine's whole limit:
// nobody is in front of it, and a request it missed rings nowhere. Two looks at the same moment share the call
// that is out, and nothing is kept after it: each machine keeps its own costly half, and a second keep on top of
// it doubled how late a change on that machine was rung here. A screen's read of the same list is fanOut's own,
// which does not wait and does keep (A READ THAT IS NOT HELD UP).
const loginFans = new Map();
function loginFan(req, timeout) {
  const key = String((req.client && req.client.id) || '');
  const out = loginFans.get(key);
  if (out) return out;
  const run = fanOut('/api/logins', req, timeout, { patient: true }).finally(() => { if (loginFans.get(key) === run) loginFans.delete(key); });
  loginFans.set(key, run);
  return run;
}
function loginsDrop(sock) { signins.due(sock); loginFans.clear(); }

// A READ THAT IS NOT HELD UP BY ANOTHER MACHINE. A list asks each paired machine and used to wait for it, up to
// its whole limit. In one day's log a fifth to a quarter of those reads took five seconds or more, against a tenth
// of a second in the middle, nearly all of them for a laptop with its lid shut.
//   AWAY (peerAway): not asked and not waited for. It is shown as it was last marked, and looked at (lookSoon).
//   NOT KNOWN TO BE AWAY: asked, and waited for PEER_WAIT_MS when this client can be shown something of it
//     from before. With nothing to show, PEER_WAIT_FIRST_MS, ONCE for each kind of read since the machine was
//     last heard from: one that says nothing more must not cost that on every poll.
//   THE QUESTION GOES ON BESIDE THE ANSWER, up to the limit it always had. The next read of the same kind for the
//     same client shares it while it is out, and shows what it brought when it is in.
//   WHAT IS KEPT IS KEPT FOR THE CLIENT IT WAS ASKED FOR, and under the pairing's id and not its name. Each machine
//     narrows its answer to the client named in the request, so one client's rows are not another's to see. It
//     goes when that client's record here changes in anything that could be its access, when the machine is
//     unpaired, and when that machine answers the same question with anything but a list. What that machine shows
//     a client less of is known only from its answers, so the one ASKED FOR last says which projects there are,
//     whichever way it was asked (keptFor). By when they came in, a wide answer that was slow would undo it.
//   ...AND NOT PAST A TAP (peerTapped): a request answered there would be drawn again, still open, from before.
const PEER_WAIT_MS = 800, PEER_WAIT_FIRST_MS = 2000, PEER_KEEP_MS = 15000;
// These two are good for longer, by rules of their own (mergeProjects, mergeGhosts).
const KEPT_LONGER = { '/api/projects': (j) => Array.isArray(j?.projects), '/api/ghosts': () => true };
// A screen that reads less often than PEER_KEEP_MS would never see an answer that came late: it is thrown away
// before the next read. Status is read every 20 s and the accounts every 45. So a late one of these is asked for
// again shortly before it goes, for as long as the screen was read in the last minute.
const READ_SELDOM = new Set(['/api/status', '/api/usage']);
const SELDOM_MS = 60000;
const peerKept = new Map();         // pairing id \0 client \0 path -> { id, who, access, pathq, n, at, r }; `n` is the question's number
const peerOut = new Map();          // the same -> the question that is out
const peerLong = new Map();         // pairing id \0 route -> { heard, at }: the one long wait, and when it was given
const peerTook = new Map();         // pairing id \0 route -> how long its last answer to it took, ms
const peerRead = new Map();         // as peerKept -> when a READ_SELDOM list was last read
const peerTaps = new Map();         // pairing id -> how many times something was answered there from here
const peerNo = new Map();           // pairing id \0 client \0 route -> the last question it refused
let peerAskNo = 0;                  // the questions so far. Counted: a clock can be set back, and two can share a moment
const routeOf = (pathq) => pathq.split('?')[0];
// What a client may see, as far as this machine has it written down: its whole record but what its own use of
// the app changes. Named the other way round, a field added for its access would be one more to remember here.
const LOCAL_WHO = '@localhost';     // no client can be enrolled under it, as one can be under 'localhost'
function accessOf(who) {
  if (who === LOCAL_WHO) return who;
  let cl = null; try { cl = clientById(who); } catch {}
  if (!cl || cl.revoked) return null;
  const { push, list_key, creds, ...rest } = cl;
  return JSON.stringify([rest, (creds || []).map(c => c.id)]);
}
function keptSweep() {
  const ids = new Set(peers().peers.map(p => p.id)), access = new Map();
  for (const [k, e] of peerKept) {
    if (!access.has(e.who)) access.set(e.who, accessOf(e.who));
    if (!ids.has(e.id) || access.get(e.who) !== e.access || (!KEPT_LONGER[routeOf(e.pathq)] && Date.now() - e.at >= PEER_KEEP_MS)) peerKept.delete(k);
  }
  for (const [k, at] of peerRead) if (Date.now() - at >= SELDOM_MS) peerRead.delete(k);
}
// What there is of it to show to this client. The project list is asked for in more than one way (with each row's
// sessions, and without), and another way's rows are better than none. The newest question's answer says which
// projects there are and what is so of each; an older one in the way asked for adds only what the newest left out.
function keptFor(peer, who, pathq) {
  keptSweep();
  const hit = peerKept.get([peer.id, who, pathq].join('\0')) || null;
  if (!KEPT_LONGER[routeOf(pathq)]) return hit;
  const last = [...peerKept.values()].filter(e => e.id === peer.id && e.who === who && routeOf(e.pathq) === routeOf(pathq)).sort((a, b) => b.n - a.n)[0] || null;
  if (!hit || hit === last || routeOf(pathq) !== '/api/projects') return last;
  const idOf = (x) => [x?.profile, x?.sock, x?.name].join('\0'), was = new Map(hit.r.json.projects.map(x => [idOf(x), x]));
  return { ...last, r: { ...last.r, json: { ...last.r.json, projects: last.r.json.projects.map(x => ({ ...was.get(idOf(x)), ...x })) } } };
}
function keep(k, e, answered) {
  const longer = KEPT_LONGER[routeOf(e.pathq)], route = [e.id, e.who, routeOf(e.pathq)].join('\0');
  if (e.r.status === 200 ? !longer || longer(e.r.json) : e.pathq === GHOSTS_ASK && answered) {
    // Asked before one that was refused, or before the one that is kept: it is the older answer, come in late.
    if (e.n < (peerNo.get(route) || 0) || e.n < (peerKept.get(k)?.n || 0)) return;
    peerKept.set(k, e);
    if (!longer) setTimeout(keptSweep, PEER_KEEP_MS + 1).unref?.();
  } else {
    const refused = [401, 403, 404].includes(e.r.status);
    if (refused) peerNo.set(route, Math.max(e.n, peerNo.get(route) || 0));
    for (const [x, o] of peerKept) if (o.id === e.id && o.who === e.who && o.n < e.n && routeOf(o.pathq) === routeOf(e.pathq) && (!longer || (o.r.status === 200 && refused))) peerKept.delete(x);
  }
}
// The question, or the one that is already out for the same thing. What it brings is kept here and not by
// whoever asked, who may have answered long before.
function askBeside(peer, who, pathq, timeout, shape) {
  const k = [peer.id, who, pathq].join('\0'), taps = peerTaps.get(peer.id), back = peerBack.get(peer.id), access = accessOf(who);
  const out = peerOut.get(k);
  const began = Date.now();
  // Out for longer than it may be by the clock is this computer having slept itself, its timers with it: what
  // it was waiting for then is not coming.
  if (out && out.taps === taps && out.back === back && out.access === access && began >= out.began && began - out.began <= timeout) return { run: out.run, shared: true };
  const q = { taps, back, access, began, n: ++peerAskNo };
  q.run = callPeer(peer, { pathq, onBehalf: who === LOCAL_WHO ? 'localhost' : who, timeout }, { fan: true, beside: true }).then((r) => {
    try { came(r); } catch (e) { log(`peer ${peer.label}: its answer to ${routeOf(pathq)} is not kept: ${e.message}`); }
    return r;
  });
  const came = (r) => {
    if (peerOut.get(k) === q) peerOut.delete(k);
    if (r.status) peerTook.set(`${peer.id}\0${routeOf(pathq)}`, Date.now() - began);
    if (!r.status || peerTaps.get(peer.id) !== taps || access === null || accessOf(who) !== access || !peers().peers.some(x => x.id === peer.id)) return;
    const e = { id: peer.id, who, access, pathq, n: q.n, at: Date.now(), r: { status: r.status, json: shape && r.status === 200 ? shape(r.json, peer) : r.json } };
    keep(k, e, !peerAway(peer));
    const took = e.at - began;
    if (READ_SELDOM.has(pathq) && took > PEER_WAIT_FIRST_MS) setTimeout(() => {
      keptSweep();
      if (peerKept.get(k) === e && peerRead.has(k) && peerThere(peer)) askBeside(peer, who, pathq, timeout, shape);
    }, Math.max(1000, PEER_KEEP_MS - took - 1000)).unref?.();
  };
  peerOut.set(k, q);
  return { run: q.run, shared: false };
}
// One machine's part of one read: { r, kept }. `r` is its answer, what is kept of it, or why there is neither:
// then `kept` is what the two lists that are good for longer go by.
//   `r.late`: the wait ran out and that says nothing yet, for a list that puts a silence into words (Reviews).
// Within the wait, one that takes 3 s and one that fell asleep are the same silence. What tells them apart is
// how long the machine took for this read the last time: one never timed, or that took half the wait or more,
// is late. One that was quick and now is not did not answer, and neither did one that let its whole limit go by.
async function askShortly(peer, who, pathq, timeout, shape) {
  const k = [peer.id, who, pathq].join('\0');
  if (READ_SELDOM.has(pathq)) peerRead.set(k, Date.now());
  // Looked up when it is used: a tap, or a change of access, during the wait takes it away.
  const say = (r) => {
    const kept = keptFor(peer, who, pathq);
    return { r: !r.status && kept && !KEPT_LONGER[routeOf(pathq)] && !peerAway(peer) ? kept.r : r, kept };
  };
  if (peerAway(peer)) { lookSoon(peer); return say({ status: 0, error: peerLive.get(peer.key).why || 'offline' }); }
  const rest = peerRests.get(`${peer.key}\0${pathq}`);
  if (rest && rest.until > now()) return say({ status: 0, error: rest.error });
  const something = !!keptFor(peer, who, pathq), heard = peerHeard.get(peer.id) || 0, began = Date.now();
  const { run, shared } = askBeside(peer, who, pathq, timeout, shape);
  let ms = PEER_WAIT_MS;
  if (!something) {
    const kind = `${peer.id}\0${routeOf(pathq)}`;
    if (!shared && peerLong.get(kind)?.heard !== heard) peerLong.set(kind, { heard, at: began });
    // Two first reads at the same moment are in the same wait, whoever they are for.
    ms = Math.min(PEER_WAIT_FIRST_MS, Math.max(ms, (peerLong.get(kind)?.at ?? 0) + PEER_WAIT_FIRST_MS - began));
  }
  let t;
  const took = peerTook.get(`${peer.id}\0${routeOf(pathq)}`) ?? Infinity;
  const late = new Promise((done) => { t = setTimeout(() => done({ status: 0, error: `no answer in ${ms}ms`, late: !peerAway(peer) && took >= ms / 2 }), ms); });
  try { return say(await Promise.race([run, late])); } finally { clearTimeout(t); }
}
// SOMETHING THAT WAITED ON THAT MACHINE MAY HAVE BEEN ANSWERED. Called before the call and after it, since a list
// asked for in between can have either in it: what is kept of it goes, for every client, and what is out is not
// shared or kept. The ghosts stay, without what the one named waited for (all of them when none is named), and
// so do the projects, which carry no request. A tap in one project answers no ghost that lives in another.
function peerTapped(peer, body) {
  peerTaps.set(peer.id, (peerTaps.get(peer.id) || 0) + 1);
  const named = body?.slug || body?.args?.session || '', project = body?.args?.project || '';
  for (const [k, e] of peerKept) {
    if (e.id !== peer.id || routeOf(e.pathq) === '/api/projects') continue;
    if (!KEPT_LONGER[routeOf(e.pathq)]) { peerKept.delete(k); continue; }
    if (!Array.isArray(e.r.json?.ghosts)) continue;
    const ghosts = e.r.json.ghosts.filter(g => g && typeof g === 'object').flatMap((g) => {
      if (project && project !== (g.linked ? g.project : e.r.json.project || 'ghosts')) return [g];
      if (named && g.slug !== named && g.session !== named) return [g];
      if (g.setup && g.setup.step !== 'done') return [];       // its introduction is the question itself
      const { opening, signin, sms, ...rest } = g;
      return [{ ...rest, asks: (Array.isArray(g.asks) ? g.asks : []).filter(x => x?.answered), holds: (Array.isArray(g.holds) ? g.holds : []).filter(h => h?.state),
                status: ['need-you', 'signin'].includes(g.status) ? 'unknown' : g.status }];
    });
    peerKept.set(k, { ...e, r: { ...e.r, json: { ...e.r.json, ghosts } } });
  }
}
// Unpaired: nothing of it stays.
function peerForgotten(peer) {
  peerLive.delete(peer.key); peerLooked.delete(peer.key);
  clearTimeout(peerLookNext.get(peer.key)); peerLookNext.delete(peer.key);
  for (const m of [peerRests, peerLong, peerRead, peerTook, peerNo]) for (const k of [...m.keys()]) if (k.startsWith(`${peer.key}\0`) || k.startsWith(`${peer.id}\0`)) m.delete(k);
  keptSweep();
}
// `patient`: the push watch. It waits for each machine's whole limit and is given nothing kept.
// `shape`: what of an answer may be kept, when that is not all of it.
async function fanOut(pathq, req, timeout = 8000, { patient = false, shape = null } = {}) {
  const v = peers();
  if (!v.peers.length || req.client.pair) return null;     // a paired request never fans out again
  if (patient) return Promise.all(v.peers.map(async (peer) => ({ peer, r: await callPeer(peer, { pathq, onBehalf: req.client.local ? 'localhost' : req.client.id, timeout }, { fan: true }) })));
  const who = req.client.local ? LOCAL_WHO : req.client.id;
  return Promise.all(v.peers.map(async (peer) => ({ peer, ...await askShortly(peer, who, pathq, timeout, shape) })));
}

function secretRows(data, host, host_key) {
  // Project only metadata: an arbitrary peer response must never enter a screen cache.
  const pending = (Array.isArray(data.pending) ? data.pending : []).map(({ id, name, why, session, sock, at, expires, status }) =>
    ({ id, name, why, session, sock, at, expires, status, host, host_key }));
  const saved = (Array.isArray(data.secrets) ? data.secrets : []).map(({ name, session, sock, at, store }) =>
    ({ name, session, sock, at, ...(store === 'ghosts' ? { store } : {}), host, host_key }));
  return { pending, secrets: saved };
}
// A ghost's keys live in the ghosts profile's store (lib/ghosts.mjs answerAsk), the one
// fleet-secret reads inside its session. A server running under another profile has its own
// store elsewhere, and Keys listed only that one: a key saved a second earlier was not there to
// see or to forget. So that store is listed and forgotten too, marked as the ghosts'.
function ghostsSecretDir(own) {
  try {
    const t = ghosts.ghostsProject(); if (!t) return null;
    const dir = secrets.usableDir(t.fleetDir);
    return dir === own ? null : dir;
  } catch { return null; }
}
//   `watch`, the push watch's: filled with the machines that gave no answer, each waited for to its limit.
async function secretMetadata(req, watch = null) {
  const silent = watch || new Set();
  // Kept as the rows it makes and not as it came: an arbitrary answer is in no cache (secretRows).
  const fan = req.client.pair ? null : fanOut('/api/secrets', req, 5000, { patient: !!watch,
    shape: (j, peer) => (j?.ok ? { ok: true, ...secretRows(j, peer.label, peer.key) } : { ok: false }) });
  let local, failure, own = null;
  try { own = secrets.secretDir(); local = { pending: secrets.pendingRequests(own), secrets: secrets.listSecrets(own) }; }
  catch (e) { failure = e; silent.add(''); local = { pending: [], secrets: [] }; }
  const gdir = ghostsSecretDir(own);
  let reached = false;
  if (gdir) try { local.secrets.push(...secrets.listSecrets(gdir).map(r => ({ ...r, store: 'ghosts' }))); reached = true; } catch {}
  const rows = secretRows(local, P.selfLabel(peers()), '');
  for (const { peer, r } of await fan || []) {
    if (r.status !== 200 || !r.json?.ok) { silent.add(peer.key); continue; }
    reached = true;
    const remote = secretRows(r.json, peer.label, peer.key);
    rows.pending.push(...remote.pending); rows.secrets.push(...remote.secrets);
  }
  // A relay can answer for the Mac when its own local profile is unavailable.
  if (failure && !reached) throw failure;
  return { ok: true, ...rows };
}
// What lib/shots.mjs may do with this host's peers, on behalf of the phone that asked: its
// list fans out like /api/waiting's, and a tap is a single signed call. The media is the one
// call whose body is not JSON, so it streams (P.peerStream) — and is marked like any other
// call, so a peer that stopped answering mid-video shows offline on Projects too.
function shotsPeers(req) {
  const v = peers();
  // No req.client is the ticketed media route — a <video> carries no bearer — and there the
  // client it acts for is the one the ticket was minted for, which lib/shots.mjs passes in.
  const me = req.session ? req.client : null;     // see the Reviews dispatch: req.client may be a socket
  if (!v.peers.length || (me && me.pair)) return null;
  const who = (x) => { const id = x || (me && me.id) || ''; return id === localClient.id ? 'localhost' : id; };
  const byKey = (k) => v.peers.find(x => x.key === k.key);
  return {
    self: () => P.selfLabel(v),
    list: () => v.peers.map(x => ({ key: x.key, label: x.label })),
    fan: (pathq, ms) => fanOut(pathq, req, ms),
    call: (k, { method = 'GET', pathq, body = null, ms }) => callPeer(byKey(k), { method, pathq, body, onBehalf: who(''), timeout: ms }),
    stream: async (k, { method = 'GET', pathq, headers = {}, ms, onBehalf = '' }) => {
      const peer = byKey(k);
      let r;
      try { r = await P.peerStream(peer, { method, pathq, headers, onBehalf: who(onBehalf), timeout: ms }); } catch (e) { r = { status: 0, error: e.message }; }
      heardFrom(peer, r);
      return r;
    },
  };
}
const addrOf = (name, peer) => (peer ? P.joinAddr(name, peer.key) : name);
// /api/projects with every peer's projects after this host's. This host's rows keep their
// index (the digit on a card is what `Ctrl-f <p>` counts at the desk), so the peers'
// rows only ever come after them.
async function mergeProjects(local, fan, v) {
  if (!fan) return local;
  const self = P.selfLabel(v);
  const rows = local.projects.map(r => ({ ...r, host: self, host_key: '' }));
  for (const { peer, r, kept } of fan) {
    let j = r.status === 200 && r.json && Array.isArray(r.json.projects) ? r.json : null;
    // SLOW IS NOT GONE. The projects of a peer that timed out stay on screen from its last good
    // answer to this client: for as long as it is there (heardFrom), and for a minute when it is not.
    if (!j && timedOut(r) && kept && (peerThere(peer) || Date.now() - kept.at < 60000)) j = kept.r.json;
    if (!j) continue;
    for (const x of j.projects) rows.push({ ...x, name: addrOf(x.name, peer), host: peer.label, host_key: peer.key, home: j.home || '' });
  }
  return { ...local, projects: rows, hosts: hostRows(v) };
}
// `away` NAMES THE MACHINES THAT ARE AWAY, and no other. Left out, what waits on one of them is simply not in
// the list, and an empty list says nothing is waiting. One that answered without items (it hides them
// from paired machines, or is a daemon from before the list) is up and is not named: the screen would
// otherwise say it is down, or that it is keeping something back. Nor is one that is there and LATE, or that
// nobody has found gone yet: the rows it gave a moment ago are in the list, and with none kept its rows come with
// the next read. So for one read the list may be short of them without a word, which is the price of not
// saying of a machine at work that it does not answer.
function mergeWaiting(local, fan) {
  if (!fan) return local;
  const items = (local.items || []).map(i => ({ ...i, host: P.selfLabel(peers()) }));
  const away = [];
  for (const { peer, r } of fan) {
    if (r.status === 200 && r.json && Array.isArray(r.json.items))
      for (const i of r.json.items) items.push({ ...i, project: addrOf(i.project, peer), host: peer.label });
    else if (!r.status && peerAway(peer)) away.push({ key: peer.key, label: peer.label, last_seen: seenAt(peer.key) || peer.created || 0 });
  }
  return { ...local, ok: true, items, away };
}
export function mergeUsage(local, fan) {
  if (!fan) return local;
  const self = P.selfLabel(peers());
  const profiles = (local.profiles || []).map(p => ({ ...p, profile: `${self} · ${p.profile}` }));
  let enabled = !!local.enabled;
  for (const { peer, r } of fan)
    if (r.status === 200 && r.json && r.json.enabled) {
      enabled = true;
      for (const p of r.json.profiles || []) profiles.push({ ...p, profile: `${peer.label} · ${p.profile}` });
    }
  return { ...local, enabled, profiles };
}

// A SIGNED REQUEST FROM A PAIRED HOST, before anything else reads it. Returns {body} or
// answers the request itself and returns null.
async function pairAuth(req, res, p, url, ip) {
  let raw;
  // A FORWARDED PHOTO IS THE ONE BIG SIGNED BODY. The signature covers the bytes, so they
  // have to be read before it can be checked — but only a pairing id this host actually
  // holds gets the photo-sized cap; anybody else is held to the 1 MB every other POST is.
  const pid = String(req.headers['x-fleet-pair'] || '');
  const known = pid && peers().peers.some(x => x.id === pid);
  // ...and a connected app's photo or voice note, carried in the one signed hop (§6): a note's hop
  // says so in its signed path and gets the note's cap. The hop handler holds each app route to
  // its own cap again once the signature is good.
  const cap = !known ? undefined : p === '/api/attach' ? ATTACH_BODY_CAP
    : p === '/api/connect/hop' ? (url.searchParams.get('for') === CONNECT_HEAR_HOP ? CONNECT_HEAR_HOP_CAP : CONNECT_HOP_BODY_CAP) : undefined;
  try { raw = req.method === 'POST' ? await readBody(req, cap, { raw: true }) : Buffer.alloc(0); }
  catch (e) { send(res, e.tooBig ? 413 : 400, { ok: false, text: e.message }); try { req.resume(); } catch {} return null; }
  const v = peers();
  const r = P.verifySigned(v, req, url.pathname + url.search, raw, pairNonces);
  if (r.error) {
    log(`pair: refused a signed request from ${ip}: ${r.error}`);
    send(res, 401, { ok: false, needs: 'pairing', text: r.error });
    return null;
  }
  let body = {};
  if (raw.length) { try { body = JSON.parse(raw.toString('utf8')); } catch { send(res, 400, { ok: false, text: 'body is not JSON' }); return null; } }
  // A SESSION'S TOOLS (AGENT_READS/AGENT_ACTS above) are held to their own list INSTEAD of the
  // phone's: both directions matter. An agent must not reach what the phone's proxy may (a photo,
  // a login, a secret's answer), and the phone's proxy must not gain spawn because an agent may.
  // A refusal is audited here, before anything runs: "both machines audit every call" includes
  // the ones this machine said no to.
  const agent = P.agentOf(r.onBehalf);
  const whoAmI = { client: `${r.peer.label}/${r.onBehalf}`, via: 'pair', origin_host: r.peer.label, origin_client: r.onBehalf,
                   ...(agent ? { origin_session: `${agent.sock}/${agent.sess}` } : {}) };
  // AN ANSWER COMING BACK (POST /api/pair/reply, pairReply) is neither a session's tool nor the
  // phone's: it hands back an answer THIS machine asked for, and its one authority is the reply
  // ticket this machine issued, checked there. So it passes both lists without widening either.
  const replying = req.method === 'POST' && p === '/api/pair/reply';
  if (replying) {
    // checked in pairReply, against this machine's own ticket
  } else if (agent) {
    const no = agentRefuses(req.method, p, body, r.peer);
    if (no) {
      const why = typeof no === 'string' ? { text: no } : no;
      const named = body && body.args && typeof body.args.project === 'string' ? body.args.project.slice(0, 80)
        : p === '/api/attach' && typeof body?.project === 'string' ? body.project.slice(0, 80) : null;
      // A refused file is an `attach`, the verb its stored twin is audited under, so one filter finds both.
      auditAppend({ ts: now(), ...whoAmI, ip, verb: req.method === 'POST' && p === '/api/verb' ? String(body.tool || '-').slice(0, 40) : req.method === 'POST' && p === '/api/attach' ? 'attach' : req.method === 'POST' && p === '/api/hand-over' ? 'hand-over' : `${req.method} ${p}`,
                    project: named, subject: named || (p === '/api/hand-over' && typeof body?.path === 'string' ? body.path.slice(0, 300) : '-'), result: 'refused', output: why.text });
      log(`pair: refused ${r.peer.label}'s session ${agent.sock}/${agent.sess}: ${String(body.tool || p)}`);
      send(res, 403, { ok: false, ...why });
      return null;
    }
  } else if (!pairAllows(req.method, p, body) && !(req.method === 'POST' && p === '/api/pair/revoke')) {
    if (p === '/api/update' && req.method === 'POST')
      auditAppend({ ts: now(), client: `${r.peer.label}/${r.onBehalf || 'host'}`, ip, verb: 'update', subject: '-', result: 'refused', output: 'a paired machine may not update this one' });
    send(res, 403, { ok: false, text: req.method === 'POST' && p === '/api/verb'
      ? `${String(body.tool || 'that')} does not cross machines — the pairing covers ${PAIR_SCOPE_WORDS}. Do it from this host's own app`
      : notForPair(req.method, p) });
    return null;
  }
  // ONE HOP. A paired host asks about this host's own projects, by their bare names; an
  // address naming yet another host is refused rather than forwarded, so no chain of
  // pairings can be walked and two hosts can never bounce one request between them.
  const named = url.searchParams.get('project') || (body.args && body.args.project) || ((p === '/api/attach' || p === '/api/term/open') && body.project) || '';
  if (P.splitAddr(named)) { send(res, 403, { ok: false, text: 'a paired host asks about this host\'s own projects; a request is never forwarded a second time' }); return null; }
  req.client = { id: `${r.peer.label}/${r.onBehalf || 'host'}`, pair: r.peer, onBehalf: r.onBehalf || '', ...(agent ? { agent } : {}) };
  req.session = { exp: now(), purpose: 'pair' };
  markPeer(r.peer, true);
  // A session's READ over GET (fleet_projects) is audited when it has been answered; its verbs
  // are audited in runVerb, beside the phone's.
  if (agent && req.method === 'GET')
    res.on('finish', () => { try { auditAppend({ ts: now(), ...whoAmI, ip, verb: `GET ${p}`, project: url.searchParams.get('project') || null,
                                                 subject: url.searchParams.get('project') || '-', result: res.statusCode < 400 ? 'ran' : 'refused', output: `HTTP ${res.statusCode}` }); } catch {} });
  if (!rateOk(req.method === 'POST' ? 'write' : 'read', `id:${req.client.id}`, res)) { send(res, 429, { ok: false, text: 'rate limited' }); return null; }
  return { body };
}

// AN ANSWER THAT CAME BACK FROM THE PAIRED MACHINE (lib/reply-tickets.mjs). A session here asked
// a session there with reply_to; the ask carried a one-use ticket; that session's Stop sent its
// answer back with it (bin/fleet-paired-reply.mjs). Delivered as a local answer is delivered — the
// same bin/fleet-relay-answer the Stop hook runs: the ANSWERED row, the wake, the composer guard —
// to the session the ticket names, once. Refused otherwise. Audited either way, with the ticket's
// id and never the text.
const REPLY_RELAY = path.join(BIN, 'fleet-relay-answer');
async function pairReply(req, res, body, ip) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
  const pair = req.client && req.client.pair;
  if (!pair) return send(res, 403, { ok: false, text: 'only a paired machine sends back an answer this machine asked it for' });
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const ticket = typeof b.ticket === 'string' ? b.ticket : '';
  const agent = req.client.agent;
  const row = { client: req.client.id, ip, via: 'pair', origin_host: pair.label, origin_client: req.client.onBehalf || 'host',
                ...(agent ? { origin_session: `${agent.sock}/${agent.sess}` } : {}), verb: 'reply', ticket: RT.TICKET_OK.test(ticket) ? ticket : '-' };
  const r = RT.redeemTicket(CONFIG, ticket, { peerId: pair.id, to: b.to });
  if (!r.ok) {
    // TOO LATE IS STILL SAID, to the session that asked: it may be waiting on this answer, and an
    // ask that simply never came back reads exactly like one that was never answered. Only this
    // refusal is: a used or forged ticket, or one for another session, has nobody here to tell.
    if (r.expired && r.t && path.isAbsolute(r.t.dir || '') && /^cf-[A-Za-z0-9._-]+$/.test(r.t.sock || '')) {
      try {
        fs.appendFileSync(path.join(r.t.dir, `${r.t.sock}.inbox`),
          `${now()}\t${r.t.address}/${r.t.session}\tanswered\t(it came back after its reply ticket had expired, so it was not delivered — read it with fleet_read on ${r.t.address}, session ${r.t.session})\n`);
      } catch {}
    }
    auditAppend({ ts: now(), ...row, project: r.t ? r.t.address : null, subject: r.t ? r.t.session : '-', result: 'refused', output: r.error });
    log(`pair: refused an answer from ${pair.label}: ${r.error}`);
    return send(res, r.code, { ok: false, text: r.error });
  }
  // NOTHING THE PEER SENT REACHES THE RELAY'S ARGV (test/run.sh, "fleet-serve does not fork the
  // dispatch", its terms for fleet-relay-answer). `t` is the ticket this machine wrote when its own
  // session asked, spent above; `from` and `how` are its address and session and literals — not
  // the pairing's label either, which the other machine chose when it paired. The peer's text is
  // cut to the relay's excerpt and goes in on stdin.
  const t = r.t;
  const from = `${t.address}/${t.session}`;
  const text = RT.capReply(b.text) || `(no text — read it with fleet_read on ${t.address}, session ${t.session})`;
  const how = `Full reply: fleet_read with project "${t.address}" and session "${t.session}" — to ask it something else, fleet_send there with reply_to. Relayed automatically; no need to reply to this line.`;
  // The asker's own fleet, as a hook on this machine would run it. The relay calls fleet-send by
  // name, as the hook does, so THIS runtime's bin goes first: a daemon's PATH need not hold it at
  // all, and any other fleet-send on it is not the code this daemon runs.
  const env = { ...process.env, TMUX: '', CLAUDE_FLEET_DIR: t.dir, CLAUDE_FLEET_SOCK: t.sock, PATH: `${BIN}:${process.env.PATH || '/usr/bin:/bin'}` };
  const out = await new Promise((done) => {
    const c = execFile(REPLY_RELAY, [t.sock, t.sess, t.dir, from, 'answered', how],
      { encoding: 'utf8', env, timeout: 15000 }, (e, _o, se) => done(e ? { ok: false, why: String(se || e.message).trim() || 'the relay failed' } : { ok: true }));
    c.stdin.on('error', () => {});
    c.stdin.end(text);
  });
  auditAppend({ ts: now(), ...row, project: t.address, subject: t.session, result: out.ok ? 'delivered' : 'not delivered',
                output: out.ok ? `${Array.from(text).length} chars to ${t.sock}/${t.sess}` : out.why.slice(0, 300) });
  if (!out.ok) {
    log(`pair: an answer from ${pair.label} for ${t.sock}/${t.sess} was not delivered: ${out.why}`);
    return send(res, 422, { ok: false, text: `the answer was not delivered here: ${out.why}` });
  }
  return send(res, 200, { ok: true, text: `delivered to ${t.sock.replace(/^cf-/, '')}/${t.sess}` });
}

// THE OTHER HALF OF `fleet-serve pair`: the host that printed the code receives the joiner's
// half of the credential and answers with its own. Unauthenticated like /api/auth/register,
// and gated the same way: a window opened from this host's terminal AND the code it printed.
async function pairAccept(req, res, body, ip) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
  if (!req.socket.encrypted && !['127.0.0.1', '::1'].includes(ip))
    return send(res, 403, { ok: false, text: 'pairing over plain http is refused except on loopback — pair with this host\'s https origin' });
  let v;
  try { v = P.loadPeers(PEERS, { force: true }); } catch (e) { return send(res, 500, { ok: false, text: e.message }); }
  if (!v.open || !(v.open.exp > now()))
    return send(res, 403, { ok: false, text: 'no pairing is open here. On this host: fleet-serve pair — it prints a one-time code' });
  if (typeof body.code !== 'string' || !sameSecret(sha256(normCode(body.code)), v.open.code_sha256))
    return send(res, 403, { ok: false, text: 'wrong or missing pairing code' });
  const bad = !/^[A-Za-z0-9_-]{16,64}$/.test(String(body.id || '')) ? "'id' is not a pairing id"
    : !P.LABEL_OK.test(String(body.label || '')) ? "'label' must be 1-24 letters, digits, space, dot, dash or underscore"
    : (typeof body.secret !== 'string' || body.secret.length < 32 || body.secret.length > 128) ? "'secret' is missing or the wrong size"
    : P.urlProblem(body.url);
  if (bad) return send(res, 400, { ok: false, text: bad });
  const url = P.originOf(body.url);
  const dup = v.peers.find(x => x.id === body.id || x.url === url);
  if (dup) return send(res, 409, { ok: false, text: `already paired with ${dup.label} (${dup.url}) — unpair it first: fleet-serve unpair ${dup.key}` });
  const key = P.keyFor(body.label, new Set(v.peers.map(x => x.key)));
  const mine = P.rand(32);
  v.peers.push({ id: body.id, key, label: body.label, url, out: body.secret, in: mine, created: now() });
  v.open = null;
  P.savePeers(PEERS, v);
  markPeer(v.peers[v.peers.length - 1], true);
  auditAppend({ ts: now(), client: `${body.label}/cli`, ip, verb: 'pair', subject: key, result: 'ran',
                output: `paired with '${body.label}' at ${url}; its projects appear here as <name>@${key}` });
  log(`paired with '${body.label}' at ${url} (key ${key}) from ${ip}`);
  return send(res, 200, { ok: true, label: P.selfLabel(v), secret: mine });
}

// UNPAIR: tell the other side if it answers, and forget it here whether or not it does — a
// pairing the owner revoked must not survive because the other machine was asleep.
export async function unpairPeer(peer, who, ip) {
  let told = false, why = '', r;
  try { r = await P.peerRequest(peer, { method: 'POST', pathq: '/api/pair/revoke', body: {}, onBehalf: who.replace(/^.*\//, '') || 'host', timeout: 4000 }); }
  catch (e) { r = { status: 0, error: e.message }; }
  if (r.status === 200) told = true;
  else if (unpairedThere(r)) { told = true; why = 'it had already forgotten this host'; }
  else why = r.error || (r.json && r.json.text) || `HTTP ${r.status}`;
  const v = P.loadPeers(PEERS, { force: true });
  v.peers = v.peers.filter(x => x.id !== peer.id);
  P.savePeers(PEERS, v);
  peerForgotten(peer);
  auditAppend({ ts: now(), client: who, ip, verb: 'unpair', subject: peer.key, result: 'ran',
                output: `unpaired '${peer.label}' here; ${told ? 'and there' : `NOT there (${why}) — it will refuse this host's signature anyway, since the credential is gone from this side`}` });
  return { told, why };
}

// What the HOME host does with a request that names a peer's project: refuse it here when
// it is out of scope (so the refusal is immediate and says why), or forward it signed.
async function proxyRemote(req, res, p, url, body, ip) {
  const named = url.searchParams.get('project') ?? (p === '/api/verb' ? (body?.args?.project ?? (TOOLS_ALLOWED[body?.tool]?.noProject ? body?.args?.name : undefined))
    : (p === '/api/attach' || p.startsWith('/api/term')) ? body?.project : undefined);
  const addr = P.splitAddr(named || '');
  if (!addr) return false;
  const login = p === '/api/verb' && ['fleet_login_finish', 'fleet_account_login_finish'].includes(body?.tool);
  if (login) {
    const a = headerAssertion(req, loadConfig(), 'finish login');
    if (a?.why === 'purpose') { send(res, 400, purposeRefusal(a)); return true; }
    if (!a || a.error) { send(res, 401, { ok: false, needs: 'passkey', text: 'finishing a login needs a fresh passkey assertion' }); return true; }
  }
  const v = peers();
  const peer = v.peers.find(x => x.key === addr.key);
  if (!peer) { send(res, 404, { ok: false, text: `'${addr.key}' is not a host paired with this one (fleet-serve pairs lists them)` }); return true; }
  // 400, NOT 403, for everything refused below. web/api.js reads a 401 or a 403 on a read or
  // a verb as "this session is dead" and locks the app — a refusal about WHERE a project is
  // must not log the owner out of the machine he is on. (The terminal's 403 above is read by
  // its own caller, which tells a refusal from a dead session.)
  if (!pairAllows(req.method, p, body)) {
    const what = p === '/api/verb' ? String(body.tool || 'that') : p === '/api/attach' ? 'a photo' : `${req.method} ${p}`;
    const pk = p === '/api/verb' && TOOLS_ALLOWED[body.tool]?.passkey ? ' (it needs a passkey, and a passkey only works on the host it was made on)' : '';
    send(res, 400, { ok: false, remote: true, text: `${what} does not cross to ${peer.label}${pk} — what crosses: ${PAIR_SCOPE_WORDS}. Do it from ${peer.label}'s own app` });
    return true;
  }
  let pathq = p, out = null;
  if (req.method === 'GET') { const q = new URLSearchParams(url.searchParams); q.set('project', addr.project); pathq = `${p}?${q}`; }
  // A PHOTO GOES TO THE MACHINE WHOSE SESSION WILL READ IT. The same body, with the bare
  // name; the remote runs the whole local attach on it (its projects file, the session-name
  // rule, the sniffing, the SVG refusal, the O_EXCL write, the path check) and answers with
  // ITS path, which is passed back untouched — the send that follows goes to the same
  // machine, so that path is the one that names the file where it will be read.
  else if (p === '/api/attach' || p === '/api/term/open') out = { ...body, project: addr.project };
  else out = { ...body, args: { ...(body.args || {}), project: addr.project } };
  const headers = req.headers['if-none-match'] ? { 'if-none-match': String(req.headers['if-none-match']) } : {};
  const r = await callPeer(peer, { method: req.method, pathq, body: out, onBehalf: req.client.local ? 'localhost' : req.client.id, headers,
                                   timeout: p === '/api/verb' ? 15 * 60 * 1000
                                     : p === '/api/attach' ? attachForwardTimeout(String(body.data || '').length) : 15000 });
  if (p === '/api/verb') {
    const args = login ? { project: addr.project, id: out.args.id } : Object.fromEntries(Object.entries(out.args).map(([k, x]) => [k, typeof x === 'string' ? x.slice(0, 500) : x]));
    auditAppend({ ts: now(), client: req.client.id, ip, verb: body.tool, project: named, subject: args.session || named,
                  ...(login ? { confirmed: req.localTrust ? 'local' : 'passkey:finish login' } : {}),
                  via: 'proxy', host: peer.label, args: { ...args, project: named },
                  result: !r.status ? 'unreachable' : r.status < 400 ? 'ran' : 'refused',
                  output: String((r.json && r.json.text) || r.error || '').slice(0, 500) });
  }
  // ...and the photo, the same way: this host records that it forwarded one and where, the
  // remote that it stored it. Never the bytes, never more of the path than the remote said.
  if (p === '/api/attach')
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'attach', project: named, subject: String(body.session || '').slice(0, 64),
                  via: 'proxy', host: peer.label,
                  result: !r.status ? 'unreachable' : r.status < 400 ? 'ran' : 'refused',
                  output: String((r.json && (r.json.ok ? r.json.path : r.json.text)) || r.error || '').slice(0, 500) });
  if (!r.status) {
    send(res, 502, noAnswer(peer, r));
    return true;
  }
  if (unpairedThere(r)) {
    send(res, 502, { ok: false, host: peer.label, text: `${peer.label} no longer accepts this host's pairing (${r.json.text}). Unpair it here: fleet-serve unpair ${peer.key}` });
    return true;
  }
  // ...and the same rule for the remote's own 401/403, whatever caused it: it is about this
  // host's standing there, never about the phone's session here, so it must not arrive as
  // the status that makes the phone throw its token away.
  if (r.status === 401 || r.status === 403) {
    send(res, 502, { ok: false, host: peer.label, text: `${peer.label} refused it: ${String((r.json && (r.json.text || r.json.error)) || `HTTP ${r.status}`).slice(0, 300)}` });
    return true;
  }
  if (r.status === 304) { res.writeHead(304, { ...(r.headers.etag ? { ETag: r.headers.etag } : {}), 'cache-control': 'no-store' }); res.end(); return true; }
  let j = r.json;
  // The payload says which project it is about; on this side that is the ADDRESS, so a
  // screen that keys anything off it keys off the same string it asked with.
  if (j && typeof j === 'object' && !Array.isArray(j)) {
    j = { ...j, host: peer.label, host_key: peer.key };
    if (j.project === addr.project) j.project = named;
  }
  if (p === '/api/term/open' && r.status === 200 && j?.ticket) {
    for (const [k, v] of tickets) if (v.exp <= now()) tickets.delete(k);
    const ticket = rand(32);
    tickets.set(sha256(ticket), { client: req.client.id, ...ticketCaller(req), rp_id: scopeOf(loadConfig(), req.ls).rp_id,
      remote: { peer: peer.id, ticket: j.ticket, onBehalf: req.client.local ? 'localhost' : req.client.id }, exp: now() + TERM_TICKET_TTL });
    j.ticket = ticket;
  }
  send(res, r.status, j ?? { ok: false, text: String(r.text || '').slice(0, 300) }, r.headers.etag ? { ETag: r.headers.etag } : {});
  return true;
}

function voiceText(res, status, text, lang = 'en') {
  return send(res, status, { text: voice.redact(text), lang });
}

// ── SIGN-IN CODES THAT COME BY TEXT (docs/ghosts/browser.md §7, lib/otp-sms.mjs) ──────────────
// THE IPHONE'S DOOR. A Shortcuts automation on the owner's phone posts each text it gets here with
// a gfsms_ bearer (made with the `sms-token` verb, shown once, kept as a sha256). The bearer opens
// this route and no other, and is checked before the passkey gate, which would read it as a dead
// session. A missing, wrong or revoked bearer is a bare 401: it says nothing about why. A text is
// kept in lib/otp-sms.mjs's memory and nowhere else: the request log has the path and the status,
// the audit row says that a text arrived and through which door, and neither has the text, the
// sender or a code. The answer is `{ ok: true }` whatever the text held, so the door tells nobody
// what it found. The body is JSON `{ text, from? }` or the text itself; it is read up to
// SMS_BODY_CAP and the text cut to otp-sms's MAX_TEXT. Not through the relay (RELAY_REFUSED): its
// bearer is not a passkey session's.
const SMS_BODY_CAP = 16 * 1024;
async function smsDoor(req, res, ip, bearer) {
  const shut = (status) => { try { req.resume(); } catch {} return send(res, status, { ok: false }); };
  if (req.method !== 'POST') return shut(405);
  if (req.headers['x-fleet-pair'] !== undefined || req.headers['x-fleet-on-behalf'] !== undefined) return shut(401);
  const door = connect.checkSmsToken(bearer);
  if (!door) return shut(401);
  let raw;
  try { raw = await readBody(req, SMS_BODY_CAP, { raw: true }); }
  catch (e) { return shut(e.tooBig ? 413 : 400); }
  const s = raw.toString('utf8'), ct = String(req.headers['content-type'] || '').toLowerCase();
  let text = s, from = '';
  if (ct.includes('json') || (!ct && /^\s*\{/.test(s))) {
    let j;
    try { j = JSON.parse(s); } catch { return shut(400); }
    text = typeof j?.text === 'string' ? j.text : '';
    from = typeof j?.from === 'string' ? j.from : '';
  }
  const kept = SMS.receive({ text, from });
  auditAppend({ ts: now(), client: `sms:${door.id}`, ip, verb: 'sms_text', subject: door.id, result: 'ran',
                output: kept ? 'a text arrived for sign-in codes' : 'an empty text arrived and was not kept' });
  return send(res, 200, { ok: true });
}
// THE TAKE, ACROSS THE PAIRING (PAIR_POSTS). Only a paired machine's signed request is answered: a
// phone, the desk and a connected app have no business taking a code out of this inbox, since the
// only reader of a code is the fill on the machine the ghost runs on. The answer is the code or
// null, and the code is gone from here once it is handed over.
async function signInCodeTake(req, res, body, ip) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
  const pair = req.client?.pair;
  if (!pair) {
    auditAppend({ ts: now(), client: req.client?.id || '-', ip, verb: 'sign_in_code_take', subject: '-', result: 'refused', output: 'only a paired machine takes a sign-in code from here' });
    return send(res, 403, { ok: false, text: 'only a paired machine takes a sign-in code from here' });
  }
  const since = Number(body?.since);
  if (!Number.isFinite(since) || since <= 0) return send(res, 400, { ok: false, text: 'since is a moment in milliseconds' });
  const code = await SMS.takeHere({ since, from: typeof body?.from === 'string' ? body.from : '', pattern: typeof body?.pattern === 'string' ? body.pattern : '' });
  auditAppend({ ts: now(), client: req.client.id, ip, verb: 'sign_in_code_take', subject: '-', via: 'pair', origin_host: pair.label, origin_client: req.client.onBehalf,
                result: 'ran', output: code ? 'a code that came by text was handed over' : 'no code by text here' });
  return send(res, 200, { ok: true, code: code || null });
}
// smsCode's other half (lib/otp-sms.mjs): each paired machine asked in turn, the first code wins. A
// machine that just failed is skipped for a few seconds (callPeer's fan), so a three-second poll
// does not wait out a sleeping laptop's timeout every time round.
const SMS_ON_BEHALF = 'sign-in-codes';
SMS.configure({
  askPeers: async ({ since, from, pattern }) => {
    for (const peer of peers().peers) {
      const r = await callPeer(peer, { method: 'POST', pathq: '/api/sign-in-codes/take', onBehalf: SMS_ON_BEHALF, timeout: 8000,
        body: { since, ...(from ? { from } : {}), ...(pattern ? { pattern } : {}) } }, { fan: true });
      if (r.status === 200 && r.json?.ok && typeof r.json.code === 'string' && r.json.code) return r.json.code;
    }
    return '';
  },
});

async function voiceRequest(req, res, url, ip, bearer) {
  if (req.method !== 'POST') return voiceText(res, 405, 'POST only.');
  let body, token = bearer;
  if (req.headers['x-fleet-pair'] !== undefined) {
    const pa = await pairAuth(req, res, '/api/voice/ask', url, ip);
    if (!pa) return;
    body = pa.body;
    token = body.voice_bearer;
    if (url.searchParams.has('host')) return voiceText(res, 403, 'A voice request crosses only one pairing.');
  } else {
    if (req.headers['x-fleet-on-behalf'] !== undefined) return voiceText(res, 403, 'Unsigned identity header.');
    if (!/^gfvoice_[A-Za-z0-9_-]{43}$/.test(token)) return voiceText(res, 401, 'Missing or invalid device token.');
    if (!url.searchParams.get('host') && !voice.checkToken(token)) return voiceText(res, 401, 'Missing or invalid device token.');
    try { body = await readBody(req, 16384); }
    catch { req.resume(); return voiceText(res, 400, 'Expected a small JSON request.'); }
    const host = url.searchParams.get('host');
    if (host) {
      const peer = peers().peers.find(p => p.key === host);
      if (!peer) return voiceText(res, 404, 'Unknown paired host.');
      // Like phone sign-in, the pairing authenticates the hop. The bearer is in
      // the signed body so it cannot be substituted independently of the text.
      // No audit args, command argv, disk file or error includes this envelope.
      const r = await P.peerRequest(peer, { method: 'POST', pathq: '/api/voice/ask',
        body: { text: body?.text, lang: body?.lang, voice_bearer: token }, onBehalf: 'voice', timeout: 50000 });
      return voiceText(res, r.status || 502, r.status ? (r.json?.text || 'The turn host refused the request.') : 'Could not reach the turn host; check Telegram before trying again.', r.json?.lang || 'en');
    }
  }
  // Read hashes afresh on EVERY request, on the machine where the turn runs.
  if (!voice.checkToken(token)) return voiceText(res, 401, 'Missing or invalid device token.');
  if (!body || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 8000) return voiceText(res, 400, 'Expected text of 1 to 8000 characters.');
  if (body.lang !== undefined && !['es', 'en'].includes(body.lang)) return voiceText(res, 400, 'Language must be es or en.');
  if (req.client?.pair) {
    const link = voice.settings().link;
    const target = projects().find(p => p.sock === link?.project || p.name === link?.project);
    if (!target || !peerScope(req).sees(target)) return voiceText(res, 404, 'The linked project is unavailable to this pairing.');
  }
  const pid = Number(voice.read(path.join(voice.telegramDir(), 'daemon.pid'), 0));
  try { if (!(pid > 1)) throw new Error(); process.kill(pid, 0); }
  catch { return voiceText(res, 503, 'The Telegram bridge is not running.'); }
  const lang = body.lang || voice.guessLang(body.text);
  const deadline = Date.now() + voice.deadlineMs();
  // Even a token accidentally pasted as dictation must never enter the turn.
  const id = voice.enqueue(voice.redact(body.text), lang, deadline);
  const disconnected = () => { if (!res.writableEnded) voice.defer(id, lang); };
  res.on('close', disconnected);
  try {
    let result;
    while (!(result = voice.decision(id))) {
      if (Date.now() >= deadline) { result = voice.defer(id, lang); break; }
      await new Promise(r => setTimeout(r, Math.min(25, Math.max(1, deadline - Date.now()))));
    }
    if (!res.destroyed) return voiceText(res, 200, result.text, result.lang);
  } finally { res.off('close', disconnected); }
}

// ── CONNECTED APPS (docs/CONNECT.md, lib/connect-auth.mjs) ───────────────────
// A phone app the owner registered (`fleet-connect client add`) signs in once through
// GET /connect — this server's passkey, then one of his sessions, then consent — and holds a
// gfapp_ bearer after that. Each control answers its own question:
//
//   THE REGISTRATION   may this app be sent a code at all, and to exactly which URI. Read on
//                      the agent's host: a client registered only on a paired machine can only
//                      ever reach that machine's sessions, because its scope (the folders it
//                      may read, the MCP servers it may call) is that machine's config
//   THE PASSKEY        is this the owner, before any session is listed. The same gate as the
//                      app: /api/auth/assert mints the session the picker and the grant need
//   THE CODE           one redemption, two minutes, bound to the client, the exact redirect,
//                      the PKCE challenge and the session picked (lib/connect-auth.mjs)
//   THE BEARER         checked on the machine where the agent runs, on every call, from the
//                      file — so a revoke on that machine lands on the next request. A host
//                      that forwards (/host/<key>/api/connect/…) relays it inside a signed
//                      body and never looks it up, and the hop crosses one pairing only
//   THE SCOPE          copied into the token at consent; what a turn may use is enforced by
//                      the turn's own guard (hooks), not here
//
// The app treats base_url as opaque (contract §0). This server makes it `<origin>` for a
// session here and `<origin>/host/<peer key>` for one on a paired machine, never ending in
// '/' (connect.baseUrl); the prefix is stripped in requestHandler and the rest forwarded.
//
// An app that appends to a base ending in '/' anyway sends `<prefix>//api/connect/…`, and
// `new URL` reads a leading '//' as an AUTHORITY: '//api/connect/agent' parses to host 'api'
// and path '/connect/agent', a 404 from the static files with nothing to say why. So the
// junction is folded back to one slash before anything parses the request line, the
// /host/<key> prefix included, and nothing after that can route the two spellings apart.
// Only the junction, and only before the app's own routes and its sign-in page: every other
// path on this server is served as written.
const CONNECT_SLASHES = /^(\/host\/[a-z0-9][a-z0-9-]{0,23})?\/{2,}(api\/connect\/|connect(?=[?#]|$))/;
const CONNECT_APP = /^\/api\/connect\/(?:token|agent|turns|turns\/[A-Za-z0-9_-]{1,64}|mcp-auth|attachments|hear|audio\/[A-Za-z0-9_-]{1,64})$/;
const CONNECT_VIA = /^\/host\/([a-z0-9][a-z0-9-]{0,23})(\/api\/connect\/.*)$/;
const CONNECT_BODY_CAP = 32 * 1024;            // 4000 chars of text and 8 KB of context, with room
// The forwarded hop outlasts the longest call the app makes: a 25 s long-poll on a turn, plus
// the turn host's own work before it starts waiting.
const CONNECT_HOP_TIMEOUT = 40000;
const CONNECT_ON_BEHALF = 'connect';
// A PHOTO AND A VOICE NOTE ARE THE TWO BIG APP BODIES (§4): a photo is JSON under the cap
// /api/attach has always had, a voice note is the WAV itself under ten minutes of 16 kHz mono
// (lib/connect-media.mjs HEAR_BODY_CAP, about 19.2 MB). Every other app route keeps the 32 KB
// above. Read by route, on the agent's machine and on a box alike, and a box checks the photo's
// decoded size and the note's length too before it forwards anything (lib/connect-media.mjs, the
// one set of checks for both).
const CONNECT_PHOTO_PATH = '/api/connect/attachments';
const CONNECT_HEAR_PATH = '/api/connect/hear';
// The signed hop that carries one: the photo's JSON, and the envelope.
const CONNECT_HOP_BODY_CAP = ATTACH_BODY_CAP + 64 * 1024;
// ...and the note's, which is the one hop bigger than a photo's: ten minutes of WAV is 19.2 MB, and
// 25.6 MB as the base64 the signed JSON carries. The box asks for it by name (`?for=hear`, inside
// the signed path), and the agent's machine holds a hop that asked for it to the note's route
// alone, so the bigger cap carries nothing else: every other hop keeps the photo's, and every
// other signed request the 1 MB it always had.
const CONNECT_HEAR_HOP = 'hear';
const CONNECT_HEAR_HOP_CAP = Math.ceil(media.HEAR_BODY_CAP / 3) * 4 + 64 * 1024;
function connectReadBody(req, p) {
  if (p === CONNECT_HEAR_PATH) return readBody(req, media.HEAR_BODY_CAP, { raw: true });
  return readBody(req, p === CONNECT_PHOTO_PATH ? ATTACH_BODY_CAP : CONNECT_BODY_CAP);
}
// THE TIME A BOX GIVES THE HOP. A turn's is the 40 s above. A photo's grows with it as
// /api/attach's does, and never drops below the 40 s; a voice note's is its transfer plus the
// time whisper is given for it (lib/jarvis.mjs hearTimeout), so a long note is not cut off at
// 40 s while the agent's machine is still hearing it. That is a ceiling, not an expectation: ten
// minutes of speech was heard in 15 s on the machine this was measured on, and at the 600 s cap
// the ceiling is about 13 minutes (2 min of transfer at 256 KB/s, and whisper's own 11).
export function connectForwardTimeout(pathname, body) {
  if (pathname === CONNECT_PHOTO_PATH) return Math.max(CONNECT_HOP_TIMEOUT, attachForwardTimeout(String(body?.data || '').length));
  if (pathname === CONNECT_HEAR_PATH && Buffer.isBuffer(body)) return attachForwardTimeout(Math.ceil(body.length / 3) * 4) + jarvis.hearTimeout(body);
  return CONNECT_HOP_TIMEOUT;
}
// The refusal for a body over its route's cap: the cap, in words and in limit_bytes.
function connectTooBig(p, e) {
  if (p === CONNECT_HEAR_PATH) return appFail(413, 'too_large', `a voice note is at most ${media.HEAR_MAX_S} s of 16 kHz mono 16-bit PCM (${e.cap} bytes of WAV)`, { limit_bytes: e.cap });
  return appFail(413, 'too_large', `the body is over ${e.cap} bytes (${e.cap >= 1048576 ? `${Math.round(e.cap / 1048576)} MB` : `${Math.round(e.cap / 1024)} KB`})`, { limit_bytes: e.cap });
}

const appSend = (res, r) => {
  if (r.status === 204) { res.writeHead(204, { 'cache-control': 'no-store' }); res.end(); return; }
  // Bytes, not JSON: a voice turn's clip (GET /api/connect/audio/:id), whole or as a range.
  if (r.binary) { res.writeHead(r.status, { ...r.binary.headers, 'content-length': r.binary.buf.length }); res.end(r.binary.buf); return; }
  const ra = r.json?.error?.retry_after_ms;
  send(res, r.status, r.json, ra ? { 'Retry-After': String(Math.ceil(ra / 1000)) } : {});
};
const appFail = (status, code, message, opts) => ({ status, json: connect.appError(code, message, opts) });

// The turn handlers are connect-turns' (lib/connect-turns.mjs), keyed by "METHOD /path" with
// `:id` for a turn id. Until that module exists the turn routes answer 501, after the bearer
// has been checked like every other app route.
let turnHandlers;
async function connectTurnHandlers() {
  if (turnHandlers !== undefined) return turnHandlers;
  // The dispatcher answers a re-auth step's sign-in prompt when the owner allowed it (§11), and
  // each answer is a row in this host's audit chain, written by the one writer it has.
  try { const m = await import('../lib/connect-turns.mjs'); m.setAudit?.((row) => auditAppend(row)); turnHandlers = m.handlers || null; }
  catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') log(`connect: lib/connect-turns.mjs failed to load: ${e.message}`); turnHandlers = null; }
  return turnHandlers;
}

// The sessions this host offers an app: the owner's personal profiles only, never the work
// profile; the projects the phone is shown (Jarvis off hides its own); and, for a paired host
// asking, only the projects shared with it. As the grid draws them, leads included and marked
// — the page hides them until "show all" is on.
async function connectSessions(scope = null) {
  const list = shownToPhone().filter(t => !connect.isWorkProfile(t.profile) && (!scope || scope.sees(t)));
  const rows = [];
  await Promise.all(list.map(async (t) => {
    let g; try { g = await gridJson(t); } catch { return; }
    if (!g || g.error || !g.json) return;
    for (const card of g.json.cards || []) {
      if (!card.name || card.exited) continue;
      rows.push({ sock: t.sock, session: card.name, project: t.name, profile: t.profile, lead: !!card.lead,
                  state: connect.agentState(card), color: connect.shipColor(card) });
    }
  }));
  return rows.sort((a, b) => a.project.localeCompare(b.project) || Number(b.lead) - Number(a.lead) || a.session.localeCompare(b.session));
}
const agentOf = (s) => ({ id: `${s.sock}/${s.session}`, name: s.session, project: s.project, color: s.color });

// What this host says about connected apps, to itself or to a paired host: the clients
// (never their read roots — the consent words only), the tokens (never a hash), and on request
// the sessions an app could be connected to.
async function connectRegistry({ sessions = false, scope = null } = {}) {
  const visible = (sock) => { const t = projects().find(x => x.sock === sock); return !!t && (!scope || scope.sees(t)); };
  return { ok: true,
    clients: connect.clients().map(c => ({ id: c.id, name: c.name, redirect: c.redirect, ...(c.setup ? { setup: c.setup } : {}), consent: connect.scopeSummary(c.scope) })),
    tokens: connect.listTokens().filter(t => visible(t.agent.sock)).map(t => ({ ...t, agent: { ...t.agent, project: projects().find(x => x.sock === t.agent.sock)?.name || t.agent.sock } })),
    // The doors for texts (lib/otp-sms.mjs): no agent and no scope, only when made and last used.
    sms: connect.listSmsTokens(),
    ...(sessions ? { sessions: await connectSessions(scope) } : {}) };
}

// Every host's registry: this one's, then each paired host's, asked at the same moment. A
// paired host's own request never fans out again.
async function connectHosts(req, { sessions = false } = {}) {
  const v = peers();
  const out = [{ key: '', label: P.selfLabel(v), reg: await connectRegistry({ sessions }) }];
  if (!v.peers.length || req.client?.pair) return out;
  const onBehalf = req.client && !req.client.local && P.CLIENT_OK.test(req.client.id) ? req.client.id : CONNECT_ON_BEHALF;
  const got = await Promise.all(v.peers.map(async (peer) => ({ peer,
    r: await callPeer(peer, { pathq: `/api/connect/registry${sessions ? '?sessions=1' : ''}`, onBehalf, timeout: 8000 }, { fan: true }) })));
  for (const { peer, r } of got)
    out.push({ key: peer.key, label: peer.label, offline: !r.status, reg: r.status === 200 && r.json?.ok && Array.isArray(r.json.clients) ? r.json : null });
  return out;
}
const regClient = (h, id, redirect) => (h.reg?.clients || []).find(c => c.id === id && c.redirect === redirect) || null;

// THE ANSWER TO "MAY THIS CLIENT BE SENT TO THIS REDIRECT", for the page and for the grant.
// `{ hosts }` that hold an exact match, or `{ problem }` in words that never repeat the
// redirect back as a link.
async function connectMatch(req, q, opts = {}) {
  const problem = connect.authorizeProblem(q);
  if (problem) return { problem };
  const id = q.get('client_id'), redirect = q.get('redirect_uri');
  const hosts = await connectHosts(req, opts);
  const hits = hosts.filter(h => regClient(h, id, redirect));
  if (hits.length) return { hosts: hits, all: hosts, id, redirect, name: regClient(hits[0], id, redirect).name };
  const known = hosts.some(h => (h.reg?.clients || []).some(c => c.id === id));
  const down = hosts.filter(h => h.offline).map(h => h.label);
  return { problem: known ? `that redirect is not the one registered for '${id}'`
    : `no app '${id}' is registered${down.length ? ` here, and ${down.join(', ')} did not answer` : ''}` };
}

// GET /connect: the page, or an error page. Never a redirect from here — the page's own script
// asks /api/connect/check again before it shows anything, because a page served from a cache
// would otherwise carry an old answer.
const escHtml = (s) => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
async function connectPage(req, res, url, ip) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET' }).end(); return; }
  if (!rateOk('read', ip, res)) { res.writeHead(429, { 'content-type': 'text/plain' }).end('rate limited\n'); return; }
  const m = await connectMatch({ client: null }, url.searchParams);
  if (m.problem) {
    log(`connect: refused a /connect page from ${ip}: ${m.problem}`);
    const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
      `<meta name="color-scheme" content="dark"><title>ghostfleet · connect</title><style>html,body{background:#0b0d10;color-scheme:dark;margin:0;height:100%}</style>` +
      `<link rel="stylesheet" href="./fonts/fonts.css"><link rel="stylesheet" href="./phone.css"></head>` +
      `<body class="connect-page"><main class="connect auth"><section class="auth-card connect-error" role="alert"><h1>This app cannot connect</h1>` +
      `<p>${escHtml(m.problem)}.</p><p class="muted small">Nothing was sent back to the app. Register it on the machine its agent runs on: <code>fleet-connect client add</code>.</p></section></main></body></html>`;
    res.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  res.setHeader('cache-control', 'no-store');
  return serveStatic(req, res, '/connect.html');
}

// Minting, on the agent's host only: the registration HERE must hold the same exact redirect,
// and the session must be one this host offers (to this pairing, when a paired host asks).
async function connectMint({ client, redirect, agent }, { scope = null, who, ip } = {}) {
  const c = connect.client(client);
  if (!c || c.redirect !== redirect) return appFail(400, 'invalid_grant', `client '${client}' is not registered on this host with that redirect`);
  const s = (await connectSessions(scope)).find(x => x.sock === agent?.sock && x.session === agent?.session);
  if (!s) return appFail(400, 'invalid_grant', 'that session is not one this host offers to a connected app');
  const m = connect.mintToken({ client: c.id, agent: { sock: s.sock, session: s.session, profile: s.profile } });
  auditAppend({ ts: now(), client: who, ip, verb: 'connect_token', project: s.project, subject: `${c.id}:${s.session}`, result: 'ran',
                output: `token ${m.id} for '${c.id}' to ${s.project}/${s.session}` });
  return { status: 200, json: { ok: true, access_token: m.token, token_id: m.id, agent: agentOf(s), scope: connect.scopeSummary(m.scope) } };
}

// POST /api/connect/token: the code, redeemed where it was issued; the token, minted where
// the agent runs. On a paired host that is one signed POST; this host never holds the token.
async function connectExchange(body, { origin, ip }) {
  if (body?.grant_type !== 'authorization_code') return appFail(400, 'bad_request', "grant_type must be 'authorization_code'");
  const r = connect.redeemCode({ code: body.code, client: body.client_id, redirect: body.redirect_uri, verifier: body.code_verifier });
  if (r.error) { log(`connect: token exchange refused from ${ip}: ${r.why}`); return appFail(400, 'invalid_grant', r.why); }
  const a = r.agent;
  let minted, base = connect.baseUrl(origin);
  if (!a.host) minted = await connectMint({ client: r.client, redirect: r.redirect, agent: a }, { who: `connect/${r.client}`, ip });
  else {
    const peer = peers().peers.find(x => x.key === a.host);
    if (!peer) return appFail(400, 'invalid_grant', 'the host that session lives on is no longer paired with this one');
    const pr = await callPeer(peer, { method: 'POST', pathq: '/api/connect/mint', onBehalf: CONNECT_ON_BEHALF, timeout: 15000,
                                      body: { client: r.client, redirect: r.redirect, agent: { sock: a.sock, session: a.session } } });
    if (!pr.status) return appFail(503, 'agent_offline', `${peer.label} did not answer (${pr.error}); connect again`, { retryable: true, retry_after_ms: 5000 });
    minted = { status: pr.status, json: pr.json };
    base = connect.baseUrl(origin, peer.key);
    auditAppend({ ts: now(), client: `connect/${r.client}`, ip, verb: 'connect_token', subject: `${r.client}:${a.session}`, via: 'proxy', host: peer.label,
                  result: pr.status === 200 ? 'ran' : 'refused', output: pr.status === 200 ? `minted on ${peer.label}` : String(pr.json?.error?.message || pr.status).slice(0, 300) });
  }
  if (minted.status !== 200 || !connect.TOKEN_RE.test(String(minted.json?.access_token || '')))
    return minted.json?.error ? minted : appFail(400, 'invalid_grant', 'the agent\'s host refused to issue a token');
  const j = minted.json;
  return { status: 200, json: { access_token: j.access_token, token_type: 'Bearer', base_url: base, agent: j.agent, scope: j.scope, expires_at: null } };
}

// GET /api/connect/agent, on the agent's host.
async function connectAgent(token, t) {
  let g; try { g = await gridJson(t); } catch (e) { g = { error: e.message }; }
  if (!g || g.error || !g.json) return appFail(503, 'agent_offline', `the fleet for ${t.name} cannot be read right now`, { retryable: true, retry_after_ms: 5000 });
  const card = (g.json.cards || []).find(x => x.name === token.agent.session && !x.exited);
  if (!card) return appFail(410, 'agent_gone', `${token.agent.session} is no longer a session in ${t.name}; connect again and pick another`);
  const s = { sock: t.sock, session: card.name, project: t.name, color: connect.shipColor(card) };
  return { status: 200, json: { agent: agentOf(s), state: connect.agentState(card), reachable: true } };
}

// Every app route, on the machine where the agent runs. `scope` is the pairing's when a
// paired host forwarded it: a project the owner has since hidden from that pairing is gone,
// through that host, exactly as it is gone from its lists.
const TURN_ROUTES = [
  ['POST', /^\/api\/connect\/turns$/, 'POST /api/connect/turns'],
  ['GET', /^\/api\/connect\/turns$/, 'GET /api/connect/turns'],
  ['GET', /^\/api\/connect\/turns\/([A-Za-z0-9_-]{1,64})$/, 'GET /api/connect/turns/:id'],
  ['POST', /^\/api\/connect\/mcp-auth$/, 'POST /api/connect/mcp-auth'],
];
const MEDIA_ROUTES = [
  ['POST', /^\/api\/connect\/attachments$/, 'attachments'],
  ['POST', /^\/api\/connect\/hear$/, 'hear'],
  ['GET', /^\/api\/connect\/audio\/([A-Za-z0-9_-]{1,64})$/, 'audio'],
];
async function connectLocal({ method, path: p, query, body, bearer, signal, scope = null, origin = '', ip, who, range = '' }) {
  if (p === '/api/connect/token') {
    if (method === 'POST') return connectExchange(body, { origin, ip });
    if (method !== 'DELETE') return appFail(405, 'bad_request', 'POST to exchange a code, DELETE to sign out');
    const t = connect.checkAppToken(bearer);
    if (!t || !connect.revokeBearer(bearer)) return appFail(401, 'auth_revoked', 'that token is not live here');
    auditAppend({ ts: now(), client: who || `connect/${t.client}`, ip, verb: 'connect_revoke', subject: t.id, result: 'ran', output: `the app signed out (${t.client})` });
    return { status: 204, json: null };
  }
  // By method AND path: /api/connect/turns is two routes, and a match on the path alone found
  // the POST and answered every GET of the list with 405.
  const routes = p === '/api/connect/agent' ? [['GET', /^/, 'agent']] : [...MEDIA_ROUTES, ...TURN_ROUTES].filter(([, re]) => re.test(p));
  if (!routes.length) return appFail(404, 'bad_request', `no route ${p}`);
  const route = routes.find(([m]) => m === method);
  if (!route) return appFail(405, 'bad_request', `${p} takes ${routes.map(([m]) => m).join(' or ')}`);
  const token = connect.checkAppToken(bearer);
  if (!token) return appFail(401, 'auth_revoked', 'this token was revoked, has gone unused for 90 days, or was never issued here');
  const t = projects().find(x => x.sock === token.agent.sock);
  if (!t || connect.isWorkProfile(t.profile) || (scope && !scope.sees(t)))
    return appFail(410, 'agent_gone', 'the agent this token talks to is not reachable here any more; connect again');
  if (route[2] === 'agent') return connectAgent(token, t);
  if (route[2] === 'attachments') return connectAttach(token, t, body, { ip, who });
  if (route[2] === 'hear') return connectHear(token, body);
  // A voice turn's clip: this token's own, by id, as lib/connect-media.mjs keeps it (§5).
  if (route[2] === 'audio') return media.serveAudio({ token, id: route[1].exec(p)?.[1], range });
  const fn = (await connectTurnHandlers())?.[route[2]];
  if (typeof fn !== 'function') return appFail(501, 'not_implemented', `${route[2]} is not available on this host yet`);
  const id = route[1].exec(p)?.[1];
  return fn({ method, path: p, params: id ? { id } : {}, query: Object.fromEntries(query), body, token, signal });
}

// POST /api/connect/attachments, after the bearer: lib/attach.mjs's store, into the attachment
// dir of the session this token talks to, under that session's own profile (`t`, the registered
// project), exactly as /api/attach stores the phone's (§4). The app gets an id bound to its
// token, never the path.
function connectAttach(token, t, body, { ip, who }) {
  const r = media.postAttachment({ body, token, profile: t.profile });
  if (r.stored) {
    const { path: out, bytes, from, dropped } = r.stored;
    log(`connect: ${token.agent.session} <- ${Math.round(bytes / 1024)} KB ${path.extname(out).slice(1)} from ${token.client}${dropped ? ` (${dropped} older dropped)` : ''}`);
    // Audited like /api/attach, because it is the same mutation: bytes on the fleet's disk.
    try {
      auditAppend({ ts: now(), client: who || `connect/${token.client}`, ip, verb: 'connect_attach', project: t.name, subject: token.agent.session,
        result: 'ran', output: `${path.basename(out)} ${bytes} bytes from ${from} for ${token.id}${dropped ? `, ${dropped} older dropped` : ''}` });
    } catch {}
  }
  return { status: r.status, json: r.json };
}

// POST /api/connect/hear, after the bearer: heard(), the function behind /api/voice/hear, with
// its queue and its one whisper call. What is the app's alone is the contract around it: the
// format and the ten minutes, one note at a time per token, and the §7 shape. Nothing is kept: the
// WAV is the request body, whisper's temp dir is removed by lib/transcribe.mjs, and the line
// heard() logs has the sizes and the time, never the words. No audit row: it writes nothing.
const connectHearing = new Set();      // token ids with a note being heard
async function connectHear(token, wav) {
  if (!Buffer.isBuffer(wav) || !wav.length) return appFail(400, 'bad_request', 'POST the WAV bytes themselves, Content-Type: audio/wav');
  const bad = media.wavProblem(wav);
  if (bad) return bad;
  if (connectHearing.has(token.id))
    return appFail(429, 'rate_limited', 'one voice note at a time: the last one is still being heard', { retryable: true, retry_after_ms: 2000 });
  connectHearing.add(token.id);
  try {
    const r = await heard(wav);
    if (r.status === 200) return { status: 200, json: { text: r.json.text } };
    if (r.status === 503) return appFail(503, 'no_transcriber', `this machine cannot transcribe: ${r.json.text}`);
    if (r.status === 415) return appFail(415, 'bad_type', r.json.text);
    if (r.status === 400) return appFail(400, 'bad_request', r.json.text);
    // whisper ran and failed (a crash, its timeout). The contract names no code for it; the
    // note was fine and a second try can work, so it reads as the machine being unable to now.
    return appFail(503, 'agent_offline', 'the transcriber on this machine failed on that note; send it again', { retryable: true, retry_after_ms: 5000 });
  } finally { connectHearing.delete(token.id); }
}

// An app's request that reached this host directly: no pairing headers, the bearer its own.
async function connectDirect(req, res, url, ip, bearer) {
  if (req.headers['x-fleet-on-behalf'] !== undefined) {
    log(`connect: refused an unsigned on-behalf header from ${ip}`);
    return appSend(res, appFail(403, 'bad_request', 'an identity header without a pairing signature is refused'));
  }
  const exchange = url.pathname === '/api/connect/token' && req.method === 'POST';
  // The token exchange is the one app route that takes no bearer, so it is held to the auth
  // bucket: only refusals count, as for a passkey assertion.
  if (exchange) {
    if (!rateRoom('auth', ip, res)) return appSend(res, appFail(429, 'rate_limited', 'too many refused exchanges — wait a minute', { retryable: true, retry_after_ms: 60000 }));
    res.on('finish', () => { if (res.statusCode >= 400) rateBucket('auth', ip).b.n++; });
  }
  let body = {};
  if (req.method === 'POST') {
    // A photo or a note is megabytes: a request with no live token is refused before they are read.
    const big = url.pathname === CONNECT_PHOTO_PATH || url.pathname === CONNECT_HEAR_PATH;
    if (big && !connect.checkAppToken(bearer)) {
      try { req.resume(); } catch {}
      return appSend(res, appFail(401, 'auth_revoked', 'this token was revoked, has gone unused for 90 days, or was never issued here'));
    }
    try { body = await connectReadBody(req, url.pathname); }
    catch (e) { try { req.resume(); } catch {} return appSend(res, e.tooBig ? connectTooBig(url.pathname, e) : appFail(400, 'bad_request', 'the body is not JSON')); }
  }
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await connectLocal({ method: req.method, path: url.pathname, query: url.searchParams, body, bearer, signal: ac.signal,
                                 origin: (scopeOf(loadConfig(), req.ls).origins || [])[0] || '', ip, range: String(req.headers.range || '').slice(0, 200) });
  if (!res.writableEnded && !res.destroyed) appSend(res, r);
}

// An app's request under /host/<key>: relayed to that paired host, one signed POST, bearer
// inside the signed body. This host decides nothing about the bearer beyond its shape, which
// no string of another shape could ever pass anywhere.
async function connectVia(req, res, url, ip, key, pathname) {
  const scope = scopeOf(loadConfig(), req.ls);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== undefined && !scope.origins.includes(req.headers.origin))
    return appSend(res, appFail(403, 'bad_request', `origin '${req.headers.origin}' is not configured for this listener`));
  if (!rateOk(req.method === 'GET' ? 'read' : 'write', ip, res))
    return appSend(res, appFail(429, 'rate_limited', 'too many requests from this address', { retryable: true, retry_after_ms: 60000 }));
  if (req.headers['x-fleet-pair'] !== undefined || req.headers['x-fleet-on-behalf'] !== undefined)
    return appSend(res, appFail(403, 'bad_request', 'a forwarded app request carries no identity headers, and is never forwarded twice'));
  if (!CONNECT_APP.test(pathname)) return appSend(res, appFail(404, 'bad_request', `no route ${pathname}`));
  // The code is redeemed where it was issued, which is this host's own /api/connect/token.
  if (pathname === '/api/connect/token' && req.method === 'POST')
    return appSend(res, appFail(400, 'invalid_grant', 'exchange the code at the address that signed you in, not under /host/'));
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!connect.TOKEN_RE.test(bearer)) return appSend(res, appFail(401, 'auth_revoked', 'no app token on the request'));
  const peer = peers().peers.find(x => x.key === key);
  if (!peer) return appSend(res, appFail(410, 'agent_gone', 'the machine this app was connected to is no longer paired here; connect again'));
  let body;
  if (req.method === 'POST') {
    try { body = await connectReadBody(req, pathname); }
    catch (e) { try { req.resume(); } catch {} return appSend(res, e.tooBig ? connectTooBig(pathname, e) : appFail(400, 'bad_request', 'the body is not JSON')); }
  }
  // THE CAPS ARE THE BOX'S TOO: a photo over 6 MB decoded or a note over ten minutes is refused
  // here, before a byte of it crosses to the agent's machine. Its type is that machine's call.
  const timeout = req.method === 'POST' ? connectForwardTimeout(pathname, body) : CONNECT_HOP_TIMEOUT;
  if (req.method === 'POST' && pathname === CONNECT_PHOTO_PATH) {
    const big = media.photoSizeProblem(body);
    if (big) return appSend(res, big);
  } else if (req.method === 'POST' && pathname === CONNECT_HEAR_PATH) {
    const long = media.wavProblem(body, { sizeOnly: true });
    if (long) return appSend(res, long);
    // Carried as base64 inside the signed JSON.
    body = { wav: body.toString('base64') };
  }
  const hearing = req.method === 'POST' && pathname === CONNECT_HEAR_PATH;
  const range = req.method === 'GET' && req.headers.range ? String(req.headers.range).slice(0, 200) : '';
  const r = await callPeer(peer, { method: 'POST', pathq: `/api/connect/hop${hearing ? `?for=${CONNECT_HEAR_HOP}` : ''}`, onBehalf: CONNECT_ON_BEHALF, timeout,
                                   body: { method: req.method, path: pathname, query: url.search.slice(0, 2048), ...(body !== undefined ? { body } : {}), ...(range ? { range } : {}), bearer } });
  if (res.writableEnded || res.destroyed) return;
  if (!r.status) return appSend(res, appFail(503, 'agent_offline', `${peer.label} did not answer (${r.error})`, { retryable: true, retry_after_ms: 5000 }));
  if (r.status === 204) return appSend(res, { status: 204 });
  // A CLIP CROSSES AS BASE64 IN THE SIGNED ANSWER, the way a photo crossed the other way (§6), and
  // leaves here as the bytes, under the status and the headers the agent's machine gave them.
  const bin = r.json?.binary;
  if (bin && typeof bin.data === 'string' && [200, 206, 416].includes(r.status)) {
    const h = bin.headers && typeof bin.headers === 'object' ? bin.headers : {};
    const headers = Object.fromEntries(['content-type', 'content-range', 'accept-ranges', 'cache-control']
      .filter(k => typeof h[k] === 'string').map(k => [k, h[k].slice(0, 200)]));
    return appSend(res, { status: r.status, binary: { buf: Buffer.from(bin.data, 'base64'), headers } });
  }
  // The turn host's own §8 answer goes back as it is. Anything else — its pairing refusal, a
  // 5xx with no envelope — is about the hop, not about the app's token, and must not arrive as
  // a status that makes the app throw its token away.
  if (r.json && (r.json.error?.code || r.status < 300)) return appSend(res, { status: r.status, json: r.json });
  return appSend(res, appFail(503, 'agent_offline', `${peer.label} answered, but not for this app (HTTP ${r.status})`, { retryable: true, retry_after_ms: 10000 }));
}

// The owner's and the pairing's routes, behind the gate (a passkey session, or a signature).
// What the picker says about Allow, so the page can be ready before the tap that needs it.
// `passkey`: Allow takes a passkey touched for it (POST /api/connect/authorize, on local trust once one
// is set up). `enrol`: and this listener can verify none of the passkeys there are, because they all
// belong to another address (a phone's), so this computer has to make its own first, which only its
// owner's terminal can do once a passkey exists (gateWindow): the command that does, to say in words.
function connectPasskey(req, scope) {
  if (!req.localTrust) return {};
  const cfg = loadConfig();
  if (!passkeyEnrolled(cfg)) return {};
  const here = (cfg.clients || []).some(x => !x.revoked && (x.creds || []).some(y => rpOfRow(cfg, y) === scope.rp_id));
  return { passkey: 'connect-app', ...(here ? {} : { enrol: `fleet-serve enroll ${nextDeskId(cfg)}` }) };
}

async function connectRoutes(req, res, p, url, body, ip, c) {
  const pair = !!req.client?.pair;
  const PEER_ONLY = ['/api/connect/registry', '/api/connect/mint', '/api/connect/revoke', '/api/connect/hop', '/api/connect/signin-switch'];
  if (PEER_ONLY.includes(p) !== pair) return send(res, 403, { ok: false, text: pair ? `a paired host may not ask for ${p}` : `${p} is only for a paired host` });
  const who = req.client.id;
  // ...with whether the asking machine may turn a sign-in switch on here (signin-switch below), so
  // its Settings can say so before a tap rather than after one, and the key this machine knows it
  // by, which is what the command that allows it names.
  if (p === '/api/connect/registry' && req.method === 'GET')
    return send(res, 200, { ...await connectRegistry({ sessions: url.searchParams.get('sessions') === '1', scope: peerScope(req) }),
                            pairing: { agents: req.client.pair.agents === true, key: req.client.pair.key } });
  if (p === '/api/connect/mint' && req.method === 'POST')
    return appSend(res, await connectMint(body || {}, { scope: peerScope(req), who, ip }));
  if (p === '/api/connect/revoke' && req.method === 'POST') {
    const rid = String(body?.id || '');
    const ok = connect.isSmsTokenId(rid) ? connect.revokeSmsToken(rid) : connect.revokeToken(rid);
    auditAppend({ ts: now(), client: who, ip, verb: 'connect_revoke', subject: String(body?.id || '-').slice(0, 40), result: ok ? 'ran' : 'refused', output: ok ? 'revoked from a paired host' : 'no such token' });
    return send(res, ok ? 200 : 404, { ok, ...(ok ? {} : { text: 'no such token here' }) });
  }
  // THE SIGN-IN SWITCH, FLIPPED FROM THE PAIRED MACHINE'S SETTINGS (docs/CONNECT.md §11). That
  // machine checked a passkey touched for it before it sent this (the owner's route, above), and
  // says so inside the signed body; this one cannot check it again, since a passkey is bound to the
  // machine it was enrolled on. What this machine decides for itself is whether that pairing may
  // act on it at all: an ON is taken only while this machine's record of the pairing has its
  // agents switch on (`fleet-serve pair --agents on <key>`, run HERE, off by default), the same
  // permission that lets that machine's fleet tools send and spawn here. OFF takes neither, as at
  // the desk. Every answer is a row in this machine's audit chain, saying where the passkey was.
  if (p === '/api/connect/signin-switch' && req.method === 'POST') {
    const id = String(body?.id || ''), peer = req.client.pair;
    if (typeof body?.on !== 'boolean') return send(res, 400, { ok: false, text: 'on is true or false' });
    const row = { ts: now(), client: who, ip, verb: 'connect_signin_switch', subject: id.slice(0, 40),
                  via: 'proxy', origin_host: peer.label, origin_client: req.client.onBehalf || 'host',
                  ...(body.on && body.passkey?.checked === true ? { confirmed: `passkey@${peer.label}` } : {}) };
    if (body.on) {
      const cmd = `fleet-serve pair --agents on ${peer.key}`;
      const why = peer.agents !== true
        ? { needs: 'agents', cmd, text: `turning on a connected app's sign-in switch from '${peer.label}' is not allowed on '${P.selfLabel(peers())}': that pairing may read here, not act. To allow it, run on '${P.selfLabel(peers())}' (that machine): ${cmd}` }
        : body.passkey?.checked !== true ? { needs: 'passkey', text: `an ON from '${peer.label}' says a passkey was touched for it there, and this one did not` } : null;
      if (why) {
        auditAppend({ ...row, result: 'refused', output: why.text });
        return send(res, 403, { ok: false, ...why });
      }
    }
    const r = connect.setSigninSwitch(id, body.on, { by: body.on ? `passkey@${peer.label}/${req.client.onBehalf || 'host'}` : who });
    auditAppend({ ...row, result: r.ok ? 'ran' : 'refused', output: r.ok ? `approving its sign-in prompt is ${body.on ? 'on' : 'off'}, from ${peer.label}` : r.text });
    if (!r.ok) return send(res, r.code === 'one_app' ? 409 : 404, { ok: false, text: r.text, ...(r.other ? { other: r.other } : {}) });
    return send(res, 200, { ok: true, approve_signin: r.approve_signin });
  }
  if (p === '/api/connect/hop' && req.method === 'POST') {
    const e = body || {};
    // ONE HOP: the envelope names an app route on THIS host. A /host/ prefix inside it, or any
    // route that is not an app route, is refused rather than forwarded again.
    if (!['GET', 'POST', 'DELETE'].includes(e.method) || typeof e.path !== 'string' || !CONNECT_APP.test(e.path))
      return appSend(res, appFail(403, 'bad_request', 'a forwarded request names one app route on this host, and is never forwarded again'));
    let q; try { q = new URLSearchParams(typeof e.query === 'string' ? e.query.replace(/^\?/, '') : ''); } catch { q = new URLSearchParams(); }
    // The note-sized cap was read for a hop that asked for it, and it carries a note or nothing.
    const forHear = url.searchParams.get('for') === CONNECT_HEAR_HOP;
    if (forHear && !(e.path === CONNECT_HEAR_PATH && e.method === 'POST'))
      return appSend(res, appFail(400, 'bad_request', 'a hop sized for a voice note carries POST /api/connect/hear and nothing else'));
    // The signed body may be photo-sized (pairAuth); each route's own cap still holds here.
    let inner = e.body ?? {};
    if (e.path === CONNECT_HEAR_PATH && e.method === 'POST') {
      const b64 = typeof inner?.wav === 'string' ? inner.wav : '';
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return appSend(res, appFail(400, 'bad_request', 'a forwarded voice note is base64'));
      if (media.decodedLength(b64) > media.HEAR_BODY_CAP) return appSend(res, connectTooBig(e.path, { cap: media.HEAR_BODY_CAP }));
      inner = Buffer.from(b64, 'base64');
    } else {
      const cap = e.path === CONNECT_PHOTO_PATH ? ATTACH_BODY_CAP : CONNECT_BODY_CAP;
      if (Buffer.byteLength(JSON.stringify(inner)) > cap) return appSend(res, connectTooBig(e.path, { cap }));
    }
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const r = await connectLocal({ method: e.method, path: e.path, query: q, body: inner, bearer: String(e.bearer || ''), signal: ac.signal,
                                   scope: peerScope(req), origin: (c.origins || [])[0] || '', ip, who,
                                   range: typeof e.range === 'string' ? e.range.slice(0, 200) : '' });
    if (res.writableEnded || res.destroyed) return;
    // A clip goes back inside the signed JSON answer; the box turns it into bytes again.
    if (r.binary) return send(res, r.status, { binary: { data: r.binary.buf.toString('base64'), headers: r.binary.headers } });
    appSend(res, r);
    return;
  }
  // THE PICKER. A project's lead runs the whole project, so it is left out unless the page asks
  // for it (`all=1`, the "show project leads" switch): an app that talks to a lead by default
  // would be the wrong default, and a tap that lands on one by accident hands an app the fleet.
  if (p === '/api/connect/authorize' && req.method === 'GET') {
    const m = await connectMatch(req, url.searchParams, { sessions: true });
    if (m.problem) return send(res, 400, { ok: false, text: m.problem });
    const all = m.hosts.flatMap(h => (h.reg.sessions || []).map(s => ({ host: h.key, host_label: h.label, sock: s.sock, session: s.session, project: s.project, lead: s.lead, state: s.state, color: s.color })));
    const leads = url.searchParams.get('all') === '1';
    return send(res, 200, { ok: true, client: { id: m.id, name: m.name }, ...connectPasskey(req, c),
      hosts: m.hosts.map(h => ({ key: h.key, label: h.label, name: regClient(h, m.id, m.redirect).name, consent: regClient(h, m.id, m.redirect).consent })),
      sessions: leads ? all : all.filter(s => !s.lead), leads_hidden: leads ? 0 : all.filter(s => s.lead).length,
      offline: m.all.filter(h => h.offline).map(h => h.label) });
  }
  if (p === '/api/connect/authorize' && req.method === 'POST') {
    const b = body || {};
    const q = new URLSearchParams(Object.entries(b).filter(([, v]) => typeof v === 'string'));
    const m = await connectMatch(req, q, { sessions: true });
    if (m.problem) return send(res, 400, { ok: false, text: m.problem });
    const h = m.hosts.find(x => x.key === String(b.agent?.host || ''));
    if (!h) return send(res, 400, { ok: false, text: `'${m.id}' is not registered on that host with this redirect` });
    const s = (h.reg.sessions || []).find(x => x.sock === b.agent?.sock && x.session === b.agent?.session);
    if (!s) return send(res, 400, { ok: false, text: 'that session is not one an app can be connected to' });
    // ON LOCAL TRUST THIS IS ONE OF THE FIVE (gateWindow): the code goes to the caller, is bound to
    // the caller's own code_challenge, and redeems for a bearer that works off this machine until it
    // is revoked and can reach a lead. So local trust alone answers only on an empty install; after
    // that it takes a passkey touched now, with user verification, for 'connect-app', and no code is
    // issued until it has. A session is a passkey sign-in already (the page's step 2) and is left
    // as it was: an X-Fleet-Assertion here would change the phone's flow, which this is not about.
    let confirmed = 'passkey';
    if (req.localTrust) {
      const g = gateWindow(req, res, loadConfig(), ip, 'connect-app', 'connect_authorize', 'connecting an app', '', '');
      if (!g) return;
      confirmed = g.confirmed;
    }
    const code = connect.issueCode({ client: m.id, redirect: m.redirect, challenge: q.get('code_challenge'),
      agent: { host: h.key, sock: s.sock, session: s.session, profile: s.profile || '', project: s.project, color: s.color } });
    auditAppend({ ts: now(), client: who, ip, verb: 'connect_authorize', project: h.key ? P.joinAddr(s.project, h.key) : s.project, subject: `${m.id}:${s.session}`,
                  confirmed, result: 'ran', output: `'${m.id}' may talk to ${s.session}${h.key ? ` on ${h.label}` : ''}` });
    return send(res, 200, { ok: true, redirect: connect.redirectWith(m.redirect, { code, state: q.get('state') }) });
  }
  if (p === '/api/connect/apps' && req.method === 'GET') {
    const hosts = await connectHosts(req);
    const base = connect.baseUrl((c.origins || [])[0]);
    return send(res, 200, { ok: true, base_url: base,
      clients: hosts.flatMap(h => (h.reg?.clients || []).map(x => ({ id: x.id, name: x.name, host: h.label, host_key: h.key,
        ...(x.setup && base ? { setup: connect.redirectWith(x.setup, { base_url: base }) } : {}) }))),
      // A token on a paired host says whether its switch can be turned on from here (`remote_switch`:
      // `allowed`, `pairing` when that machine does not let this one act on it, with the command
      // that would, or `update` when it runs a ghostfleet that does not say), so the row can show
      // why before a tap and not only after one. Turning it off is never asked.
      tokens: hosts.flatMap(h => (h.reg?.tokens || []).map(t => ({ id: t.id, client: t.client, name: t.name, session: t.agent.session, project: t.agent.project,
        created: t.created, last_used: t.last_used, expired: t.expired, host: h.label, host_key: h.key,
        ...(t.approve_signin ? { approve_signin: t.approve_signin } : {}),
        ...(h.key ? { remote_switch: !h.reg?.pairing ? 'update' : h.reg.pairing.agents === true ? 'allowed' : 'pairing',
                      ...(h.reg?.pairing && h.reg.pairing.agents !== true && P.KEY_OK.test(String(h.reg.pairing.key || ''))
                        ? { remote_cmd: `fleet-serve pair --agents on ${h.reg.pairing.key}` } : {}) } : {}) }))),
      // THE DOORS FOR TEXTS (lib/otp-sms.mjs), rows of their own kind beside the apps': a door talks
      // to no session and has no switch, so it carries only what its Revoke and its words need.
      // Kept out of `tokens`, whose rows each draw a switch. Revoke is the apps' own route.
      sms: hosts.flatMap(h => (Array.isArray(h.reg?.sms) ? h.reg.sms : []).filter(x => connect.isSmsTokenId(x?.id)).map(x => ({
        id: x.id, kind: 'sms', created: x.created || null, last_used: x.last_used || null, host: h.label, host_key: h.key }))),
      offline: hosts.filter(h => h.offline).map(h => h.label) });
  }
  if (p === '/api/connect/apps/revoke' && req.method === 'POST') {
    const id = String(body?.id || ''), key = String(body?.host || '');
    let ok;
    if (!key) ok = connect.isSmsTokenId(id) ? connect.revokeSmsToken(id) : connect.revokeToken(id);
    else {
      const peer = peers().peers.find(x => x.key === key);
      if (!peer) return send(res, 404, { ok: false, text: `no paired host '${key.slice(0, 24)}'` });
      const r = await callPeer(peer, { method: 'POST', pathq: '/api/connect/revoke', body: { id }, onBehalf: P.CLIENT_OK.test(who) ? who : CONNECT_ON_BEHALF, timeout: 15000 });
      if (!r.status) return send(res, 502, { ok: false, text: `${peer.label} did not answer — the token is still live there` });
      ok = r.status === 200 && !!r.json?.ok;
    }
    auditAppend({ ts: now(), client: who, ip, verb: 'connect_revoke', subject: id.slice(0, 40), ...(key ? { via: 'proxy', host: key } : {}), result: ok ? 'ran' : 'refused', output: ok ? 'revoked in Settings' : 'no such token' });
    return send(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, text: 'no such token' });
  }
  // THE SIGN-IN SWITCH (docs/CONNECT.md §11): whether the dispatcher may answer Claude Code's
  // "Do you want to proceed?" for complete_authentication in ONE connection's re-auth step. The
  // owner's alone. An app's bearer never reaches this function (CONNECT_APP sends it to the app
  // routes, which have no way to name the switch), and a paired host is refused above. ON takes
  // a passkey touched for it now: not the session's unlock, and not local trust either, so a
  // process at the desk that can reach the loopback cannot turn it on; at the desk the owner runs
  // `fleet-connect approve-signin`, which asks at the terminal. OFF takes nothing more: switching
  // a permission off is never the direction that needs guarding.
  //   A TOKEN ON A PAIRED HOST (`host`): the switch lives beside the token, so it is set there,
  // and the flip crosses over the one signed hop Revoke uses (callPeer, on behalf of this client),
  // never any other way. The passkey is checked HERE, before anything is sent: a passkey is bound
  // to the machine it was enrolled on, so the other machine cannot check it, and an ON with no
  // passkey must not leave this one. That machine then decides for itself (connectRoutes,
  // /api/connect/signin-switch): an ON only from a pairing it lets act on it. Both ends audit.
  //   400, not 401, for a missing passkey: web/api.js reads a 401 as a dead session and locks. For
  // the same reason no answer the other machine gives is passed back as a 401.
  if (p === '/api/connect/apps/approve-signin' && req.method === 'POST') {
    const id = String(body?.id || ''), key = String(body?.host || '');
    if (typeof body?.on !== 'boolean') return send(res, 400, { ok: false, text: 'on is true or false' });
    const peer = key ? peers().peers.find(x => x.key === key) : null;
    if (key && !peer) return send(res, 404, { ok: false, text: `no paired host '${key.slice(0, 24)}'` });
    const row = { ts: now(), client: who, ip, verb: 'connect_signin_switch', subject: id.slice(0, 40), ...(peer ? { via: 'proxy', host: peer.key } : {}) };
    let a = null;
    if (body.on) {
      a = freshPasskey(req, loadConfig(), `approve-signin ${id}`);
      if (!a || a.error) {
        auditAppend({ ...row, result: 'refused', output: a?.error || 'no passkey for it' });
        return send(res, 400, { ok: false, needs: 'passkey', ...(a?.why ? { why: a.why } : {}), text: a?.error || 'turning this on needs your passkey, touched for it now' });
      }
    }
    if (peer) {
      const r = await callPeer(peer, { method: 'POST', pathq: '/api/connect/signin-switch', onBehalf: P.CLIENT_OK.test(who) ? who : CONNECT_ON_BEHALF, timeout: 15000,
                                       body: { id, on: body.on, ...(body.on ? { passkey: { checked: true, client: a.client } } : {}) } });
      const there = r.json && typeof r.json === 'object' ? r.json : {};
      // What the other machine said, as this machine says it: unreached, no longer paired, too
      // old to take the flip, or its own refusal (the pairing, one app at a time, no such token).
      const [status, out] = !r.status ? [502, { unreached: true, text: `${peer.label} did not answer — the switch is unchanged there` }]
        : unpairedThere(r) ? [502, { unreached: true, text: `${peer.label} no longer accepts this pairing — the switch is unchanged there` }]
        : r.status === 200 && there.ok ? [200, { approve_signin: there.approve_signin }]
        : r.status === 403 && there.needs === 'agents' ? [403, { needs: 'agents', host: peer.label, cmd: String(there.cmd || '').slice(0, 120), text: String(there.text || '').slice(0, 400) }]
        : r.status === 403 && typeof there.needs === 'string' ? [502, { text: String(there.text || `${peer.label} refused it`).slice(0, 400) }]
        // A 403 that gives no reason is a machine that does not know the route: pairAllows refused it.
        : r.status === 403 ? [502, { text: `${peer.label} runs a ghostfleet too old to take this switch from another machine — update it there` }]
        : [404, 409].includes(r.status) ? [r.status, { text: String(there.text || 'no such token').slice(0, 400) }]
        : [502, { text: `${peer.label} refused it (HTTP ${r.status}) — the switch is unchanged there` }];
      auditAppend({ ...row, ...(body.on ? { confirmed: `passkey:${a.purpose}` } : {}), result: status === 200 ? 'ran' : 'refused',
                    output: status === 200 ? `approving its sign-in prompt is ${body.on ? 'on' : 'off'} on ${peer.label}` : out.text });
      return send(res, status, { ok: status === 200, ...out });
    }
    const r = connect.setSigninSwitch(id, body.on, { by: body.on ? `passkey/${who}` : who });
    auditAppend({ ...row, ...(body.on ? { confirmed: `passkey:${a.purpose}` } : {}),
                  result: r.ok ? 'ran' : 'refused', output: r.ok ? `approving its sign-in prompt is ${body.on ? 'on' : 'off'}` : r.text });
    if (!r.ok) return send(res, r.code === 'one_app' ? 409 : 404, { ok: false, text: r.text, ...(r.other ? { other: r.other } : {}) });
    return send(res, 200, { ok: true, approve_signin: r.approve_signin });
  }
  return send(res, 404, { ok: false, text: `no such endpoint: ${req.method} ${p}` });
}

// A passkey touched for THIS action: X-Fleet-Assertion, verified, and never local trust in its
// place (headerAssertion answers local trust with no header at all). Under local trust the
// session is the loopback's, so any enrolled passkey is the owner's; otherwise it has to be the
// session's own client, as headerAssertion asks.
// `want` is the route's purpose, as headerAssertion's is.
function freshPasskey(req, c, want) {
  const hdr = req.headers['x-fleet-assertion'];
  if (!hdr) return null;
  let parsed;
  try { parsed = JSON.parse(Array.isArray(hdr) ? hdr[0] : hdr); } catch { return { error: 'X-Fleet-Assertion is not JSON' }; }
  const r = verifyAssertion(parsed, c, req.ls);
  if (r.error) return { error: r.error };
  if (!req.localTrust && r.client.id !== req.client?.id) return { error: 'that assertion belongs to another enrolled client' };
  return assertionPurpose(r, want) || { client: r.client.id, purpose: purposeOf(want), uv: r.uv };
}

// ── ONE GATE FOR EVERY WINDOW THAT MAKES SOMETHING LASTING ────────────────
// ALL SIX: Connect a phone's code, the relay's QR, joining a relay, this computer's own passkey
// (api(), windowGate), a connected app's code (connectRoutes) and a key for the door texts come in
// by (ghostRoutes, sms-token): the last two are bearers that work off this machine until revoked. LOCAL TRUST OPENS ONE ALONE ONLY WHILE NO PASSKEY IS
// ENROLLED HERE (passkeyEnrolled). Local trust is any process of the owner's account that reaches
// the loopback; with it alone, once a passkey existed, such a process could mint a passkey of its
// own and then touch it for every switch local trust never stands in for (lib/ghosts.mjs
// PASSKEY_ON), or keep an app's bearer that talks to any session, a lead included. The first
// passkey has to come from somewhere, and a person at their own computer with none is who makes
// it: that is the one bootstrap left open, and a window it opens is marked `first`, so register
// refuses it if a passkey appears before it is used (enrolRefusal). After that, local trust takes
// a passkey touched for THIS purpose, as a session does, from any device enrolled here (the
// loopback has no client of its own to match it to). Which of the doors a process tries does not
// matter: each makes something that outlives the request.
//   ONE FUNCTION, NOT A COPY PER CALLER: api(), connectRoutes() and ghostRoutes() call this, so the six
// refuse in the same shapes (428 enrolled / fresh / uv, 400 purpose) and audit the same way.
// Returns { first, confirmed, client } to go on, or null once it has answered. `cmd` is the
// terminal's way to the same thing, which a refused local app says in words (web/ui/phonepair.jsx):
// the owner at their own terminal is who the rule leaves this to. `terminal` is what the 428's
// text names; '' when there is no terminal way (an app's consent is the page's alone).
function gateWindow(req, res, c, ip, purpose, verb, needs, cmd = '', terminal = cmd || 'fleet-serve enroll') {
  const refuse = (status, why, text) => {
    auditAppend({ ts: now(), client: req.client.id, ip, verb, subject: '-', result: 'refused', output: text });
    send(res, status, { ok: false, needs: 'passkey', why, text, ...(why === 'enrolled' && cmd ? { cmd } : {}) });
    return null;
  };
  if (req.localTrust && !passkeyEnrolled(c)) return { first: true, confirmed: 'local' };
  const a = req.localTrust ? freshPasskey(req, c, purpose) : headerAssertion(req, c, purpose);
  if (a?.why === 'purpose') return refuse(400, 'purpose', a.error);
  if (!a) return refuse(428, req.localTrust ? 'enrolled' : 'fresh', req.localTrust
    ? `a passkey is already set up for this computer, so ${needs} here takes one of them, touched for it now${terminal ? ` — or the terminal: ${terminal}` : ''}`
    : `${needs} needs a fresh passkey assertion in X-Fleet-Assertion`);
  if (a.error) return refuse(428, req.localTrust ? 'enrolled' : 'fresh', a.error);
  if (!a.uv) return refuse(428, 'uv', 'the passkey did not verify who is holding it (user verification)');
  return { first: false, confirmed: `passkey:${a.purpose}`, client: a.client || req.client.id };
}

// GET /api/connect/check: what the page asks first, before any sign-in. The same match GET
// /connect made, so a page that came from a cache still gets today's answer; and the cancel
// redirect, which is safe to hand out once the client and its exact redirect have matched.
async function connectCheck(req, res, url, ip) {
  const m = await connectMatch({ client: null }, url.searchParams);
  if (m.problem) return send(res, 400, { ok: false, text: m.problem });
  return send(res, 200, { ok: true, client: { id: m.id, name: m.name },
    cancel: connect.redirectWith(m.redirect, { error: 'access_denied', state: url.searchParams.get('state') }) });
}

// WHICH AGENTS THE PHONE MAY OFFER, asked of the machine rather than listed here. The
// names come from `fleet-agent list`, the presence from `fleet-agent installed`, and the
// warning from `fleet-agent caveat` — so a fourth agent appears in the picker, with its
// own caveat, without a line changing in this file or in the client. Hardcoding the three
// names here would put the list in a fourth place and guarantee it drifts.
//
// ONLY WHAT IS INSTALLED IS OFFERED. An option that cannot run is worse than a missing
// one: picking it would leave the next master dead at `exec agent-here` with nothing on
// screen to say why.
//
// Cached for a minute, not for the process lifetime: this daemon runs for days, somebody
// installing codex should not have to restart it to see the option, and re-running six
// subprocesses on every 5s poll is not the alternative.
//   AT THE TOP OF THE MODULE, NOT INSIDE api(). It sat in api()'s body, where the `let` is made
// afresh by every request, so the minute never started: each /api/projects ran fleet-agent seven
// times, one after another and synchronously, about 80 ms with the whole daemon blocked. That was
// on every 5 s poll of every open client, and on every forwarded read from a paired machine.
let agentCache = { at: 0, list: [] };
function agentCatalogue() {
  const now = Date.now();
  if (now - agentCache.at < 60000) return agentCache.list;
  const ask = (args) => { try { return execFileSync(path.join(BIN, 'fleet-agent'), args,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim(); } catch { return ''; } };
  const installed = new Set(ask(['installed']).split('\n').filter(Boolean));
  const list = ask(['list']).split('\n').filter(Boolean)
    .filter(a => installed.has(a))
    .map(a => ({ name: a, caveat: ask(['caveat', a]) }));
  agentCache = { at: now, list };
  return list;
}

async function api(req, res, url, ip) {
  let c;
  try { c = loadConfig(); } catch (e) { return send(res, 500, { ok: false, text: `config unreadable: ${e.message}` }); }
  const p = url.pathname;
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const scope = scopeOf(c, req.ls);
  { const asked = localUid(req, c); if (asked) await asked; }
  req.localTrust = localRequest(req, c);

  // Every POST is checked against this listener's origins as well. A browser sends Origin
  // on a cross-site request; refusing an unrecognised one closes CSRF from any page that
  // is not ours, and costs a client of ours nothing. THIS listener's: the tailnet origin is
  // as foreign to the localhost socket as any other site, and the reverse.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== undefined && !scope.origins.includes(req.headers.origin))
    return CONNECT_APP.test(p) ? appSend(res, appFail(403, 'bad_request', `origin '${req.headers.origin}' is not configured for this listener`))
      : send(res, 403, { ok: false, text: `origin '${req.headers.origin}' is not configured for this listener` });

  // WHAT A TUNNEL MAY NOT ASK FOR (relay.md §9). Signing in happens in the tunnel's own records,
  // so the passkey routes that mint a token are not reachable through it; nor is anything that
  // makes another lasting identity (a paired machine, a connected app, an enrolment code, a relay
  // pairing), nor the routes whose bearer is not a passkey session at all.
  //   400, not 403: web/api.js reads a 401 or 403 as a dead session and locks the app, and this
  // refusal is about the way the request came in, not about who sent it (proxyRemote). As a 403 it
  // cost a Face ID every time Settings was opened over the relay, since Settings read two of these.
  if (scope.relay && relayRefused(p))
    return send(res, 400, { ok: false, text: 'not through the relay — this is done on the machine itself' });

  if (p === '/api/auth/challenge') {
    if (!rateOk('challenge', ip, res)) return send(res, 429, { ok: false, text: 'rate limited' });
  } else if (OPEN.has(p)) {
    if (!rateRoom('auth', ip, res))
      return send(res, 429, { ok: false, text: 'too many refused passkey attempts — wait a minute' });
    res.on('finish', () => { if (res.statusCode >= 400) rateBucket('auth', ip).b.n++; });
  } else if (!rateOk(req.method === 'POST' ? 'write' : 'read', ip, res))
    return CONNECT_APP.test(p) ? appSend(res, appFail(429, 'rate_limited', 'too many requests from this address', { retryable: true, retry_after_ms: 60000 }))
      : send(res, 429, { ok: false, text: 'rate limited' });

  // A connected app's bearer belongs only to its own routes, and is checked by them (CONNECTED
  // APPS above): it never reaches the passkey gate below, which would read it as a session.
  // A paired host reaches the same handlers through /api/connect/hop, signed, never here.
  if (CONNECT_APP.test(p) && req.headers['x-fleet-pair'] === undefined) return connectDirect(req, res, url, ip, bearer);
  if (p === '/api/connect/check' && req.method === 'GET') return connectCheck(req, res, url, ip);

  // Siri's device bearer belongs only to this exact route. The phone's existing
  // /api/voice readiness and /api/voice/hear still pass through passkey auth.
  if (p === '/api/voice/ask') return voiceRequest(req, res, url, ip, bearer);
  // ...and the iPhone's door for texts, its own gfsms_ bearer and nothing else (smsDoor).
  if (p === '/api/sms') return smsDoor(req, res, ip, bearer);

  let pairBody = null;
  if (!OPEN.has(p) && req.headers['x-fleet-pair'] !== undefined) {
    // A PAIRED HOST, signing rather than holding a token (see PAIRED HOSTS above). Its body
    // is read here, before any route, because the signature covers the bytes.
    const pa = await pairAuth(req, res, p, url, ip);
    if (!pa) return;
    pairBody = pa.body;
  } else if (!OPEN.has(p) && !shots.TICKETED.has(p)) {
    // AN IDENTITY HEADER WITHOUT A SIGNATURE IS A FORGERY, whoever sends it. The on-behalf
    // name is honoured only inside a paired host's signed request; on a phone's own token it
    // would be a way to write somebody else's name into the audit log, so it is refused
    // outright rather than ignored — ignoring it would leave the attempt unrecorded.
    if (req.headers['x-fleet-on-behalf'] !== undefined) {
      log(`refused an unsigned on-behalf header from ${ip}`);
      return send(res, 403, { ok: false, text: 'X-Fleet-On-Behalf is only honoured inside a paired host\'s signed request — an identity header on its own is refused' });
    }
    // THE POINT OF §5, and the only place it can be made: a lock that gates the UI is
    // decoration. There is no long-lived secret that opens this — the token below exists
    // only because a passkey signed a challenge, and it dies after session_ttl unused.
    let s = req.localTrust ? { cl: localClient, exp: now() + c.session_ttl } : liveSession(bearer, scope.rp_id);
    // A tunnel's token is good in that device's tunnels and nowhere else, and no other token is
    // good in a tunnel: the rp_id alone would not say so if two listeners ever shared a host.
    if (s && !req.localTrust && (scope.relay ? s.via !== 'relay' || s.client !== req.ls.client : s.via === 'relay')) s = null;
    if (!s) {
      // Every refused update is in the log, this one included: no session is a connected app's
      // bearer (its routes are the only ones it opens), a token that expired, or nobody at all.
      if (p === '/api/update' && req.method === 'POST')
        auditAppend({ ts: now(), client: '-', ip, verb: 'update', subject: '-', result: 'refused', output: 'no live session: only the owner, signed in, may update this computer' });
      return send(res, 401, { ok: false, text: 'no live session — assert a passkey at /api/auth (a token is only ever minted by one, and it expires once idle)', needs: 'passkey' });
    }
    req.client = s.cl; req.session = s;
    // The slide, told to the client: web/api.js keeps its own copy of the expiry so it can
    // decide at launch whether a stored token is worth trying, and that copy has to move
    // when this one does or the client would give up on a token the server still honours.
    res.setHeader('X-Session-Expires', String(s.exp));
    // WHEN DID THIS DEVICE LAST LOOK. A GET from a live token is the phone polling, which
    // it only does while the app is on screen (web/ui's polls stop on document.hidden,
    // and iOS hides a backgrounded PWA). That is the signal the push
    // sender uses to shut up: a notification for something already on screen is noise,
    // and the decision has to be made HERE rather than in the service worker, because a
    // push the worker declines to show can cost the subscription (iOS).
    if (req.method === 'GET') lastRead.set(s.cl.id, now());
    // ...AND WHEN DID THE OWNER LAST TYPE HERE: the web surface's half of "since you left"
    // (lib/since-you-left.mjs). A change sent from the owner's own device is typing; a poll is
    // not, and neither is the plumbing a device does by itself (a push subscription, a sign-in).
    if (req.method === 'POST' && WEB_TYPED(p)) SYL.markTyped('web', now());
    if (!rateOk(req.method === 'POST' ? 'write' : 'read', `id:${s.cl.id}`, res))
      return send(res, 429, { ok: false, text: 'rate limited' });
  }

  // PER PURPOSE, NOT GLOBAL. Every other POST keeps the 1 MB that has always bounded it;
  // the attachment route alone gets a cap sized for an unconverted phone photo, because
  // that is the one request that legitimately carries one. Keyed on the path because this
  // is the only point where the body is read and the path is already known.
  let body = pairBody;
  if (body === null) try {
    body = req.method === 'POST'
      ? await readBody(req, p === '/api/attach' ? ATTACH_BODY_CAP : HEAR_PATHS.has(p) ? HEAR_BODY_CAP : undefined,
                       { raw: HEAR_PATHS.has(p) }) : {};
  } catch (e) {
    // ...and the refusal says the NUMBER. "body larger than 8388608 bytes" is actionable;
    // a dropped connection is what this used to do.
    if (!e.tooBig) return send(res, 400, { ok: false, text: e.message });
    const mb = Math.round(e.cap / 1048576);
    send(res, 413, { ok: false,
      text: `that is bigger than this endpoint accepts: the limit is ${e.cap} bytes (${mb} MB) of request body` });
    // AND THEN DRAIN, rather than hang up. Destroying the socket mid-upload means the
    // client is still writing when its end goes away, so it reports a connection reset and
    // never reads the 413 that says the number — measured: the probe threw instead of
    // seeing the refusal. Draining costs the rest of one body on an authenticated route,
    // which is the cheaper of the two mistakes; the client also checks the size before it
    // sends, so this is the backstop rather than the path anybody takes.
    try { req.resume(); } catch {}
    return;
  }

  if (p.startsWith('/api/connect/')) return connectRoutes(req, res, p, url, body, ip, scope);
  if (p === '/api/sign-in-codes/take') return signInCodeTake(req, res, body, ip);

  // ── auth: the passkey's three requests ────────────────────────────────────
  if (p === '/api/secrets' || p.startsWith('/api/secrets/')) {
    // Exactly metadata, answer and forget cross the signed pair for an authenticated phone.
    // Writes bypass proxyRemote, whose verb audit persists arguments/output. No second hop.
    if (req.client?.pair && (!req.client.onBehalf || body?.host || url.searchParams.has('host')))
      return send(res, 403, { ok: false, text: 'secret pairing requires a phone identity and one hop' });
    try {
      if (p === '/api/secrets' && req.method === 'GET') return send(res, 200, await secretMetadata(req));
      if (body.host && req.method === 'POST' && (p === '/api/secrets/answer' || p === '/api/secrets/forget')) {
        const peer = peers().peers.find(x => x.key === body.host);
        if (!peer) return send(res, 404, { ok: false, text: 'secret source host is not paired' });
        const payload = p.endsWith('/answer') ? { id: body.id, decline: body.decline, value: body.value }
          : { name: body.name, ...(body.store === 'ghosts' ? { store: 'ghosts' } : {}) };
        let r;
        peerTapped(peer);
        try {
          r = await P.peerRequest(peer, { method: 'POST', pathq: p, body: payload,
            onBehalf: req.client.local ? 'localhost' : req.client.id, timeout: 15000 });
        } finally { delete payload.value; peerTapped(peer); }
        // An arbitrary error/output field might echo the input value; never forward it.
        if (r.status === 200 && r.json?.ok) return send(res, 200, { ok: true, status: r.json.status, name: r.json.name });
        return send(res, 502, { ok: false, text: 'the secret source host refused or could not complete the request' });
      }
      if (p === '/api/secrets/answer' && req.method === 'POST') return send(res, 200, { ok: true, ...secrets.answerRequest(secrets.secretDir(), body) });
      if (p === '/api/secrets/forget' && req.method === 'POST') {
        const dir = body.store === 'ghosts' ? ghostsSecretDir(null) : secrets.secretDir();
        if (!dir) throw new Error('no ghosts store');
        secrets.forgetSecret(dir, body.name); return send(res, 200, { ok: true });
      }
      return send(res, 404, { ok: false, text: 'no such secret operation' });
    } catch { return send(res, 400, { ok: false, text: 'secret operation refused; check the request, profile, or store' }); }
    finally { if (body && typeof body === 'object') delete body.value; }
  }

  if (p === '/api/auth/challenge' && scope.relay) {
    // Inside a tunnel: for X-Fleet-Assertion on a verb. Bound to this session, and offering only
    // this device's passkeys; who else is enrolled is none of the phone's business.
    const cl = clientById(req.ls.client);
    return send(res, 200, { challenge: newChallenge(scope.rp_id, req.ls.session), rp_id: scope.rp_id, ttl: CHALLENGE_TTL,
      allow: (cl && !cl.revoked ? cl.creds || [] : []).map(y => ({ type: 'public-key', id: y.id })) });
  }
  if (p === '/api/auth/challenge') {
    // GET, and unauthenticated: it is what a cold open asks for before it has anything.
    // Single-use and short-lived, so handing them out freely costs nothing.
    const first = (c.clients || []).find(x => !x.revoked && (x.creds || []).length);
    return send(res, 200, { challenge: newChallenge(scope.rp_id), rp_id: scope.rp_id, ttl: CHALLENGE_TTL,
      user: { id: (c.enroll && c.enroll.exp > now() ? c.enroll.id : first?.id) || 'ghostfleet',
              name: (c.enroll && c.enroll.exp > now() ? c.enroll.id : first?.id) || 'ghostfleet' },
      // Only the passkeys this listener can verify: offering the tailnet's at localhost would
      // ask the browser for a credential it cannot produce here.
      allow: (c.clients || []).filter(x => !x.revoked).flatMap(x => (x.creds || [])
        .filter(y => rpOfRow(c, y) === scope.rp_id).map(y => ({ type: 'public-key', id: y.id }))),
      enrolling: !!(c.enroll && c.enroll.exp > now()) });
  }

  if (p === '/api/auth/register') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    // THE ONE PLACE I AM STRICTER THAN THE CONTRACT, deliberately. As written,
    // /api/auth/register takes an attestation and nothing else — so anyone who reaches
    // the port enrols their own passkey and is inside, on an endpoint whose own §1 says
    // it is remote code execution. Trust-on-first-use does not save it either: an
    // attacker who can reach the port can also win the race to be first.
    //   So registration needs a window somebody opened from the terminal
    // (`fleet-serve enroll <id>`) AND the one-time code it printed. That is one extra
    // field in the register body; there is no code-free path, because a window with no
    // code is a 15-minute hole and the hole is the whole thing being defended.
    const refusal = enrolRefusal(c, body.code);
    if (refusal?.reason === 'enrolled') {
      c.enroll = null; saveConfig(c);
      auditAppend({ ts: now(), client: '-', ip, verb: 'enroll', subject: '-', result: 'refused', output: refusal.text });
    }
    if (refusal) return send(res, 403, { ok: false, text: refusal.text, reason: refusal.reason });
    const pend = c.enroll;
    // `check` asks only whether the code would be taken, before a phone spends Face ID on it.
    // The same gate and the same refusals as registering, and nothing is consumed or stored.
    if (body.check === true) return send(res, 200, { ok: true, client_id: pend.id });
    const v = verifyRegistration(body, c, req.ls);
    if (v.error) return send(res, 400, { ok: false, text: v.error });
    const cred = { ...v.cred, ...(pend.by ? { added_by: pend.by } : {}) };
    let cl = c.clients.find(x => x.id === pend.id);
    if (cl) {
      if ((cl.creds || []).some(x => x.id === cred.id)) return send(res, 409, { ok: false, text: 'that passkey is already enrolled' });
      cl.creds = [...(cl.creds || []), cred];
      cl.revoked = false;
    } else {
      cl = { id: pend.id, created: now(), revoked: false, creds: [cred], ...(pend.by ? { added_by: pend.by } : {}) };
      c.clients.push(cl);
    }
    c.enroll = null;
    c.enroll_used = pend.code_sha256;
    c.enroll_used_window = { wid: pend.wid || '', by: pend.by || null };
    enrolNotice(c, cl, cred, { how: pend.kind === 'desk' ? 'desk' : pend.kind === 'phone' ? 'pair' : 'terminal' });
    saveConfig(c);
    auditAppend({ ts: now(), client: cl.id, ip, verb: 'enroll', subject: cred.id.slice(0, 12), result: 'ran',
                  ...(pend.by ? { opened_by: pend.by } : {}),
                  output: `passkey enrolled (${(cl.creds || []).length} on this client)${pend.by ? `, through a code '${pend.by}' opened` : ''}` });
    log(`enrolled '${cl.id}' passkey ${cred.id.slice(0, 12)}… from ${ip}`);
    const sess = mintSession(cl.id, 'register', scope.rp_id);
    return send(res, 200, { ok: true, client_id: cl.id, token: sess.token, expires_at: sess.expires_at });
  }

  if (p === '/api/auth/assert') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const v = verifyAssertion(body, c, req.ls);
    if (v.error) { log(`auth FAILED from ${ip}: ${v.error}`); return send(res, 401, { ok: false, text: v.error }); }
    const sess = mintSession(v.client.id, v.purpose || 'open', scope.rp_id);
    log(`session for '${v.client.id}' from ${ip} (${sess.ttl}s, ${v.purpose || 'open'})`);
    return send(res, 200, { ok: true, token: sess.token, expires_at: sess.expires_at, client_id: v.client.id });
  }

  // ENDING A SESSION, by the token itself. Behind the gate like any read — only a live
  // token can end itself — so all it can do to anyone is log them out of the session they
  // hold. The phone calls it once, for the copy an older client kept in localStorage: that
  // token would otherwise stay live here for the rest of its idle window with nothing on
  // the device left to use it or say it exists (web/api.js retireStoredToken).
  if (p === '/api/auth/end') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    sessions.delete(sha256(bearer)); persistSessions();
    log(`session for '${req.client.id}' ended from ${ip}`);
    return send(res, 200, { ok: true });
  }

  // ── ONE GATE FOR EVERY WINDOW THAT MAKES SOMETHING LASTING: gateWindow, above connectCheck. ──
  const windowGate = (purpose, verb, needs, cmd = '') => gateWindow(req, res, c, ip, purpose, verb, needs, cmd);

  // ── "Connect a phone": a code for one more device, from inside the app ─────
  // The answer to a POST carries a live enrolment code, which makes a LASTING device. So it is
  // given to this computer's own app on local trust while no passkey is enrolled here, or to a
  // passkey touched again for it with user verification (windowGate): never to a session token alone, which
  // would let a stolen session outlive itself. The second is how a PC reaches it whose browser
  // is not local trust (the daemon inside a VM, relayed to the host's localhost). Never to a
  // paired machine, whoever it says it acts for.
  if (p === '/api/phone-pair') {
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired machine cannot connect a device to this one' });
    const by = req.localTrust ? null : req.client.id;
    // The window, to whoever may know of it: local trust any, a device only the one it opened.
    if (req.method === 'GET') {
      const w = c.enroll && c.enroll.exp > now() && (!by || c.enroll.by === by) ? c.enroll : null;
      const used = c.enroll_used_window && (!by || c.enroll_used_window.by === by) ? c.enroll_used_window.wid : null;
      return send(res, 200, { ok: true, window: w ? { client: w.id, left: w.exp - now(), id: w.wid || '' } : null, used });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'GET or POST' });
    const g = windowGate('phone-pair', 'enroll_open', 'connecting a phone', `fleet-serve enroll ${nextPhoneId(c)}`);
    if (!g) return;
    const at = phoneAt(c);
    if (at.missing) return send(res, 200, { ok: true, missing: at.missing, text: MISSING[at.missing] });
    const { code, exp } = openEnrolment(c, nextPhoneId(c), by, 'phone', g.first);
    const link = pairLink(at.address, code);
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'enroll_open', subject: c.enroll.id, result: 'ran',
                  confirmed: g.confirmed, output: `'${req.client.id}' opened a code for '${c.enroll.id}' from Connect a phone` });
    return send(res, 200, { ok: true, code, url: at.address.url, link, client: c.enroll.id, left: exp - now(), id: c.enroll.wid,
      qr: qrMatrix(link).map(row => row.map(d => (d ? '1' : '0')).join('')) });
  }

  // ── the relay's QR, and joining one, for the desktop client (RELAY, below) ───
  // Both answers make something LASTING: the QR's code a device, and a join this machine's
  // place on a relay, through which every phone it pairs will reach it. So both take the gate
  // that opens an enrolment code (windowGate): this computer's own client on local trust while no
  // passkey is enrolled, or a passkey touched again WITH user verification, for THIS purpose (an
  // assertion made to show the QR does not join, and the other way round). Never a session token
  // alone, which would let a stolen session outlive itself, and never a paired machine, whoever
  // it says it acts for. On Windows the PC's browser is not local trust (the daemon runs in
  // WSL), and the passkey is how it gets here. The tunnel reaches neither (relayRefused).
  //   The refusal is a 428, not a 401: the session is good, and the app must not lock over this.
  // ── A PASSKEY FOR THIS COMPUTER'S OWN APP (web/ui/passkey-setup.jsx) ───────
  // The owner's switches take a passkey touched now, which local trust never stands in for
  // (lib/ghosts.mjs PASSKEY_ON), so a person at their own computer with none could not turn Use
  // this computer on from it. This opens the window that makes one, behind the gate the code of
  // Connect a phone is behind (windowGate): this computer's own app on local trust while no passkey
  // is enrolled here (the first one), or a passkey touched again for this purpose; never a session
  // token alone, and never a paired machine. The code goes back to the page, which hands it to
  // /api/auth/register itself: the person never types it, and the register gate is the one
  // every enrolment passes (enrolRefusal), so there is still no code-free way in. The tunnel
  // reaches none of it (RELAY_REFUSED).
  if (p === '/api/desk-enrol') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired machine cannot add a passkey to this one' });
    const g = windowGate('desk-enrol', 'enroll_open', 'setting up a passkey for this computer', `fleet-serve enroll ${nextDeskId(c)}`);
    if (!g) return;
    // NEVER IN A PHONE'S PLACE. One window at a time, and opening one replaces what was open: a
    // desk sheet opened while a phone is being connected would take that phone's code away
    // mid-scan, so it is refused instead, after the gate (a caller that may not open a window is
    // not told one is open). The phone's window, its code and its poll are untouched.
    if (c.enroll && c.enroll.exp > now() && c.enroll.kind !== 'desk') {
      const text = 'a phone is being connected right now; finish or cancel that first';
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'enroll_open', subject: '-', result: 'refused', confirmed: g.confirmed, output: text });
      return send(res, 409, { ok: false, why: 'phone-open', text });
    }
    const by = req.localTrust ? null : req.client.id;
    const { code, exp } = openEnrolment(c, nextDeskId(c), by, 'desk', g.first);
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'enroll_open', subject: c.enroll.id, result: 'ran',
                  confirmed: g.confirmed, output: `'${req.client.id}' opened a code for '${c.enroll.id}' to set up a passkey on this computer` });
    return send(res, 200, { ok: true, code, client: c.enroll.id, left: exp - now(), id: c.enroll.wid });
  }
  // ── A NEW PASSKEY, TOLD TO THE OTHER DEVICES (enrolNotice; web/ui/enrol-notice.jsx) ───────
  // Read by every enrolled device when it opens: a session is never told of its own device. This
  // computer's own app on local trust has no client id to be told apart by, so it gets each
  // notice's `cred` and leaves out the one about the passkey it holds itself. ANSWERED ONLY BY AN
  // ENROLLED DEVICE THAT IS NOT THE NEW ONE: a session's own client, or on local trust a passkey
  // touched for it now ('enrolment notice'), whose device is the one answering. Local trust alone
  // answers nothing: it is exactly what could have made the passkey being asked about. "That was
  // me" clears it everywhere; "Remove it" is the revoke the terminal's is (revokeClient). A paired
  // machine is told nothing of this one's devices.
  if (p === '/api/notices' || p === '/api/notices/answer') {
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired machine is not told about this one\'s devices' });
    const cc = loadConfig();
    const live = noticesLive(cc);
    const me = req.localTrust ? null : req.client.id;
    if (p === '/api/notices') {
      if (req.method !== 'GET') return send(res, 405, { ok: false, text: 'GET only' });
      return send(res, 200, { ok: true, notices: live.filter(n => n.client !== me)
        .map(n => ({ id: n.id, kind: n.kind, name: n.name, how: n.how, at: n.at, cred: n.cred })) });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const answer = body.answer;
    if (answer !== 'mine' && answer !== 'remove') return send(res, 400, { ok: false, text: "answer is 'mine' or 'remove'" });
    const n = live.find(x => x.id === String(body.id || ''));
    if (!n) return send(res, 404, { ok: false, why: 'gone', text: 'that notice was already answered, or its device is gone' });
    const row = { ts: now(), client: req.client.id, ip, verb: 'enroll_notice', subject: n.client };
    let who = me, confirmed = null;
    if (req.localTrust) {
      const a = freshPasskey(req, cc, 'enrolment notice');
      if (a?.why === 'purpose') { auditAppend({ ...row, result: 'refused', output: a.error }); return send(res, 400, purposeRefusal(a)); }
      if (!a || a.error) {
        const text = a?.error || 'answering this takes the passkey of another device enrolled here, touched for it now: this computer on its own cannot answer it';
        auditAppend({ ...row, result: 'refused', output: text });
        return send(res, 428, { ok: false, needs: 'passkey', why: 'notice', text });
      }
      who = a.client; confirmed = `passkey:${a.purpose}`;
    }
    const answering = cc.clients.find(x => x.id === who && !x.revoked && (x.creds || []).length);
    if (!answering || who === n.client) {
      const text = who === n.client ? 'this notice is about the device answering it — answer it from another one'
        : 'only a device enrolled here answers this';
      auditAppend({ ...row, result: 'refused', ...(confirmed ? { confirmed } : {}), output: text });
      return send(res, 403, { ok: false, why: who === n.client ? 'self' : 'device', text });
    }
    if (answer === 'mine') {
      cc.notices = (cc.notices || []).filter(x => x.id !== n.id);
      saveConfig(cc);
      auditAppend({ ...row, client: who, result: 'ran', ...(confirmed ? { confirmed } : {}), output: `'${who}' said the new passkey on '${n.client}' was theirs` });
      return send(res, 200, { ok: true, answer });
    }
    const r = revokeClient(n.client, { who, ip, relay: true });
    if (r.error) return send(res, 404, { ok: false, why: 'gone', text: r.error });
    auditAppend({ ...row, client: who, result: 'ran', ...(confirmed ? { confirmed } : {}), output: `'${who}' removed '${n.client}', which a notice asked about` });
    return send(res, 200, { ok: true, answer, removed: n.client });
  }
  if (p === '/api/relay/join') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired machine cannot put this one on a relay' });
    const g = windowGate('relay-join', 'relay_join', 'joining a relay', 'fleet-serve relay join <join-code>');
    if (!g) return;
    const by = req.localTrust ? null : req.client.id;
    const confirmed = g.confirmed;
    // Leaving is a terminal step for now (relay leave), so a second join is refused rather than
    // taken as "move this machine": that would drop every paired phone without a word.
    let cur = null;
    try { cur = RS.readRelay(RELAY_DIR); } catch {}
    const jc = cur ? null : parseJoinCode(body.code);
    const pages = jc && !jc.why ? relayPages(c) : [];
    const refused = cur ? { status: 409, why: 'joined', text: `this machine is already on ${cur.url} as '${cur.label || cur.machine}'` }
      : jc.why ? { status: 400, why: jc.why, text: jc.error }
      : !pages.includes(jc.client) ? { status: 400, why: 'elsewhere', subject: jc.client,
          text: `this join code names ${jc.client} as the page phones would open, and a join from the app takes only ${pages.join(' or ')} — a page of your own goes in relay_client_origins in ${CONFIG}, or join from the terminal (docs/relay.md §9)` }
      : null;
    if (refused) {
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_join', subject: refused.subject || '-', result: 'refused', confirmed, output: refused.text });
      return send(res, refused.status, { ok: false, why: refused.why, text: refused.text });
    }
    let j;
    try { j = await relayJoin(jc); }
    catch (e) {
      const why = e.why || 'offline';
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_join', subject: '-', result: 'failed', confirmed, output: e.message });
      // 502 when the relay never answered; 409 when it, or this machine, said no.
      return send(res, why === 'offline' ? 502 : why === 'client' || why === 'url' ? 400 : 409, { ok: false, why, text: e.message });
    }
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_join', subject: j.machine, result: 'ran', confirmed,
                  output: `'${req.client.id}' joined ${j.url} as '${j.label}' from Connect a phone; phones will open ${j.client}` });
    return send(res, 200, { ok: true, name: j.label || '', machine: j.machine });
  }
  if (p === '/api/relay/pair') {
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired machine cannot pair a phone to this one' });
    const by = req.localTrust ? null : req.client.id;
    // What Connect a phone reads when it opens, before the tap that may ask for a passkey: whether
    // this machine is on a relay (the sheet offers to join it if not), whether the tailnet route
    // can be offered beside it, and the window, to whoever may know of it (local trust any, a
    // device only the one it opened). Nothing here can pair anything: the code is never kept.
    if (req.method === 'GET') {
      let r = null;
      try { r = relayState(); } catch {}
      const mine = (x) => x && (!by || x.by === by);
      const w = r?.pair && r.pair.exp > now() && mine(r.pair) ? r.pair : null;
      const u = mine(r?.pair_used) ? r.pair_used : null, ud = u && r.devices.find((d) => d.id === u.device);
      // `self`: this computer joined the relay by itself, or would on the tap (relayJoinItself).
      return send(res, 200, { ok: true, joined: !!r, name: r?.label || '', tailnet: !phoneAt(c).missing,
        ...((r ? r.self : ownRelay(c)) ? { self: true } : {}),
        // A phone that has the code and is still making its passkey has spent the window, and
        // the sheet keeps waiting for it rather than calling the code replaced.
        window: w ? { id: w.wid, left: w.exp - now() } : ud?.pending ? { id: u.wid, left: 0, pending: true } : null,
        used: ud && !ud.pending ? u.wid : null });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'GET or POST' });
    const g = windowGate('relay-pair', 'relay_pair_open', 'pairing a phone', 'fleet-serve relay pair');
    if (!g) return;
    // ON NO RELAY YET, and the sheet asks for this computer to join by itself. One tap and one passkey for both:
    // the join has a purpose of its own because a pasted code names a relay and a page that somebody else chose,
    // and here both are this installation's. Never without `join`, so nothing that only asks for a QR joins.
    if (body.join === true) {
      let j = null;
      try { j = await relayJoinItself(c); }
      catch (e) {
        const why = e.why || 'offline';
        auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_join', subject: '-', result: 'failed', confirmed: g.confirmed, output: e.message });
        return send(res, why === 'offline' ? 502 : 409, { ok: false, why, text: e.message });
      }
      if (j) auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_join', subject: j.machine, result: 'ran', confirmed: g.confirmed,
                           output: `'${req.client.id}' joined ${j.url} by itself from Connect a phone; phones will open ${j.client}` });
    }
    const w = relayOpenPair(typeof body.name === 'string' ? body.name : '', by || '', g.first);
    if (w.error) return send(res, 409, { ok: false, text: w.error });
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relay_pair_open', subject: w.wid, result: 'ran',
                  confirmed: g.confirmed, output: `'${req.client.id}' opened a relay pairing window` });
    // The QR as /api/phone-pair gives it: rows of '1' and '0', drawn by whatever shows it (Connect
    // a phone, web/ui/phonepair.jsx). A link too long for one says so instead of failing the window.
    let qr = null, no_qr = '';
    try { qr = qrMatrix(w.link).map(row => row.map(d => (d ? '1' : '0')).join('')); } catch (e) { no_qr = e.message; }
    return send(res, 200, { ok: true, link: w.link, expires_at: w.exp, left: w.exp - now(), id: w.wid, ...(qr ? { qr } : { no_qr }) });
  }

  // ── paired hosts (PAIRED HOSTS, above) ────────────────────────────────────
  if (p === '/api/pair/accept') return pairAccept(req, res, body, ip);
  if (p === '/api/pair/reply') return pairReply(req, res, body, ip);
  // The other side unpaired: forget it here too. Only a signed request reaches this — the
  // scope check in pairAuth lets nothing else through — and it can only remove its OWN pair.
  if (p === '/api/pair/revoke') {
    if (!req.client.pair) return send(res, 403, { ok: false, text: 'only a paired host revokes its own pairing — from here, use /api/pairs/unpair' });
    const v = P.loadPeers(PEERS, { force: true });
    const was = v.peers.find(x => x.id === req.client.pair.id);
    v.peers = v.peers.filter(x => x.id !== req.client.pair.id);
    P.savePeers(PEERS, v);
    if (was) peerForgotten(was);
    auditAppend({ ts: now(), client: req.client.id, ip, verb: 'unpair', subject: was ? was.key : '-', result: 'ran',
                  output: `'${req.client.pair.label}' unpaired this host from its side` });
    log(`'${req.client.pair.label}' unpaired from its side (${ip})`);
    return send(res, 200, { ok: true });
  }
  // THE DOCUMENT A RELAY PHONE MOUNTS (relay.md §7; lib/relay/ui-doc.mjs). The bootstrap asks which
  // hash is current, uses the copy it keeps only when this names the same one, and otherwise asks
  // for the bytes by that name and checks them against it. A hash that is no longer current is a
  // 404, not the current document under an old name: a name has to mean one set of bytes.
  //   A machine older than this route answers its catch-all 404 to the first request, which is how
  // the bootstrap tells "this ghostfleet is too old" (relay.md §11) from every other failure.
  if (p === '/api/ui-doc' || p.startsWith('/api/ui-doc/')) {
    if (req.method !== 'GET') return send(res, 405, { ok: false, text: 'GET only' });
    let doc;
    try { doc = uiDoc(WEB); } catch (e) {
      if (!(e instanceof UiDocError)) throw e;
      return send(res, 503, { ok: false, text: `the phone's document cannot be put together here: ${e.message}` });
    }
    if (p === '/api/ui-doc') return send(res, 200, { ok: true, hash: doc.hash, size: doc.size });
    const want = p.slice('/api/ui-doc/'.length);
    if (!UI_HASH_RE.test(want) || want !== doc.hash) return send(res, 404, { ok: false, text: 'not the current document — ask /api/ui-doc for its hash' });
    // In parts, as the bootstrap asks for it (web/relay/src/loader.js docBytes): the whole client
    // is more than the relay lets queue for one phone, so sent whole it is closed as a slow reader.
    // One range, `bytes=a-b` or `bytes=a-`; anything else gets the whole document, as before.
    const rg = /^bytes=(\d{1,12})-(\d{0,12})$/.exec(String(req.headers.range || ''));
    if (rg) {
      const a = Number(rg[1]), b = Math.min(rg[2] === '' ? doc.size - 1 : Number(rg[2]), doc.size - 1);
      if (a >= doc.size || b < a) { res.writeHead(416, { 'content-range': `bytes */${doc.size}`, 'cache-control': 'no-store' }); return res.end(); }
      res.writeHead(206, { 'content-type': 'text/html; charset=utf-8', 'content-range': `bytes ${a}-${b}/${doc.size}`,
                           'content-length': b - a + 1, 'cache-control': 'no-store' });
      return res.end(doc.bytes.subarray(a, b + 1));
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': doc.size, 'cache-control': 'no-store' });
    return res.end(doc.bytes);
  }
  // What the phone's settings sheet lists and what it can do about it: see the hosts, unpair
  // one, rename one (or this host). A paired host's own requests never reach these.
  if (p === '/api/pairs' || p.startsWith('/api/pairs/')) {
    if (req.client.pair) return send(res, 403, { ok: false, text: 'a paired host does not manage pairings' });
    if (p === '/api/pairs' && req.method === 'GET') return send(res, 200, { ok: true, hosts: hostRows() });
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const v = P.loadPeers(PEERS, { force: true });
    const self = body.host === '' || body.host === 'self';
    const peer = self ? null : P.findPeer(v, body.host);
    if (!self && !peer) return send(res, 404, { ok: false, text: `no paired host '${String(body.host || '').slice(0, 40)}'` });
    if (p === '/api/pairs/unpair') {
      if (self) return send(res, 400, { ok: false, text: 'this host is not paired with itself' });
      const r = await unpairPeer(peer, req.client.id, ip);
      return send(res, 200, { ok: true, told: r.told, text: r.told ? `unpaired ${peer.label}, here and there` : `unpaired ${peer.label} here; it did not answer (${r.why}), and its signature no longer works on this host` });
    }
    if (p === '/api/pairs/label') {
      const label = String(body.label || '').trim();
      if (!P.LABEL_OK.test(label)) return send(res, 400, { ok: false, text: 'a label is 1-24 letters, digits, space, dot, dash or underscore' });
      if (self) v.self = label; else peer.label = label;
      P.savePeers(PEERS, v);
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'relabel', subject: self ? 'self' : peer.key, result: 'ran', output: `now '${label}'` });
      return send(res, 200, { ok: true, hosts: hostRows(v) });
    }
    return send(res, 404, { ok: false, text: `no such endpoint: ${p}` });
  }
  // A project address with an `@` is a peer's: forwarded, or refused here with the reason.
  if (!req.client.pair && await proxyRemote(req, res, p, url, body, ip)) return;


  // ── reads ─────────────────────────────────────────────────────────────────
  if (p === '/api/projects' && req.method === 'GET') {
    // `home` is what the client abbreviates paths against (grid.js's homeTilde), so the
    // phone shows ~/acme-api the way the TUI does.
    //
    // The per-project rollup comes from the grid's CARDS, counted here — never from
    // summing `counts`. §4's counts object carries six keys while a card can hold nine
    // statuses, so `idle`, `starting` and `unknown` are counted by nobody: a sum is not
    // the number of sessions, and the remainder is not one status. Getting that wrong on
    // the Projects screen would be the summary line lying at a glance, which is the one
    // place docs/mobile.md says it must not.
    const rollup = url.searchParams.get('rollup') !== '0' && gridSupportsJson();
    // EVERY ROW'S SESSIONS, IN THIS ONE READ (`sessions=1`), from the digest: the boats the phone
    // draws. Without it the phone asked each row's grid on its own, and for a paired machine's
    // rows that was one fleet-grid run there per project, through this machine, before the list
    // could paint at all: 25-30 reads in waves of six (Safari's connection limit) on every
    // launch, measured at 1-6 s between the unlock and the first list. The peer is asked for the
    // same thing, so its rows arrive with their sessions in the same hop. The digest is the
    // one already shared and kept (digestOnce), and it reads only fleets this host keeps; a row
    // left without a list (a digest that failed, a peer too old to know the flag) is read the
    // old way by the client, one grid at a time.
    const withSessions = url.searchParams.get('sessions') === '1';
    const q = [rollup ? '' : 'rollup=0', withSessions ? 'sessions=1' : ''].filter(Boolean).join('&');
    // Asked of every peer at the same moment this host counts its own, not after.
    const fan = fanOut(`/api/projects${q ? '?' + q : ''}`, req);
    const digest = withSessions ? digestJson() : null;
    // JARVIS SWITCHED OFF IS GONE FROM THE PHONE, its own project included: that project is
    // Jarvis's home, and a card for it would be a way to start its master with the contract
    // and none of the switch. `jarvis_enabled` is how the client learns the switch — from
    // the daemon, never a build flag — and `speak` rides beside it because the Mac's voice
    // is the phone's, not Jarvis's, and /api/jarvis (which also reports it) is gone with it.
    const jOn = jarvis.enabled();
    const jHide = jOn ? null : jarvis.readMarkerFile();
    // A PAIRED MACHINE'S LIST leaves out every project hidden from it (peerScope): no row, so
    // no name, no path and no count — and this machine's own phone still gets every one.
    const sc = peerScope(req);
    const all = projects().filter(t => !(jHide && t.name === jHide.name && t.profile === jHide.profile) && (!sc || sc.sees(t)));
    // Each fleet's count is its own tmux server, asked together and without blocking: one
    // execFileSync per project after another held the whole daemon for ~6 ms a project, every
    // read, while every other request waited behind it.
    const liveOf = (t) => new Promise((resolve) => execFile('tmux', ['-u', '-L', t.sock, 'list-sessions', '-F', '#{session_name}'],
      { encoding: 'utf8', timeout: 5000 }, (err, out) => resolve(err ? 0 : String(out).split('\n').filter(Boolean).length)));
    // THE GHOSTS' OWN PROJECT IS SAID TO BE THAT (`ghosts`): it is registered like any other, so a
    // person who has only ghosts has one project in this list and none of their own (web/ui/app.jsx).
    let ghostly = '';
    try { ghostly = ghosts.ghostsProject()?.sock || ''; } catch {}
    const counted = await Promise.all(all.map(async (t) => {
      const live = await liveOf(t);
      const row = { name: t.name, profile: t.profile, path: t.path, agent: t.agent || 'claude', model: projectModel(t), sock: t.sock, live, ...(t.sock === ghostly ? { ghosts: true } : {}) };
      if (!rollup) return row;
      const g = await gridJson(t);
      if (g.error) return { ...row, sessions: null };
      const cards = g.json.cards || [];
      // As DRAWN: a sub-lead whose worker is mid-turn is a working card on the grid, so
      // it is a working session here — the project card must not read `ready` over a team
      // that is busy, any more than the grid card may. `team_status` is null on every
      // other card.
      const st = x => x.team_status || x.status;
      return { ...row, sessions: {
        need: cards.filter(x => st(x) === 'need-you').length,
        working: cards.filter(x => st(x) === 'working').length,
        parked: cards.filter(x => st(x) === 'parked').length,
        total: cards.length } };
    }));
    // `automations_enabled` is that switch's twin, and `automations_unseen` (null when off) is
    // what the Projects screen counts on its entry to the automations screen.
    const aUnseen = automations.unseen();
    if (digest) {
      // Matched on the profile and the socket together: a socket name is unique on a machine,
      // and the profile keeps a work project called `personal-x` off a personal one called `x`.
      const d = await digest;
      const by = new Map((d?.projects || []).map(x => [`${x.profile}\0${x.sock}`, x]));
      for (const row of counted) {
        const x = by.get(`${row.profile}\0${row.sock}`);
        if (x) row.session_list = (x.sessions || []).map(s => ({ name: s.name, status: s.status, ts: s.ts, lead: !!s.lead }));
      }
    }
    return send(res, 200, await mergeProjects({ home: HOME, projects: counted, agents: agentCatalogue(), jarvis_enabled: jOn, speak: speech.status(),
                                                automations_enabled: aUnseen !== null, automations_unseen: aUnseen }, await fan, peers()));
  }

  // THE KEY TO THIS PHONE'S LAST LIST (web/src/listcache.js). After an unlock the phone paints the
  // list it saw last while the fresh one is read, and that copy is kept on the device SEALED with
  // this key: AES-GCM, the key here, handed out only on a live token. So the lock is what it was:
  // before the passkey there is no token, no key and nothing on the phone that reads as a fleet,
  // and a revoked client's copy is noise. One random key per enrolled client, made on first ask
  // and kept on its record the way its push subscriptions are. Never to a paired machine (it has
  // no list of its own on that phone) and never to a desk on local trust (it has no record); both
  // get a 404, which the client reads as "keep nothing", where a 403 would end the session.
  if (p === '/api/list-key' && req.method === 'GET') {
    if (req.client.pair || req.localTrust) return send(res, 404, { ok: false, text: 'only an enrolled client keeps a sealed list' });
    const cc = loadConfig();
    const cl = cc.clients.find(x => x.id === req.client.id && !x.revoked);
    if (!cl) return send(res, 401, { ok: false, text: 'that client is gone' });
    if (!cl.list_key) { cl.list_key = crypto.randomBytes(32).toString('base64url'); saveConfig(cc); }
    return send(res, 200, { ok: true, key: cl.list_key });
  }

  if (p === '/api/grid' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    if (!gridSupportsJson())
      return send(res, 503, { ok: false, text: `this fleet-grid.mjs has no --json flag (${GRID}). It is §4 of docs/mobile.md; the grid is never launched without it, because an unknown flag falls through to the interactive TUI and blocks on the tty.` });
    // A sub-lead's grid (nested leads): its own card, then only its workers. The name is a
    // session name or nothing — it becomes argv, and nothing else is one.
    const sub = url.searchParams.get('sub') || '';
    if (sub && !/^[A-Za-z0-9._~-]+$/.test(sub)) return send(res, 400, { ok: false, text: `'${sub}' is not a session name` });
    if (sub && !gridHasFlag('--sub'))
      return send(res, 503, { ok: false, text: `this fleet-grid.mjs has no --sub flag (${GRID}) — it predates nested leads; cf-sync the runtime` });
    const r = await gridJson(t, sub, { fresh: url.searchParams.get('fresh') === '1' });
    // §4, verbatim — no wrapper. The client reads .cards/.counts/.project off the top
    // level and decides success from the HTTP status, so an envelope here would be a
    // second shape for the same payload.
    return r.error ? send(res, 502, { ok: false, text: r.error }) : send(res, 200, r.json);
  }

  if (p === '/api/session' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const session = url.searchParams.get('session') || '';
    if (!session) return send(res, 400, { ok: false, text: 'session is required' });
    const raw = url.searchParams.get('limit');
    const limit = raw === null ? 20 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      return send(res, 400, { ok: false, text: 'limit must be an integer 1-500' });
    const before = url.searchParams.get('before');
    const [r, queue] = await Promise.all([sessionMessages(t, session, limit, before),
                                          before ? null : sessionQueue(t, session)]);
    if (r.error) return send(res, 502, { ok: false, text: r.error });
    const body = queue ? { ...r.json, queue } : r.json;
    const tag = etagOf(body);
    if (holdsTag(req, tag)) { res.writeHead(304, { ETag: tag, 'cache-control': 'no-store' }); return res.end(); }
    return send(res, 200, body, { ETag: tag });
  }

  // ── what a session can be switched to: the Switch agent sheet ────────────────
  // The models per agent come from `fleet-model --models` (claude's aliases, codex's own cache
  // of what the account can use), so the sheet never lists a model the CLI would refuse. The
  // rest is files and the session's own environment: the agent its marker says it runs, the
  // model it runs on (claude: its pin, else what it was launched with), and a switch that is
  // waiting on its turn or the reason the last one failed.
  if (p === '/api/models' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const session = url.searchParams.get('session') || '';
    if (!/^[A-Za-z0-9.~-][A-Za-z0-9._~-]*$/.test(session)) return send(res, 400, { ok: false, text: 'session is required' });
    return send(res, 200, { ok: true, project: t.name, session, ...(await sessionModels(t, session)) });
  }

  if (p === '/api/pane' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const session = url.searchParams.get('session') || '';
    if (!session) return send(res, 400, { ok: false, text: 'session is required' });
    const raw = url.searchParams.get('scrollback');
    const scrollback = raw === null ? 0 : Number(raw);
    if (!Number.isInteger(scrollback) || scrollback < 0 || scrollback > PANE_SCROLLBACK_MAX)
      return send(res, 400, { ok: false, text: `scrollback must be an integer 0-${PANE_SCROLLBACK_MAX}` });
    const r = await paneCapture(t, session, scrollback);
    if (r.error) return send(res, 502, { ok: false, text: r.error });
    // No `cols`/`rows` from tmux, on purpose, though `display-message -p '#{pane_width}'`
    // would answer directly. That is a SECOND target resolution of the same name, and
    // bin/fleet-tab's scar is that a name can resolve to a different session — so the
    // geometry would be free to disagree with the payload beside it, and the client would
    // size a view for a pane it is not showing. The client measures what it was sent
    // (web/ansi.js's render() counts rows and the widest row in cells), which cannot.
    // The pane is served UNREDACTED, which is §11.3 and is deliberate: under this
    // transport there is no adversary a secret filter defends against — anyone who
    // reaches this port already has full parity, which is RCE — and masking `sk_live_…`
    // corrupts any session that is legitimately about key handling. Bounded for transport
    // cost only, by `scrollback`.
    // `prompt`: what the pane is waiting on, from lib/permission-dialog.mjs — the same
    // detector fleet-answer re-checks with. Its fingerprint is what an answer must echo.
    let prompt = null;
    try { prompt = promptSummary(r.pane); } catch {}
    return send(res, 200, { ok: true, project: t.name, session, scrollback, at: now(), pane: r.pane, prompt });
  }

  if (p === '/api/checkouts' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const r = await checkouts(t);
    return r.error ? send(res, 502, { ok: false, text: r.error }) : send(res, 200, r.json);
  }

  // ── what one session left listening, running or booted (lib/ports.mjs) ──────
  // A session's Details sheet. THIS READS A FILE AND RUNS NOTHING: the scan behind it costs
  // a dozen processes, and a route a client can call is a route a client can call every
  // 2.5 s — #192 took this machine from 330-440 new processes a second to ~69, and a scan on
  // a read would have put it back. The governor rescans every five minutes, and `fleet-ports`
  // or the desktop's Refresh below on demand; this returns what the last one found, and when.
  //   Read from the project's OWN profile's fleet dir, so a project of another profile
  // answers from that profile's scan — the one that is allowed to name its sessions — and a
  // paired host reads it through PAIR_READS, scoped like every other read. `can_refresh` is
  // true for a direct localhost request only: the phone and a pairing read, and never ask.
  if (p === '/api/ports' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const session = url.searchParams.get('session') || '';
    if (!session) return send(res, 400, { ok: false, text: 'session is required' });
    const cache = portsCache(path.join(t.cfg, 'fleet'));
    const v = portsView(cache, t.sock, session);
    // `can_stop`: the same direct-localhost test, and never a work-profile project (lib/ports.mjs
    // refuses those whoever asks; this is only so the desk does not offer what would be refused).
    return send(res, 200, { ok: true, project: t.name, session, ...v, can_refresh: req.localTrust === true,
                            can_stop: req.localTrust === true && !portsWorkDir(path.join(t.cfg, 'fleet')) });
  }
  // A SCAN NOW, for the desktop's Refresh. A direct localhost request only (localRequest:
  // the owner's own browser on this machine), and not in PAIR_POSTS, so neither the phone
  // nor a paired host can make this machine spawn a scan. lib/ports.mjs takes a lock and
  // skips a scan younger than 15 s, so a held-down button costs one.
  //   400, not 403: web/api.js reads a 401 or 403 as a dead session and locks the app, and
  // this refusal is about where the request came from, not about who sent it (proxyRemote).
  if (p === '/api/ports/refresh') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (!req.localTrust) return send(res, 400, { ok: false, text: 'a scan is started from this machine only — run fleet-ports, or refresh from the desktop on localhost' });
    const rp = resolveProject(url.searchParams.get('project') || String(body?.project || ''), peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const dir = path.join(rp.t.cfg, 'fleet');
    const r = await new Promise(done => execFile(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'ports.mjs'), 'refresh', '--dir', dir, '--max-age', '15'],
      { timeout: 60000, env: { ...process.env, CLAUDE_CONFIG_DIR: rp.t.cfg, CLAUDE_FLEET_DIR: dir } }, (e) => done(e)));
    if (r) return send(res, 502, { ok: false, text: `the scan did not finish: ${String(r.message || r).slice(0, 200)}` });
    return send(res, 200, { ok: true, at: portsCache(dir)?.at ?? null });
  }
  // ONE THING A SESSION LEFT, STOPPED, from the desktop's Details. The same gate as the scan
  // above — a direct localhost request, and not in PAIR_POSTS, so the phone and a paired host
  // are refused with a 400 before anything is read — and then lib/ports.mjs's stop(), which
  // re-scans, refuses another profile's, the work profile's, an agent's and an untied item, and
  // re-reads the pid immediately before the signal. `want` is the item as Details showed it
  // (its pid, start and command, or its container id or UDID), and the session it was shown
  // under, so what is stopped is what the person confirmed; `kill` is the second confirmation
  // and is refused unless a TERM from here left that same process running.
  //   A refusal about the ITEM is a 409 with the reason, never a 401/403, which the client reads
  // as a dead session. Every attempt is an audit row, refused ones included.
  if (p === '/api/ports/stop') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (!req.localTrust) return send(res, 400, { ok: false, text: 'a stop is made from this machine only — fleet-ports stop, or Details on the desktop at localhost' });
    const rp = resolveProject(url.searchParams.get('project') || String(body?.project || ''), peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const session = url.searchParams.get('session') || String(body?.session || '');
    if (!session) return send(res, 400, { ok: false, text: 'session is required' });
    const w = body?.want && typeof body.want === 'object' ? body.want : {};
    const num = (x) => (Number.isInteger(x) && x > 0 ? x : undefined);
    const str = (x, n) => (typeof x === 'string' && x ? x.slice(0, n) : undefined);
    const want = { kind: ['listen', 'container', 'simulator'].includes(w.kind) ? w.kind : undefined, port: num(w.port), pid: num(w.pid),
                   start: str(w.start, 64), cmd: str(w.cmd, 8192), id: str(w.id, 64), udid: str(w.udid, 64), sock: rp.t.sock, session };
    if (!want.kind || (want.kind === 'listen' ? !want.pid : want.kind === 'container' ? !want.id : !want.udid))
      return send(res, 400, { ok: false, text: 'want names one item: a listener by pid, a container by id, a simulator by udid' });
    const dir = path.join(rp.t.cfg, 'fleet');
    const kill = body?.kill === true;
    const out = await new Promise(done => execFile(process.execPath,
      [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'ports.mjs'), 'cli', 'stop', '--dir', dir, '--json', '--want', JSON.stringify(want), ...(kill ? ['--kill'] : [])],
      { timeout: 60000, env: { ...process.env, CLAUDE_CONFIG_DIR: rp.t.cfg, CLAUDE_FLEET_DIR: dir } }, (e, stdout) => done({ e, stdout })));
    let r = null;
    try { r = JSON.parse(String(out.stdout || '').trim().split('\n').pop()); } catch {}
    if (!r) r = { ok: false, result: 'failed', code: 'run', text: `the stop did not finish: ${String(out.e?.message || 'no answer').slice(0, 200)}` };
    auditAppend({ ts: now(), client: req.client?.id || localClient.id, ip, verb: 'ports_stop', project: rp.t.name, subject: session,
                  args: { kind: want.kind, port: want.port, pid: want.pid, id: want.id, udid: want.udid, kill }, confirmed: 'local',
                  result: r.result === 'refused' ? `refused:${r.code}` : r.result, output: String(r.text || '').slice(0, 300) });
    const status = r.result === 'stopped' || r.result === 'still-running' ? 200 : r.result === 'refused' ? 409 : 502;
    return send(res, status, { ok: status === 200, result: r.result, code: r.code, text: r.text, item: r.item });
  }

  if (p === '/api/settings' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    let names = [];
    try { names = execFileSync('tmux', ['-u', '-L', t.sock, 'list-sessions', '-F', '#{session_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch {}
    return send(res, 200, nudgeSettings(t, names));
  }

  // ── what every master holds for the owner, across every project and profile ─
  // The owner's list (web/ui/queue.jsx, "waiting on you"): each master's for-you items — the
  // questions it asked and the requests it holds for the owner — with each question's number in its
  // turn, its options and its explanation when one was asked for. Read off the ledger files
  // (heldScan); nothing here changes one. An item leaves when it is answered (a message, or an
  // option tapped: fleet_ledger answer) or its master drops it.
  if (p === '/api/waiting' && req.method === 'GET') {
    const fan = fanOut('/api/waiting', req, 5000);
    if (!L && !peers().peers.length) return send(res, 503, { ok: false, text: ledgerWhy });
    // Narrowed for a paired machine (shownTo): a hidden project's master holds nothing it is told about.
    const shown = shownTo(req);
    const { rows } = heldScan(shown);
    return send(res, 200, mergeWaiting({ ok: true, at: now(), items: [...heldWakes(shown), ...rows.map(r => ({
      // `sock` is the project's one address: two profiles can each have a project of this name, and
      // an answer that carried the name alone went to the first (web/ui/queue-filter.js itemProject)
      project: r.project, profile: r.profile, sock: r.sock, session: r.session, key: r.key, id: r.id,
      text: r.text, state: r.state, reason: r.reason, at: Math.floor(r.at / 1000), since: Math.floor(r.since / 1000),
      ...(r.n ? { n: r.n } : {}), ...(r.options ? { options: r.options } : {}), ...(r.explain ? { explain: r.explain } : {}),
      // what the item is about (ledger.js WHAT AN ITEM IS ABOUT) and the option a decision card's
      // asker recommends (askOwner): named here or never sent, since this list copies each field it
      // serves by name. A push is made of names alone (waitingEvents) and carries neither
      ...(r.plain ? { plain: r.plain } : {}), ...(r.recommended ? { recommended: r.recommended } : {}),
      // where an item CARRIED from a stopped worker came from (ledger.js carryItems)
      ...(r.from ? { from: r.from, was: r.was, ...(r.note ? { note: r.note } : {}) } : {}) }))] }, await fan));
  }

  // ONE ROW PER PROJECT (lib/status.mjs): what needs the owner first, in the one place that has every
  // project. What waits is /api/waiting's own list, narrowed the same way; GitHub is asked and never
  // waited for. Each machine makes the rows of its own projects, and the merge names one that is missing.
  if (p === '/api/status' && req.method === 'GET') {
    const fan = fanOut('/api/status', req), shown = shownTo(req), held = heldScan(shown);
    const items = [...heldWakes(shown), ...held.rows.map(r => ({ ...r, since: Math.floor(r.since / 1000) }))];
    const local = statusReport({ list: shown, items, led: L ? held.led : null, digest: await digestSoon(digestJson()) });
    // `away` is said of a machine that is (mergeWaiting): one that is late has its rows here with the next read.
    const theirs = (await fan)?.filter(({ peer, r }) => r.status || peerAway(peer)).map(({ peer, r }) => ({ key: peer.key, label: peer.label, last_seen: seenAt(peer.key) || peer.created || 0, status: r.status, json: r.json }));
    return send(res, 200, mergeStatus(local, theirs, P.selfLabel(peers())));
  }

  if (p === '/api/logins' && req.method === 'GET') {
    const fan = fanOut('/api/logins', req, 5000);     // a paired request never fans out again
    const project = url.searchParams.get('project');
    const shown = shownTo(req).filter(t => !project || t.name === project);
    // A paired machine's push watch asks on behalf of 'push' (loginPushEvents), and a fleet with a
    // session that waits is looked at again for it each time, as for this machine's own: kept for
    // even 3 s, an account that expired, recovered and expired again rang once. The name is in the
    // signed canonical string, and all it can buy is a read this machine would do anyway.
    const fresh = !!(req.client.pair && req.client.onBehalf === 'push');
    const mine = await loginsNow(shown, { fresh });
    const items = mine.items.map(r => ({ ...r, host: P.selfLabel(peers()), host_key: '' }));
    for (const { peer, r } of await fan || [])
      if (r.status === 200 && Array.isArray(r.json?.items))
        for (const item of r.json.items) if (!project || project === `${item.project}@${peer.key}`)
          items.push({ ...item, project: addrOf(item.project, peer), host: peer.label, host_key: peer.key });
    // ONE ROW PER PROFILE, listing its sessions stopped on the other-organization dialog. A paired
    // machine is also told which profiles it could not read (orgEventsFrom); a screen is not.
    const stopped = mine.stopped.map(r => ({ ...r, host: P.selfLabel(peers()), host_key: '' }));
    for (const { peer, r } of await fan || []) if (r.status === 200)
      for (const row of peerStopped(r.json, peer)) stopped.push({ ...row, sessions: row.sessions.filter(s => !project || s.project === project) });
    // A disk is a machine's and no project's, so a question about one project has none.
    const low = project ? [] : lowDisks(shown);
    if (!project) for (const { peer, r } of await fan || []) if (r.status === 200) low.push(...peerDisk(r.json, peer));
    // HOW MANY CLAUDE ACCOUNTS, and how many machines, there are to tell apart: with one of each a
    // card naming its profile (".claude") and its host says nothing a person can use, so the
    // Sign-ins card leaves both out (web/ui/sign-ins.jsx).
    const accounts = new Set(projects().map(t => t.cfg)).size, hosts = 1 + peers().peers.length;
    // WHAT THE GHOSTS HERE WAIT ON HIM FOR, to a paired machine's push watch and to nobody else: an id, a
    // name, which of two kinds, and when. A machine that keeps its ghosts from the other leaves the field
    // out, and so does one with nothing open: the two must read the same.
    //   ...and, for the same reader and by the same rule, its sessions, leads and dialogs as facts, the devices
    // this machine rings itself, and what of all this it could not read just now.
    const { push = null, unread = [] } = fresh ? await pushFacts(shown) : {}, rings = fresh ? ringsHere() : [];
    let asked = [];
    if (fresh && !unread.includes('ghosts')) try { const open = ghosts.openRequests(); if (ghostsShared(req)) asked = open; } catch { unread.push('ghosts'); }
    return send(res, 200, { ok: true, items, accounts, hosts, disk: low, ...(asked.length ? { ghosts: asked } : {}), ...(push ? { push } : {}), ...(rings.length ? { rings } : {}), ...(unread.length ? { unread } : {}),
      stopped: req.client.pair ? stopped : stopped.filter(r => r.sessions.length).map(({ unread, ...r }) => r) });
  }

  // The accounts line at the top of Projects, and the sheet behind it (usageReport). Read only:
  // switching an account stays at the desk.
  //   It names no project — a profile, its accounts and their figures — so a project hidden
  // from paired machines (lib/projects.mjs pairScope) needs no filter here.
  if (p === '/api/usage' && req.method === 'GET') {
    const fan = fanOut('/api/usage', req, 5000);
    return send(res, 200, mergeUsage(usageReport(), await fan));
  }

  // THE FLEET'S MEMORY, as a paired host reads it (docs/MEMORY.md, PAIR_READS): this host's
  // events after `after` (ms), oldest first, a page at a time. Read from the logs on each ask —
  // no cache to go stale — and filtered by the privacy setting as it is NOW, so a project made
  // private after its events were written stops crossing from that moment. The pairing's own
  // setting is the second filter (eventsForPeer's `scope`): an event crosses only when its
  // project is `include` AND `share`. Asked by this machine's own client, the route answers as
  // it always did — the privacy filter and nothing more.
  if (p === '/api/know/events' && req.method === 'GET') {
    const after = Math.max(0, Number(url.searchParams.get('after')) || 0);
    const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 5000));
    return send(res, 200, { ok: true, machine: P.selfLabel(peers()), ...K.eventsForPeer({ after, limit, tombstones: url.searchParams.get('tombstones') === '1',
                                                                                           scope: req.client.pair ? peerScope(req) : false }) });
  }

  // Whether someone is at a keyboard HERE — the paired host's push hold asks it (see "at the
  // keyboard" and PAIR_READS). Exactly two keys, and never this host's own peers' answers.
  if (p === '/api/presence' && req.method === 'GET') {
    const a = presenceAnswer(await localPresence());
    return send(res, 200, { idle: a.idle, locked: a.locked });
  }

  // PERMISSION DIALOGS (lib/permission-asks.mjs): every tool call a session is waiting on the owner
  // to approve, for the card on the first page (web/ui/asks.jsx). Each carries the dialog as /api/pane
  // serves it, fingerprint included, and is answered through /api/verb fleet_answer like the chat's
  // own card: fleet-answer re-reads the pane and refuses a tap whose dialog is no longer there.
  //   NOT A PAIRING READ, and not a session's: fleet_answer does not cross a pairing (PAIR_VERBS),
  // so a card shown to another machine would offer buttons it cannot press, and an agent has no
  // business holding a list of what it may not approve.
  if (p === '/api/asks' && req.method === 'GET') {
    if (req.client.pair || req.client.agent) return send(res, 403, { ok: false, text: 'the permission dialogs are answered on this machine\'s own devices only' });
    const asks = await fleetAsks(shownTo(req));
    return send(res, 200, { ok: true, at: now(), asks: asks.map(a => ({ project: a.project, session: a.session, since: a.since, prompt: a.prompt })) });
  }

  // SINCE YOU LEFT (lib/since-you-left.mjs): asked by the app when it opens or comes back on
  // screen. A return — nothing typed here for the away threshold — answers the card for the
  // time away and records that it was shown, so the same absence never answers a second one.
  // Anything else answers `card: null`. Not a pairing read: a card is about the person at
  // THIS device, and a paired host's owner has their own.
  // A tap on a PR in the web client: watch it. The repository is the project's own checkout's, asked
  // of gh there, so the client names a project and a number and nothing else. The owner's devices
  // only: a paired host has its own owner, and a session's tools have fleet-notify.
  if (p === '/api/watches') {
    if (req.client.pair || req.client.agent) return send(res, 403, { ok: false, text: 'a watch is set from this machine\'s own devices' });
    if (req.method === 'GET') return send(res, 200, { ok: true, watches: PW.read().map(w => ({ id: w.id, pr: w.pr, when: w.when, project: w.project || null })) });
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'GET or POST' });
    const b = body || {};
    const t = shownTo(req).find(x => x.name === b.project);
    if (!t) return send(res, 404, { ok: false, text: 'no such project' });
    if (!PW.WHEN.includes(b.when) || !/^\d{1,9}$/.test(String(b.pr))) return send(res, 400, { ok: false, text: `when is ${PW.WHEN.join(' | ')}, pr a number` });
    let repo = '';
    try {
      repo = (await new Promise((resolve, reject) => execFile('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'],
        { cwd: t.path, encoding: 'utf8', timeout: 15000 }, (e, out) => (e ? reject(e) : resolve(out))))).trim();
    } catch { return send(res, 502, { ok: false, text: `gh could not say which GitHub repository ${t.name} is` }); }
    try {
      const w = PW.add({ repo, pr: Number(b.pr), when: b.when, project: t.name, inbox: path.join(t.cfg, 'fleet', `${t.sock}.inbox`), by: 'phone' });
      return send(res, 200, { ok: true, watch: { id: w.id, pr: w.pr, when: w.when, project: w.project }, existed: !!w.existed });
    } catch (e) { return send(res, 400, { ok: false, text: e.message }); }
  }
  if (p === '/api/since' && req.method === 'GET') {
    if (req.client.pair) return send(res, 403, { ok: false, text: 'since-you-left is answered to the owner\'s own device only' });
    const r = SYL.checkReturn('web', { now: now() });
    if (!r.back) return send(res, 200, { ok: true, card: null });
    const shown = shownToPhone();
    const card = await SYL.gatherCard(r.since, { list: shown, waiting: heldScan(shown).rows.filter(x => x.state === 'question' || x.state === 'waiting') });
    log(`since: a return after ${Math.round((now() - r.since) / 60)}m — ${card.head.replace(/^.*?: /, '')}`);
    return send(res, 200, { ok: true, card });
  }

  if (p === '/api/inbox' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    // --all, always. The default mode CONSUMES the "new since last look" marker, and a
    // glance from the phone must not decide that the lead at the desk has already seen a
    // worker's need-you.
    const out = await callToolAsync('fleet_inbox', { project: t.name, all: true }, { timeout: 30000 });
    return send(res, 200, { ok: true, project: t.name, text: typeof out === 'string' ? out : String(out.text) });
  }

  // ── the digest: every fleet, every profile, from files ───────────────────
  // PEEKED, ALWAYS. This is the Jarvis screen's poll, and a poll must not advance the
  // "since last look" stamp — that is Jarvis's own read to spend, the same reason
  // /api/inbox reads with --all. Through the dispatch, so the same fleet-digest the MCP
  // tool runs is the one the phone reads; a second implementation of "what is the fleet"
  // is the drift docs/mobile.md §3 forbids.
  if (p === '/api/digest' && req.method === 'GET') {
    const out = await digestOnce();
    const text = typeof out === 'string' ? out : String(out.text);
    let j;
    try { j = JSON.parse(text); } catch { return send(res, 502, { ok: false, text: `fleet-digest did not return JSON: ${text.trim().slice(0, 200)}` }); }
    return send(res, 200, { ok: true, ...j });
  }

  if (p === '/api/worktrees' && req.method === 'GET') {
    const rp = resolveProject(url.searchParams.get('project') || '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const t = rp.t;
    const out = await callToolAsync('fleet_worktrees', { project: t.name }, { timeout: 60000 });
    return send(res, 200, { ok: true, project: t.name, text: typeof out === 'string' ? out : String(out.text) });
  }

  if (p === '/api/audit' && req.method === 'GET') {
    // §12: "the audit log is only useful if something reads it." It reaches the grid as
    // an inbox row; it reaches the phone here.
    let lines = [];
    try { lines = fs.readFileSync(AUDIT, 'utf8').split('\n').filter(Boolean); } catch {}
    const lim = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 50) || 50));
    return send(res, 200, { ok: true, chain: auditVerify(), total: lines.length,
      rows: lines.slice(-lim).map(l => { try { return JSON.parse(l); } catch { return { unparseable: l }; } }) });
  }

  // ── push: the subscription is a credential, so it lives behind the same gate ──
  // Everything below the OPEN set already needs a live session token, which means a
  // passkey signed for it minutes ago. That is the whole control: anyone who can
  // subscribe receives fleet state, so subscribing is exactly as hard as reading it.
  if (p === '/api/push/key' && req.method === 'GET') {
    const v = ensureVapid();
    const all = (req.client.push || []).filter(x => x && x.endpoint), recs = all.filter(x => !isApns(x)), mine = recs.map(x => x.endpoint);
    // EACH DEVICE'S WORKERS SWITCH, keyed by pushDeviceId: a page knows its own endpoint and
    // hashes it the same way, so it finds its own row without the endpoint (half of the
    // credential) ever travelling in a URL, and a truncated endpoint is no key: every
    // subscription one push service hands out can share its first 48 characters.
    return send(res, 200, { ok: true, key: v.public, detail: c.push.detail === 'anonymous' ? 'anonymous' : 'named',
                            subscribed: mine.length, endpoints: mine.map(e => e.slice(0, 48) + (e.length > 48 ? '…' : '')),
                            devices: recs.map(x => ({ id: pushDeviceId(x.endpoint), workers: workersOn(x) })),
                            // A native app's own half: whether this server can send to one, and its devices. The
                            // three fields above stay about browsers, whose page reads `subscribed` as its own.
                            apns: { ready: apnsNow(c).ok, devices: all.filter(isApns).map(x => ({ id: pushDeviceId(x.endpoint), workers: workersOn(x) })) } });
  }
  // WHERE THE ALERT THAT WAS TAPPED LANDS (openId above). Another client's id reads as no id at all.
  if (p === '/api/push/open' && req.method === 'GET') {
    const id = url.searchParams.get('id') || '';
    const hit = readOpens().find(x => x.id === id && x.client === req.client.id && now() - x.at < OPENS_KEEP);
    if (!hit) return send(res, 404, { ok: false, text: 'that alert is not known here any more — open the app where it was' });
    // A ghost's request is answered whether or not it still waits: the app reads it and says which.
    return send(res, 200, { ok: true, open: hit.open, ...(hit.open === 'session' ? { project: hit.project, session: hit.session } : {}),
                            ...(hit.request ? { ghost: hit.ghost, id: hit.request, ...(hit.host ? { host: hit.host } : {}) } : {}) });
  }

  if (p === '/api/push/subscribe' && req.method === 'POST') {
    // A NATIVE APP sends { kind: 'apns', token } and nothing more. A bundle id or an environment in
    // the request is not read: the record below is written field by field, and has no place for one.
    const native = body.kind === 'apns';
    const bad = native ? AP.tokenProblem(body.token) : endpointProblem(String(body.endpoint || '')) || keysProblem(body.keys);
    if (bad) return send(res, 400, { ok: false, text: bad });
    const ep = native ? apnsEndpoint(body.token) : String(body.endpoint);
    const cc = loadConfig();
    // Refused rather than kept for later: an app told "on" by a server that cannot send is silence.
    if (native && !apnsNow(cc).ok) return send(res, 409, { ok: false, text: 'this server is not set up to send to a native app: run "fleet-serve push" on it to see what is missing' });
    const cl = cc.clients.find(x => x.id === req.client.id);
    if (!cl) return send(res, 401, { ok: false, text: 'that client is gone' });
    // THE WORKERS SWITCH (deviceSends) rides on this call. Sent as a boolean, it is the device's
    // answer. Left out, which is what turning push on and every resync send, the device keeps
    // what it had: this endpoint's own record, or for an endpoint the browser replaced, the
    // newest record this client holds, so an OS update that rotates a subscription does not
    // quietly turn the device's workers back off. Absent everywhere is off.
    if (body.workers !== undefined && typeof body.workers !== 'boolean') return send(res, 400, { ok: false, text: 'workers must be true or false' });
    //   Among its own kind: a browser's answer is not the app's, nor the other way round.
    const kin = (x) => isApns(x) === native;
    const had = (cl.push || []).find(x => x.endpoint === ep) || (cl.push || []).filter(kin).slice(-1)[0];
    const workers = typeof body.workers === 'boolean' ? body.workers : !!(had && workersOn(had));
    const changed = !had || workersOn(had) !== workers;
    // A device token names one app on one device, so it is one record wherever it was: an app that
    // signed in again as another client would otherwise be told once for each.
    if (native) for (const o of cc.clients) if (o !== cl && o.push) { o.push = o.push.filter(x => x.endpoint !== ep); if (!o.push.length) delete o.push; }
    cl.push = (cl.push || []).filter(x => x.endpoint !== ep);
    const from = deviceAddress(ip);
    cl.push.push({ ...(native ? { kind: 'apns', endpoint: ep } : { endpoint: ep, p256dh: String(body.keys.p256dh), auth: String(body.keys.auth) }), at: now(), ...(from ? { from } : {}), ...(workers ? { workers: true } : {}) });
    // Newest wins. A phone that reinstalls the PWA gets a new endpoint every time and the
    // old ones are already dead; keeping them would mean every tick posts into nothing.
    //   Of each kind: an app that is reinstalled must not push a browser out.
    const old = cl.push.filter(kin).slice(0, -(cc.push.max_per_client || 4));
    if (old.length) cl.push = cl.push.filter(x => !old.includes(x));
    const held = cl.push.filter(kin).length;
    saveConfig(cc);
    log(`push: ${req.client.id} subscribed (${held} ${native ? `native app${held === 1 ? '' : 's'}` : `endpoint${held === 1 ? '' : 's'}`}, workers ${workers ? 'on' : 'off'})`);
    // AUDITED, like a mutation, because that is what it is: after this call a device
    // receives fleet state without asking again. The log exists to answer "when did this
    // start", and a subscription taken out by a stolen token is exactly the question.
    // The HOST, not the endpoint — the full URL is the credential half of a subscription.
    try { auditAppend({ ts: now(), client: req.client.id, ip, verb: 'push_subscribe', subject: native ? 'native app' : new URL(ep).host, result: 'ran', output: `${held} endpoint(s), detail=${cc.push.detail}, workers=${workers ? 'on' : 'off'}${changed ? '' : ' (unchanged)'}` }); } catch {}
    return send(res, 201, { ok: true, subscribed: held, detail: cc.push.detail, id: pushDeviceId(ep), workers });
  }

  if (p === '/api/push/unsubscribe' && req.method === 'POST') {
    const native = body.kind === 'apns';
    const ep = native ? apnsEndpoint(body.token || '') : String(body.endpoint || '');
    if (native ? AP.tokenProblem(body.token) : !ep) return send(res, 400, { ok: false, text: native ? AP.tokenProblem(body.token) : 'endpoint is required' });
    const cc = loadConfig();
    const cl = cc.clients.find(x => x.id === req.client.id);
    const before = (cl && cl.push ? cl.push.length : 0);
    if (cl && cl.push) { cl.push = cl.push.filter(x => x.endpoint !== ep); if (!cl.push.length) delete cl.push; saveConfig(cc); }
    const removed = before - (cl && cl.push ? cl.push.length : 0);
    if (removed) try { auditAppend({ ts: now(), client: req.client.id, ip, verb: 'push_unsubscribe', subject: native ? 'native app' : (() => { try { return new URL(ep).host; } catch { return '?'; } })(), result: 'ran', output: `${removed} removed` }); } catch {}
    return send(res, 200, { ok: true, removed });
  }

  if (p === '/api/health' && req.method === 'GET') {
    const f = funnelState();
    return send(res, 200, { ok: true, version: VERSION, bind: req.ls?.local ? LOCAL_BIND : c.bind, port: listening?.port ?? c.port,
      rp_id: scope.rp_id,
      local_trust: req.localTrust === true,
      client: req.client.id, session_expires_in: req.session.exp - now(),
      grid_json: gridSupportsJson(), web: webPresent ? WEB : null, awake: awakeHeld,
      funnel: f.checked ? (f.on.length ? { on: f.on } : 'off') : `unverified (${f.why})`,
      audit: auditVerify() });
  }

  if (p === '/api/verbs' && req.method === 'GET')
    // For the client's benefit only — what it draws is a suggestion, and every flag here
    // is enforced in runVerb().
    return send(res, 200, { ok: true,
      tools: Object.fromEntries(Object.entries(TOOLS_ALLOWED).map(([k, v]) =>
        [k, { fields: v.fields, mutating: !!v.write, passkey: !!v.passkey, needs_project: !v.noProject }])),
      not_yet: NOT_YET });

  // ── a photo, as a file on this machine ────────────────────────────────────
  // A ROUTE RATHER THAN A VERB, and only because of the cap. docs/attachments.md argued
  // for a verb so it would inherit the security machinery — but that machinery is CENTRAL
  // and keyed on nothing: the Origin check, the write rate class, the passkey session gate
  // and the per-client limit all run above, before any route is chosen, so a new POST path
  // gets every one of them by existing. What a verb could NOT have is its own body cap:
  // the body is read once, before dispatch, and the tool name is inside it. So the thing
  // the document was protecting is kept, and the one thing it could not give is gained.
  // (/api/push/subscribe is the standing precedent for a POST route that audits itself.)
  if (p === '/api/attach') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const rp = resolveProject(String(body.project || ''), peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    // THE SESSION NAME IS A PATH COMPONENT AND COMES FROM A PHONE. Validated by shape
    // rather than sanitised: sanitising is a list of things somebody remembered, and this
    // string is about to name a directory AND end up inside a prompt that gets pasted into
    // a terminal. Everything else in the path is generated here.
    const session = String(body.session || '');
    // THE FOLDER IS THE SESSION'S PROFILE'S, never this server's default. One server answers for
    // every profile, and storing under its own default put a second profile's photos in the first
    // one's folder: across the line between two accounts, where the session's rename does not look
    // and its quota counted them apart from what Telegram had stored in the right one. It comes
    // from the registered project, never from the request.
    const fleetDir = fleetDirFor(rp.t);
    let buf;
    try { buf = Buffer.from(String(body.data || ''), 'base64'); }
    catch { return send(res, 400, { ok: false, text: "'data' is not base64" }); }
    // A FILE, NOT A PHOTO (fleet_send_file from a session on the paired machine): stored as the
    // bytes that came, in the session's file store beside its photos — the one the Telegram
    // channel's files use — under the cap of the hop it rode (PAIR_FILE_MAX_BYTES says why).
    // Never sniffed or converted: what was sent is what the session reads.
    if (body.kind === 'file') {
      const st = storeFile({ buf, name: typeof body.name === 'string' ? body.name : '', sock: rp.t.sock, session,
                             fleetDir, max: PAIR_FILE_MAX_BYTES });
      if (!st.ok) return send(res, st.status, { ok: false, text: st.status === 413
        ? `${st.text}: a file crosses machines inside one signed request, read whole on this side, so it is held to a photo's size` : st.text });
      // ...AND OPENED ON THIS MACHINE'S SCREEN, when the asker said so (lib/open-there.mjs decides, on the
      // copy just stored and never on a path from the request). A paired machine's SESSION only, which
      // the agents switch has let this far. The file is stored either way, and the answer says the two
      // apart; an answer with no `open` in it is a machine that has never heard of it.
      const open = body.open !== true ? null : !(req.client.pair && req.client.agent)
        ? { opened: false, why: "only a paired machine's session may have a file opened" }
        : await openStored({ file: st.path, here: P.selfLabel(peers()),
            from: [req.client.pair.key, req.client.agent.sock, req.client.agent.sess, rp.t.sock, session, String(body.name || '')] });
      const openWords = !open ? '' : open.opened ? ', opened' : `, not opened: ${open.why}`;
      log(`attach: ${session} <- file ${Math.round(st.bytes / 1024)} KB${st.dropped ? ` (${st.dropped} older dropped)` : ''}${openWords}`);
      try {
        auditAppend({ ts: now(), client: req.client.id, ip, verb: 'attach', project: rp.t.name,
          ...(req.client.pair ? { via: 'pair', origin_host: req.client.pair.label, origin_client: req.client.onBehalf || 'host' } : {}),
          ...(req.client.agent ? { origin_session: `${req.client.agent.sock}/${req.client.agent.sess}` } : {}),
          subject: session, result: 'ran',
          output: `${path.basename(st.path)} ${st.bytes} bytes, a file${st.dropped ? `, ${st.dropped} older dropped` : ''}${openWords}` });
      } catch {}
      return send(res, 201, { ok: true, path: st.path, bytes: st.bytes, kind: 'file', dropped: st.dropped, ...(open ? { open } : {}) });
    }
    // lib/attach.mjs: the same store, refusals and quota the Telegram channel uses.
    const st = storePhoto({ buf, sock: rp.t.sock, session, fleetDir });
    if (!st.ok) return send(res, st.status, { ok: false, text: st.text });
    const { path: out, bytes: size, from: kind, dropped } = st;
    log(`attach: ${session} <- ${Math.round(size / 1024)} KB ${path.extname(out).slice(1)}${dropped ? ` (${dropped} older dropped)` : ''}`);
    // AUDITED LIKE A MUTATION, because it is one: after this call there are bytes on the
    // fleet's disk that were not there before. The subject is the session it is for.
    try {
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'attach', project: rp.t.name,
        // A PAIRED HOST'S PHOTO, named like a paired send: which host, which of its clients.
        ...(req.client.pair ? { via: 'pair', origin_host: req.client.pair.label, origin_client: req.client.onBehalf || 'host' } : {}),
        subject: session, result: 'ran',
        output: `${path.basename(out)} ${size} bytes from ${kind}${dropped ? `, ${dropped} older dropped` : ''}` });
    } catch {}
    return send(res, 201, { ok: true, path: out, bytes: size, from: kind,
      converted: path.extname(out) === '.jpg' && kind !== 'jpg', dropped });
  }

  // ── a file on this machine that the person named to a session on the paired one ──
  // One path in, that file or a reason out, decided by lib/hand-over.mjs on what it finds here. Only a
  // paired machine's SESSION may ask (agentRefuses, behind its switch): the phone's proxy has no such
  // route (pairAllows), and this machine's own clients are refused here.
  if (p === '/api/hand-over') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (!req.client.pair || !req.client.agent) return send(res, 403, { ok: false, text: "only a paired machine's session asks for a file" });
    const all = registered();
    const r = await handOver(body.path, { home: HOME, max: PAIR_FILE_MAX_BYTES, state: ownFolders(all),
                                          hidden: all.filter(t => !pairSees(t, req.client.pair)).map(t => t.path) });
    try {
      auditAppend({ ts: now(), client: req.client.id, ip, verb: 'hand-over', project: null, via: 'pair', origin_host: req.client.pair.label,
        origin_client: req.client.onBehalf, origin_session: `${req.client.agent.sock}/${req.client.agent.sess}`,
        subject: String(body.path || '-').slice(0, 300), result: r.ok ? 'ran' : 'refused',
        output: r.ok ? `${r.buf.length} bytes, from ${r.real}` : `${r.why}${r.seen ? ` (${r.seen})` : ''}` });
    } catch {}
    return send(res, 200, r.ok ? { ok: true, name: r.name, bytes: r.buf.length, data: r.buf.toString('base64') } : { ok: false, why: r.why });
  }

  // ── the Mac's ears: every session's `talk` (docs/mobile.md) ──────────────────
  // NOT JARVIS'S, and so not behind its switch. These used to live only under /api/jarvis/*,
  // which made switching Jarvis off — to be rid of its session — also take the talk button
  // off every session on the phone, a cost nothing on the switch said it had. Talking to a
  // session never goes through Jarvis: it needs whisper.cpp on this machine and the session.
  // `speak` rides beside `voice` because the phone's settings sheet reports both halves.
  //   `machine` is which computer it is about, by the label it pairs under: a phone can be
  // served by more than one, and "voice is not set up" is only useful with where to set it up.
  if (p === '/api/voice' && req.method === 'GET')
    return send(res, 200, { ok: true, voice: jarvis.voiceStatus(), speak: speech.status(), machine: P.selfLabel(peers()) });
  if (p === '/api/voice/hear') return hear(req, res, body);

  // ── Jarvis: the master of masters (docs/jarvis.md) ──────────────────────────
  // Three routes, all behind the same token as everything else. What Jarvis IS — its
  // project, its session, whether it can hear, what waits on a yes — comes from the one
  // place bin/fleet-jarvis reads it, so the phone and `fleet-jarvis status` cannot disagree.
  //   `voice` and `speak` are repeated here, and /api/jarvis/hear is /api/voice/hear under
  // its old name, for an installed phone whose client predates /api/voice (CLAUDE.md: a
  // PWA keeps its old client until it is relaunched). With Jarvis on, nothing it asks for
  // has moved; with Jarvis off it had no talk button to ask with.
  // SWITCHED OFF, EVERY JARVIS ROUTE IS A 404 and says why — not a 200 that describes an
  // absent Jarvis, which a client would draw as a band. /api/speak and /api/voice are NOT
  // among them: the play button and every session's talk are the phone's own features.
  // REVIEWS (lib/shots.mjs). /api/shots/media is the one route past the token gate above: a
  // <video> cannot send a bearer, so it carries the ticket the run read minted instead.
  //   A PAIRED HOST'S RUNS come through `peers` — null when there are none, or when this
  // request is itself a paired host's, which never fans out again (one hop).
  //   `req.client` IS NOT UNSET ON THE TICKETED ROUTE: Node's IncomingMessage has a
  // deprecated `client` alias for its socket, so `req.client || null` handed the media route a
  // Socket for a client. Nothing read it until a paired host's media needed to know whether
  // the request was signed. A session — a phone's or a signature's — is what made a client.
  if (p === '/api/shots' || p.startsWith('/api/shots/')) return shots.api(req, res, p, url, body, { send, serialize, audit: auditAppend, now, ip, client: req.session ? req.client : null, rp_id: scope.rp_id, clientLive: (id) => { if (id === localClient.id) return req.localTrust; const cl = clientById(id); return !!cl && !cl.revoked; }, peers: shotsPeers(req), pairScope: req.session ? peerScope(req) : null });
  if ((p === '/api/jarvis' || p.startsWith('/api/jarvis/')) && !jarvis.enabled())
    return send(res, 404, { ok: false, disabled: true, experimental: true, text: jarvis.DISABLED_WHY });
  if (p === '/api/jarvis' && req.method === 'GET') {
    const st = jarvisState();
    if (st.present && !resolveProject(st.project).t)
      return send(res, 200, { ok: true, ...st, present: false, why: `the marker names project '${st.project}', which is not registered — run: fleet-jarvis init` });
    return send(res, 200, { ok: true, voice: jarvis.voiceStatus(), speak: speech.status(), ...st });
  }

  // A TAPPED YES IS A DESTRUCTIVE TAP, so it carries a fresh passkey exactly as a tapped
  // stop does (§7): the yes is what lets Jarvis merge, push or delete. A NO needs nothing —
  // declining can only stop an action. Either way Jarvis is told, since it is waiting to be.
  //   What this does NOT make true: that every yes from the phone costs a Face ID. A yes
  // typed or spoken to Jarvis rides on the session's own unlock (see runVerb), which is the
  // owner's stated design — "spoken or tapped" — and is written down there rather than
  // implied here.
  if (p === '/api/jarvis/confirm') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const m = jarvis.readMarker();
    if (!m) return send(res, 409, { ok: false, text: 'there is no Jarvis on this machine — run: ghostfleet jarvis' });
    const id = typeof body.id === 'string' ? body.id : '';
    const ans = body.answer;
    if (!id || (ans !== 'yes' && ans !== 'no')) return send(res, 400, { ok: false, text: "send {id, answer: 'yes'|'no'} — the id is a proposal from GET /api/jarvis" });
    if (ans === 'yes') {
      const a = headerAssertion(req, c, `jarvis yes ${id}`);
      if (!a) return send(res, 401, { ok: false, text: 'a yes needs a fresh passkey assertion in X-Fleet-Assertion — it authorises Jarvis to do something on the confirm-list', needs: 'passkey' });
      if (a.why === 'purpose') return send(res, 400, purposeRefusal(a));
      if (a.error) return send(res, 401, { ok: false, text: a.error, needs: 'passkey' });
    }
    const r = jarvis.answer(id, ans === 'yes', 'phone');
    if (!r.ok) return send(res, 404, { ok: false, text: r.text });
    try { auditAppend({ ts: now(), client: req.client.id, ip, verb: 'jarvis_confirm', project: m.name, subject: id, result: 'ran',
                        confirmed: ans === 'yes' ? (req.localTrust ? 'local' : `passkey:${purposeOf(`jarvis yes ${id}`)}`) : null, output: `${ans} — ${r.summary}`.slice(0, 300) }); } catch {}
    inboxRow(proj(m.name), 'master', `${ans} to ${id} (${r.summary}) · from ${req.client.id}@${ip}`);
    const tell = ans === 'yes'
      ? `[fleet] The owner tapped YES on the phone for proposal ${id} (${r.summary}). Make that exact call now, then tell him in one line that it is done.`
      : `[fleet] The owner tapped NO on the phone for proposal ${id} (${r.summary}). Do not do it; acknowledge in one short line.`;
    let told = false;
    if (proj(m.name)) {
      const out = await serialize(() => callToolAsync('fleet_send', { project: m.name, session: 'master', prompt: tell }, { timeout: 30000 }));
      told = !(out && typeof out === 'object' && out.isError);
    }
    return send(res, 200, { ok: true, id, answer: ans, summary: r.summary, told });
  }

  if (p === '/api/jarvis/hear') return hear(req, res, body);

  // SPEAKING: the reverse of hearing, and optional in the same way (lib/speech.mjs). The
  // phone POSTs the words it wants read; the answer is the sentences, each with the voice
  // its language got, and synthesis of all of them starts now, in order. The phone then
  // GETs each sentence's audio by id, so the first one plays while the rest are still being
  // made. A 503 is the phone's cue to fall back to its own speechSynthesis.
  //   The words never reach the log: a sentence is logged by its id, its voice and its
  // length, which is what says which voice read it without saying what was read.
  //   A long reply is planned whole at the first tap: the first chunk's answer carries a `plan` id,
  // and each later chunk comes `more: true` with that id, so the Mac makes the reply in order from
  // the start. `{ stop: true, plan }` is the phone's stop, and cancels what that plan has left.
  if (p === '/api/speak' && req.method === 'POST') {
    const plan = typeof body.plan === 'string' ? body.plan.slice(0, 40) : '';
    if (body.stop === true) {
      const stopped = speech.cancel(plan);
      if (stopped) log(`speak: plan ${plan} stopped`);
      return send(res, 200, { ok: true, stopped });
    }
    const v = speech.status();
    if (!v.ready) return send(res, 503, { ok: false, text: v.why, needs: 'kokoro' });
    const text = typeof body.text === 'string' ? body.text.slice(0, 8000) : '';
    const items = speech.plan(text);
    if (!items.length) return send(res, 400, { ok: false, text: 'nothing speakable in that text' });
    const id = speech.prefetch(items, speakLog, { append: body.more === true, plan, total: Number(body.total) || 0 });
    log(`speak: ${items.length} sentence(s) planned${body.more === true ? ` (more${id ? '' : ', for a plan already replaced'})` : ''} — ${items.map(i => `${i.id.slice(0, 8)}=${i.voice}`).join(' ')}`);
    return send(res, 200, { ok: true, plan: id, sentences: items.map(({ id, lang, voice, text }) => ({ id, lang, voice, text })) });
  }
  if (p.startsWith('/api/speak/') && req.method === 'GET') {
    const id = p.slice('/api/speak/'.length);
    if (!speech.validId(id)) return send(res, 400, { ok: false, text: 'not a sentence id' });
    const pending = speech.audio(id, speakLog, { plan: (url.searchParams.get('plan') || '').slice(0, 40) });
    if (!pending) return send(res, 404, { ok: false, text: 'unknown sentence — POST /api/speak first' });
    let r;
    // A sentence asked for ahead, as part of a reply that has since been stopped or replaced, is a
    // 409: nobody is waiting for it, and it is not Kokoro failing.
    try { r = await pending; } catch (e) {
      if (e && e.superseded) return send(res, 409, { ok: false, text: e.message });
      return send(res, 503, { ok: false, text: String((e && e.message) || e), needs: 'kokoro' });
    }
    let wav;
    try { wav = fs.readFileSync(r.path); } catch { return send(res, 410, { ok: false, text: 'that audio was pruned — POST /api/speak again' }); }
    // Private and long-lived: the id is a hash of the words and the voice, so the bytes
    // behind it never change, and only this device's session could fetch them.
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'private, max-age=86400' });
    return res.end(wav);
  }

  // ── writes ────────────────────────────────────────────────────────────────
  // A WRITE CHANGES WHAT THE KEPT READS SAID. Whatever this request does — a send, a stop, a
  // pause, a spawn, an answer, a sign-in finished — the grid of the fleet it names is dropped
  // when it has been answered, and its sign-ins are due, so the read that follows it runs
  // again. A project this machine cannot place (another machine's, or none named) does that to
  // every fleet: a read too many is the cheap mistake, and a grid from before the write is not.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const named = String((body && ((body.args && body.args.project) || body.project)) || '');
    res.on('finish', () => {
      const t = named ? projects().find(x => x.name === named) : null;
      gridDrop(t ? t.sock : '');
      loginsDrop(t ? t.sock : '');
      digestKept = null;
    });
  }
  if (p === '/api/term' || p === '/api/term/enable' || p === '/api/term/open') return termRoutes(p, req, res, body, c, ip);
  if (p === '/api/update') return updateRoutes(req, res, body, ip);

  if (p === '/api/verb') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    if (body.tool === 'fleet_account_login_start') {
      const r = await serialize(async () => {
        let result;
        try { result = await startAccountLogin(shownTo(req), body.args || {}); }
        catch { result = { status: 500, json: { ok: false, text: 'could not start account sign-in' } }; }
        auditAppend({ ts: now(), client: req.client.id, ip, verb: 'fleet_account_login_start',
          project: shownTo(req).some(t => t.name === body.args?.project) ? body.args.project : null,
          result: result.json.ok ? 'ran' : 'refused', output: result.json.text });
        return result;
      });
      return send(res, r.status, r.json);
    }
    if (body.tool === 'fleet_login_finish' || body.tool === 'fleet_account_login_finish') {
      const a = req.client.pair ? null : headerAssertion(req, c, 'finish login');
      if (a?.why === 'purpose') return send(res, 400, purposeRefusal(a));
      if (!req.client.pair && (!a || a.error))
        return send(res, 401, { ok: false, needs: 'passkey', text: 'finishing a login needs a fresh passkey assertion' });
      const r = await serialize(async () => {
        let result;
        try { result = body.tool === 'fleet_account_login_finish'
          ? await finishAccountLogin(shownTo(req), body.args || {}, loginRecords(shownTo(req)))
          : await finishLogin(shownTo(req), body.args || {}); }
        catch { result = { status: 500, json: { ok: false, text: 'could not finish login' } }; }
        auditAppend({ ts: now(), client: req.client.id, ip, verb: body.tool,
          project: shownTo(req).some(t => t.name === body.args?.project) ? body.args.project : null,
          subject: /^[a-f0-9]{32}$/.test(String(body.args?.id || '')) ? body.args.id : '-',
          ...(req.client.pair ? { via: 'pair', origin_host: req.client.pair.label, origin_client: req.client.onBehalf } : { confirmed: req.localTrust ? 'local' : 'passkey:finish login' }),
          result: result.json.ok ? 'ran' : 'refused', output: result.json.text });
        return result;
      });
      return send(res, r.status, r.json);
    }
    const tool = typeof body.tool === 'string' ? body.tool : '';
    const v = TOOLS_ALLOWED[tool];
    if (!v) {
      const b = buildArgs(tool, body.args, peerScope(req));
      return send(res, b.status || 400, { ok: false, text: b.error });
    }
    // The destructive verbs' fresh assertion travels in a header (web/api.js), verified
    // here against a challenge we issued and have not seen before.
    const assertion = headerAssertion(req, c, verbPurpose(tool, body.args));
    if (assertion?.why === 'purpose') return send(res, 400, purposeRefusal(assertion));
    const go = () => runVerb({ tool, rawArgs: body.args, client: req.client, ip, session: req.session, assertion });
    const r = v.lane === 'answer' ? await answerLane(go) : v.write ? await serialize(go) : await go();
    return send(res, r.status, r.json);
  }

  if (p === '/api/ghosts' || p.startsWith('/api/ghosts/')) return ghostRoutes(p, req, res, body, c, ip);
  if (p === '/api/ui-mode') return uiModeRoute(req, res, body, ip);

  // Automations (lib/automations.mjs) answer their own routes, a 404 when switched off.
  // The assertion is a function because reading it spends its challenge: only a save or a run
  // that needs one asks.
  const ar = await automations.route({ method: req.method, p, body, client: req.client, assertion: (want) => headerAssertion(req, c, want) });
  if (ar) return send(res, ar.status, ar.json);

  return send(res, 404, { ok: false, text: `no such endpoint: ${p}` });
}

// ── WHICH APP THE OWNER USES: Ghosts (only the ghosts) or Ghostfleet (everything) ──────────
// Kept HERE rather than in the browser, so the phone and the desktop open on the same one
// (web/ui/mode.jsx). One file, because fleet-serve has one owner; the team app keeps it per user.
// Absent is "has not chosen", and stays absent until the owner switches: nobody is asked, and the
// default they get meanwhile (lib/ui-mode.mjs) is never written down as if they had picked it. A
// paired host is another machine with its own owner and its own answer.
const UI_MODE = path.join(CFG_HOME, 'ui-mode');
function uiModeNow() { try { return knownMode(fs.readFileSync(UI_MODE, 'utf8').trim()); } catch { return null; } }
async function uiModeRoute(req, res, body, ip) {
  if (req.client.pair) return send(res, 403, { ok: false, text: 'which app this owner uses is chosen on their own machine' });
  // { mode, chosen }: the app to open, and whether the owner picked it or it is the default.
  if (req.method === 'GET') return send(res, 200, { ok: true, ...saysMode(uiModeNow()) });
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'GET or POST' });
  const mode = body && body.mode;
  if (!knownMode(mode)) return send(res, 400, { ok: false, text: "mode is 'ghostfleet' or 'ghosts'" });
  fs.mkdirSync(CFG_HOME, { recursive: true });
  const tmp = `${UI_MODE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${mode}\n`, { mode: 0o600 }); fs.renameSync(tmp, UI_MODE);
  auditAppend({ ts: now(), client: req.client.id, ip, verb: 'ui_mode', subject: mode, ...(req.localTrust ? { confirmed: 'local' } : {}), result: 'ran', output: '' });
  return send(res, 200, { ok: true, mode });
}

// ── GHOSTS (lib/ghosts.mjs, web/ui/ghosts.jsx, bin/fleet-ghost) ──────────────────────
// Every route is lib/ghosts.mjs's own; this only says who is asking, and on which machine.
//   `caller` is the fleet session fleet-ghost ran in (its body's `by`), believed only on a local
// request, where it can only come from a process of the owner's anyway: it is what keeps a ghost
// from removing itself or the principal (lib/ghosts.mjs mayRemove), not an authority.
//
// ACROSS A PAIRING (PAIRED HOSTS above), one Ghosts screen holds both machines' ghosts:
//   THE ROSTER      GET /api/ghosts here asks each paired machine for its own at the same moment
//                   and lists them after this machine's, each with its machine. A machine that
//                   does not answer is one entry, offline since when, never left out
//   ITS CHAT        a paired machine's ghost is addressed `<ghosts project>@<key>` like any of
//                   its projects, so its conversation, a message and a photo take the hop every
//                   shared project takes (proxyRemote), with no second path to keep in step
//   ITS VERBS       a POST naming `host` is forwarded signed when lib/ghosts.mjs PAIR_VERBS has
//                   it, and refused HERE, by the setting's name, when it does not — so a refusal
//                   costs no round trip and says where the setting lives. The paired machine
//                   asks the same list again before it serves (pairAllows): neither side alone
//                   decides what a ghost elsewhere may be told to do
//   THE PASSKEY     a ghost's introduction starts its session with its last answer, which takes
//                   a fresh passkey on the machine it runs on. A passkey works only where it was
//                   made, so for a ghost on a paired machine it is checked HERE, before the hop,
//                   and that machine takes the signed request in its place — the shape a pending
//                   login's finish already has. Nothing else that needs one crosses
//   ITS SCOPE       the ghosts project's own pair setting, as for every project (fleet-project
//                   … pair): hidden, a paired machine is answered as if ghosts did not cross at
//                   all, in the words any route outside the pairing gets
//   BOTH AUDITS     this host records that it forwarded (or refused), the other that it ran
//   A SESSION AS A GHOST (lib/ghost-links.mjs) crosses when its own project does, as well as the ghosts':
//                   the row carries that project's address, `<project>@<key>`, and its chat is that
//                   project's session, with what already crosses to it and nothing more. So its Stop does not
//                   (no project's does), nor an answer to Claude's own question, nor making it, changing it
//                   and turning it back. A project kept from paired machines has no row and is not named
//   ...AND ONLY TO A MACHINE THAT ASKS FOR THEM (GHOSTS_ASK). One from before this gives every row the
//                   ghosts' address, so the session's would have opened a chat that is not its own
// With no paired machine nothing here changes: no field is added to the roster's answer.
const GHOST_FAN_TIMEOUT = 5000;
const GHOSTS_ASK = '/api/ghosts?sessions=1';
// What a session's fleet may take of that, so that one slow project does not cost the other machine all of this
// one's ghosts: past it the row is there, not read, and the run it was waiting on serves the next read.
const LINK_LOOK_MS = 2000;
// What each verb that stays home changes, in the words the refusal says it with.
const GHOST_SETTING = {
  new: 'making and starting a ghost in one step', edit: 'a ghost\'s name, colour and what it is for', principal: 'which ghost stays up',
  heartbeat: 'a ghost\'s check-in', 'routine-add': 'a ghost\'s routines', 'routine-remove': 'a ghost\'s routines', remove: 'removing a ghost',
  ask: 'a ghost\'s own questions', 'guard-check': 'what a ghost is allowed to run', guard: 'Ask me first',
  'rule-add': 'a ghost\'s rules', 'rule-propose': 'a ghost\'s rules', 'rule-confirm': 'a ghost\'s rules', 'rule-remove': 'a ghost\'s rules',
  'allow-remove': 'what a ghost may do without asking', 'skill-remove': 'a ghost\'s skills', hand: 'what one ghost hands another',
  computer: 'Use this computer', skip: 'Skip permissions',
  // The screen of the machine a ghost runs on is that machine's to give, and its checks are asked
  // there by the ghost's own tool, never across.
  screen: 'Use the screen', 'screen-check': 'what a ghost may press on the screen',
  // A Mac's setup makes an app there and opens its System Settings: a press for whoever sits at it.
  'screen-setup': 'setting up Use the screen',
  // A ghost's sign-ins live with the machine it runs on, and their values never leave it: the
  // records, the password managers that keep them, and the fill its browser asks for.
  signins: 'a ghost\'s sign-ins', 'signin-save': 'a ghost\'s sign-ins', 'signin-remove': 'a ghost\'s sign-ins', 'signin-forget': 'a ghost\'s sign-ins',
  sources: 'where sign-ins are kept', 'source-save': 'where sign-ins are kept',
  'browser-signins': 'a ghost\'s sign-ins', 'browser-fill': 'what a ghost\'s browser signs in with',
  // The doors texts come in by, and whether a Mac's Messages is read, are that machine's own.
  sms: 'the doors texts come in by', 'sms-token': 'the doors texts come in by', 'sms-token-revoke': 'the doors texts come in by',
  'sms-mac': 'whether a Mac\'s Messages is read for sign-in codes',
  // Whether a ghost has a browser of its own, and what it may press there, are its machine's; only
  // the owner's hands on it (browser-show, browser-hide, the answer to its ask) cross.
  browser: 'Use a browser', 'browser-check': 'what a ghost\'s browser may press',
  // Which session is a ghost is said on the machine that session runs on.
  link: 'making a session a ghost', 'link-edit': 'a ghost\'s name, colour and what it is for', unlink: 'turning a ghost back into a session',
  // Its own tools' and its own questions': asked by its session on the machine it runs on.
  watch: 'what a ghost watches', 'ask-withdraw': 'a ghost\'s own questions',
  learn: 'whether a ghost learns from corrections',
};
// The deps every ghost route takes, for the client that asked. `pair`: a paired machine's request,
// whose rows say which machine and which of its clients, and whose passkey that machine checked.
function ghostDeps(req, c, ip, caller, gated = null) {
  const pair = req.client.pair;
  return {
    auto: automations, client: req.client, caller, serialize,
    // The origin the phone reaches this server at: an iPhone's door for texts is <origin>/api/sms.
    origin: connect.baseUrl((c.origins || [])[0]),
    // The ports this server answers on: a ghost's request to one of them is the ghost answering
    // for the owner, which Ask me first refuses outright (lib/ghost-guard.mjs protectHttp).
    ports: [...new Set([...heardOn, req.socket.localPort, listening?.port, c.port || 8787].filter(Boolean))],
    // An answer in a ghost's question box goes to the ghost the way the composer's message does:
    // this request's own fleet_send, audited as one.
    send: async (t, slug, prompt, more = {}) => {
      // `app`: the machine's own words, asked for by a ghost's tool and not by anyone's tap (a watch that
      // ended, lib/ghosts.mjs watchPage). Not marked as the owner speaking, as an automation is not; and it
      // starts no new task, so a ghost whose last one shipped still gets it.
      const v = await runVerb({ tool: 'fleet_send', rawArgs: { project: t.name, session: slug, prompt, ...(more.after_turn ? { after_turn: true } : {}), ...(more.app ? { anyway: true } : {}) }, client: more.app ? { ...req.client, app: true } : req.client, ip, session: req.session, assertion: null });
      return { ok: v.status < 400 && v.json?.ok !== false, text: v.json?.text };
    },
    // ...and its Stop is the session's, the same way.
    interrupt: async (t, slug) => {
      const v = await runVerb({ tool: 'fleet_interrupt', rawArgs: { project: t.name, session: slug }, client: req.client, ip, session: req.session, assertion: null });
      return { ok: v.status < 400 && v.json?.ok !== false, text: v.json?.text };
    },
    grid: (t) => gridJson(t),
    assertion: pair ? () => ({ purpose: 'pair' }) : (want) => headerAssertion(req, c, want),
    // The owner's switches (lib/ghosts.mjs PASSKEY_ON): a passkey touched now, which local trust
    // never answers. A paired machine has none to give here (they stay home, GHOST_SETTING).
    passkey: pair ? () => null : (want) => freshPasskey(req, c, want),
    audit: (row) => auditAppend({ ts: now(), client: req.client.id, ip, verb: row.verb, project: ghosts.projectName(), subject: row.subject,
      ...(caller ? { by: `${caller.sock}/${caller.slot}` } : {}),
      // A switch turned on with a passkey touched now says so (lib/ghosts.mjs route), like the
      // other passkey-gated routes' rows; local trust is what this request also had, not what let it.
      ...(pair ? { via: 'pair', origin_host: pair.label, origin_client: req.client.onBehalf }
        : typeof row.confirmed === 'string' && row.confirmed.startsWith('passkey:') ? { confirmed: row.confirmed }
        // What the shared gate let it through with (gateWindow, sms-token below): its own word.
        : gated ? { confirmed: gated }
        : req.localTrust ? { confirmed: 'local' } : {}),
      result: row.ok ? 'ran' : 'refused', output: String(row.output || '').slice(0, 500) }),
  };
}
async function ghostRoutes(p, req, res, body, c, ip) {
  if (req.client.pair) return ghostPairServe(p, req, res, body, c, ip);
  if (p === GV.OPEN_PATH) return viewOpen(p, req, res, body || {}, c, ip);
  if (req.method === 'POST' && body && body.host != null && body.host !== '') return ghostForward(p, req, res, body, c, ip);
  const by = req.localTrust && body && body.by && typeof body.by === 'object' ? body.by : null;
  const caller = by && typeof by.sock === 'string' && typeof by.slot === 'string' && by.sock && by.slot ? { sock: by.sock, slot: by.slot } : null;
  // A KEY FOR THE DOOR TEXTS COME IN BY (lib/otp-sms.mjs sms-token) IS ONE OF THE LASTING THINGS
  // (gateWindow): a bearer that works off this machine until it is revoked, and posts a text into a
  // sign-in. So on local trust it is made alone only on an empty install, and after the first passkey
  // with one touched for 'sms-token' now, whose word its row writes. A ghost that names itself (`by`)
  // is left to the verb's own refusal (ownerOnly), which says it is a ghost's to ask for, not a
  // passkey's. A session's request is left as it was: its sign-in was a passkey.
  let gated = null;
  if (req.method === 'POST' && p === '/api/ghosts/sms-token' && req.localTrust && !caller) {
    const g = gateWindow(req, res, c, ip, 'sms-token', 'ghost_sms_token', 'making a key for texts', '', '');
    if (!g) return;
    gated = g.first ? null : g.confirmed;
  }
  const own = await linkRoutes(p, req, body, c, ip, caller);
  if (own) return send(res, own.status, own.json);
  // Asked of every paired machine at the moment this one reads its own, not after.
  const fan = req.method === 'GET' && p === '/api/ghosts' ? fanOut(GHOSTS_ASK, req, GHOST_FAN_TIMEOUT) : null;
  const r = await ghosts.route({ method: req.method, p, body, deps: ghostDeps(req, c, ip, caller, gated) });
  if (req.method === 'POST' && r.status < 400) { gridDrop(); digestKept = null; }
  if (fan && r.status === 200) return send(res, 200, mergeGhosts(await withLinked(r.json), await fan));
  if (req.method === 'GET' && p === '/api/ghosts' && r.status === 200) return send(res, 200, await withLinked(r.json));
  return send(res, r.status, r.json);
}
// ── A SESSION AS A GHOST (lib/ghost-links.mjs) ───────────────────────────────────────────────
//   GET  /api/ghosts/sessions    the leads that are open here and can become one
//   POST /api/ghosts/link        { project, name, color, about }
//   POST /api/ghosts/link-edit   { slug, patch: { name, color, about } }
//   POST /api/ghosts/unlink      { slug }
// The owner's, all of them: a ghost that names itself (`by`) is refused. NO PASSKEY, because nothing starts
// or stops and nothing is handed over: a message to that session takes none today, and this is less.
// The projects are the ones this server shows (shownToPhone), so Jarvis's own is not among them while
// Jarvis is off.
function linkWhere() {
  let t = null;
  try { t = ghosts.ghostsProject(); } catch {}
  return { home: ghosts.ghostsHome(), cfg: t ? t.cfg : cfgFor(ghosts.wantProfile()), ghostSock: t ? t.sock : '' };
}
const linkGrid = (t, opt) => gridJson(t, '', opt);
const linkGridSoon = (t, opt) => new Promise((done) => {
  const late = setTimeout(() => done({ error: 'its fleet has not answered yet' }), LINK_LOOK_MS);
  linkGrid(t, opt).then(done, (e) => done({ error: e.message })).finally(() => clearTimeout(late));
});
// `list` is the projects whoever asks may be told about (shownTo), so a session of one kept from a paired machine
// has no row there, and the address a row carries is the one that machine's requests will find.
async function withLinked(j, list = shownToPhone(), pair = false) {
  try {
    const where = linkWhere();
    const rows = await links.linkedRows({ where, list, grid: pair ? linkGridSoon : linkGrid, taken: j.ghosts.map(g => g.slug) });
    // `from_session`: New ghost has a session to offer. Left out when it has none, as with the rows, and to a paired
    // machine, which cannot make one here.
    return { ...j, ...(rows.length ? { ghosts: [...j.ghosts, ...rows] } : {}), ...(!pair && links.mayOffer({ where, list, rows: scanFleet() }) ? { from_session: true } : {}) };
  } catch (e) { log(`ghosts: the sessions that are ghosts are left out of the list: ${e.message}`); return j; }
}
async function linkRoutes(p, req, body, c, ip, caller) {
  const verb = p.slice('/api/ghosts/'.length);
  const look = verb === 'sessions' && req.method === 'GET';
  if (!look && !(req.method === 'POST' && links.LINK_VERBS.includes(verb))) return null;
  const where = linkWhere(), list = shownToPhone();
  if (look) return { status: 200, json: { ok: true, sessions: await links.openLeads({ where, list, grid: linkGrid }) } };
  const { audit } = ghostDeps(req, c, ip, caller);
  const row = (subject, ok, output) => audit({ verb: `ghost_${verb.replace('-', '_')}`, subject, ok, output });
  try {
    if (caller) throw Object.assign(new Error('only the owner says which session is a ghost, from the Ghosts screen'), { status: 403 });
    const existing = ghosts.list();
    const g = await serialize(async () => (verb === 'link' ? links.link(body, { where, list, grid: linkGrid, existing, ensure: ghosts.ensureProject })
      : verb === 'link-edit' ? links.editLink(body, { where, existing }) : links.unlink(body, { where })));
    const text = verb === 'link' ? `${g.name} is a ghost: the same session, unchanged` : verb === 'link-edit' ? `${g.name} is changed` : `${g.name} is a plain session again, unchanged`;
    row(g.slug, true, text);
    return { status: 200, json: { ok: true, ghost: { slug: g.slug, name: g.name, color: g.color, about: g.about }, text } };
  } catch (e) {
    row(typeof body?.slug === 'string' ? body.slug.slice(0, 64) : '-', false, e.message);
    return { status: e.status || 500, json: { ok: false, text: e.message || 'internal error' } };
  }
}
// This machine's roster with each paired machine's after it. This machine's rows keep their order
// and their bare slugs, so nothing a one-machine screen keyed on moves.
function mergeGhosts(local, fan) {
  if (!fan) return local;
  const v = peers();
  const self = P.selfLabel(v);
  const rows = local.ghosts.map(g => ({ ...g, host: self, host_key: '' }));
  const hosts = [{ key: '', label: self, self: true, online: true, n: local.ghosts.length, memory: local.memory || null }];
  for (const { peer, r, kept } of fan) {
    const roster = (x) => (x?.status === 200 && x.json && Array.isArray(x.json.ghosts) ? x.json : null);
    let j = roster(r);
    const answered = !!r.status && !peerAway(peer);
    // ANSWERED WITH NO GHOSTS FOR THIS HOST — it keeps them from paired machines, or it is a
    // daemon from before they crossed: not on this screen at all, and not offered for a new one.
    if (!j && answered) continue;
    // SLOW IS NOT GONE (mergeProjects): a machine that timed out keeps its ghosts from its last
    // good answer, by the same rule, rather than its rows flipping to one and back.
    if (!j && kept && roster(kept.r)) { if (timedOut(r) && (peerThere(peer) || Date.now() - kept.at < 60000)) j = roster(kept.r); }
    // Down, and the last answer it gave said it offers none: still nothing to show.
    else if (!j && kept) continue;
    // There, or not asked before, and late: it is not said to be offline, and its ghosts come with the next read.
    if (!j && !peerAway(peer)) { const l = peerLive.get(peer.key); hosts.push({ key: peer.key, label: peer.label, self: false, online: l ? l.online : null, memory: null }); continue; }
    if (!j) {
      const seen = seenAt(peer.key) || peer.created || 0;
      hosts.push({ key: peer.key, label: peer.label, self: false, online: false, last_seen: seen, last_seen_ago: A.ago(seen) });
      continue;
    }
    hosts.push({ key: peer.key, label: peer.label, self: false, online: true, n: j.ghosts.length, memory: peerMemory(j.memory) });
    const project = P.joinAddr(typeof j.project === 'string' && j.project ? j.project : 'ghosts', peer.key);
    // A session as a ghost has its own project's address. One that says none has nowhere to open, and the
    // ghosts' address would open somebody else's chat, so it is left out.
    for (const g of j.ghosts) {
      if (!g || typeof g.slug !== 'string' || (g.linked && (typeof g.project !== 'string' || !g.project))) continue;
      rows.push({ ...g, project: g.linked ? P.joinAddr(g.project, peer.key) : project, host: peer.label, host_key: peer.key });
    }
  }
  return { ...local, ghosts: rows, hosts };
}
// HOW MUCH ROOM THE OTHER MACHINE HAS, as its own roster said (lib/ghosts.mjs memoryOf): figures
// and flags only, copied by name, so a peer's answer puts nothing on this screen but what the screen
// draws for its own machine. Without one (a daemon from before memory decided) it is not offered
// as full, and its heading says nothing about room.
const PEER_MEMORY = { known: 'boolean', full: 'boolean', why: 'string', scope: 'string', used: 'number', left: 'number',
  estimate: 'number', reserve: 'number', running: 'number', measured: 'number', fits: 'number', cap: 'number' };
function peerMemory(m) {
  if (!m || typeof m !== 'object') return null;
  const out = {};
  for (const [k, type] of Object.entries(PEER_MEMORY)) if (typeof m[k] === type && (type !== 'string' || m[k].length <= 16)) out[k] = m[k];
  return out;
}
// A ghost verb for a paired machine's ghost: refused here when it is a setting, forwarded signed
// when it is not, audited here either way.
async function ghostForward(p, req, res, body, c, ip) {
  const verb = p.slice('/api/ghosts/'.length);
  const key = String(body.host);
  const peer = peers().peers.find(x => x.key === key);
  if (!peer) return send(res, 404, { ok: false, text: `'${key.slice(0, 24)}' is not a host paired with this one (fleet-serve pairs lists them)` });
  const slug = typeof body.slug === 'string' ? body.slug.slice(0, 64) : '-';
  const row = (result, output, more = {}) => auditAppend({ ts: now(), client: req.client.id, ip, verb: `ghost_${verb.replace('-', '_')}`,
    project: P.joinAddr(ghosts.projectName(), peer.key), subject: slug, via: 'proxy', host: peer.label, ...more, result, output: String(output || '').slice(0, 500) });
  // 400, NOT 403, as proxyRemote says: a refusal about WHERE a ghost runs must not read, on the
  // phone, as this session being dead.
  if (req.method !== 'POST' || !ghosts.PAIR_VERBS.has(verb)) {
    const what = GHOST_SETTING[verb];
    const text = what ? `${what} is a setting of the ghost on ${peer.label}, and settings stay with the machine a ghost runs on — change this on ${peer.label}`
      : `no such endpoint: ${p}`;
    row('refused', text);
    return send(res, what ? 400 : 404, { ok: false, remote: true, setting: !!what, host: peer.label, host_key: peer.key, text });
  }
  const starts = verb === 'setup' && body.answer && body.answer.step === 'role';
  if (starts) {
    const a = headerAssertion(req, c, 'setup ghost');
    if (a?.why === 'purpose') { row('refused', a.error); return send(res, 400, purposeRefusal(a)); }
    if (!a || a.error) {
      row('refused', 'no fresh passkey');
      return send(res, 428, { ok: false, needs: 'passkey', text: a?.error || `this starts a session on ${peer.label}, so it needs a fresh passkey assertion in X-Fleet-Assertion, checked here where the passkey was made` });
    }
  }
  const { host, by, ...out } = body;
  const r = await callPeer(peer, { method: 'POST', pathq: p, body: out, onBehalf: req.client.local ? 'localhost' : req.client.id,
                                   timeout: verb === 'setup' || verb === 'start' ? 90000 : 30000 });
  const said = (r.json && (r.json.text || r.json.error)) || r.error || '';
  row(!r.status ? 'unreachable' : r.status < 400 ? 'ran' : 'refused', said, starts ? { confirmed: req.localTrust ? 'local' : 'passkey:setup ghost' } : {});
  if (!r.status) return send(res, 502, { ...noAnswer(peer, r), host_key: peer.key });
  if (unpairedThere(r)) return send(res, 502, { ok: false, host: peer.label, text: `${peer.label} no longer accepts this host's pairing (${r.json.text}). Unpair it here: fleet-serve unpair ${peer.key}` });
  if (r.status === 401 || r.status === 403) return send(res, 502, { ok: false, host: peer.label, host_key: peer.key, text: `${peer.label} refused it: ${String(said || `HTTP ${r.status}`).slice(0, 300)}` });
  let j = r.json && typeof r.json === 'object' && !Array.isArray(r.json) ? { ...r.json, host: peer.label, host_key: peer.key } : { ok: false, text: String(r.text || '').slice(0, 300) };
  if (j.ghost && typeof j.ghost === 'object') j.ghost = { ...j.ghost, host: peer.label, host_key: peer.key };
  if (p === GV.OPEN_PATH && r.status === 200 && typeof j.ticket === 'string') j.ticket = viewRemoteTicket(req, peer, j.ticket, slug);
  return send(res, r.status, j);
}
// THE OTHER MACHINE'S SIDE: a paired host's request, signed and already inside the pairing
// (pairAuth asked pairAllows: the roster or a PAIR_VERBS verb, nothing else). Its scope is the
// ghosts project's pair setting, or before there is one, the profile's default it will be made in.
function ghostsShared(req) {
  const sc = peerScope(req);
  let t = null;
  try { t = ghosts.ghostsProject(); } catch { return false; }
  return t ? sc.sees(t) : !sc.profileHidden(ghosts.wantProfile());
}
async function ghostPairServe(p, req, res, body, c, ip) {
  if (!ghostsShared(req)) return send(res, 403, { ok: false, text: notForPair(req.method, p) });
  // ONE HOP, as pairAuth keeps it for projects: a request that names a machine has been
  // forwarded once already, and is never forwarded again.
  if (body && body.host != null && body.host !== '') return send(res, 403, { ok: false, text: 'a paired host asks about this host\'s own projects; a request is never forwarded a second time' });
  if (p === GV.OPEN_PATH) return viewOpen(p, req, res, body || {}, c, ip);
  const r = await ghosts.route({ method: req.method, p, body: body || {}, deps: ghostDeps(req, c, ip, null) });
  if (req.method === 'POST' && r.status < 400) { gridDrop(); digestKept = null; }
  // Where the ghosts live on this disk is this machine's business; the rest is the roster.
  if (req.method === 'GET' && r.status === 200) { const { home, ...j } = r.json; return send(res, 200, new URLSearchParams(String(req.url).split('?')[1]).get('sessions') === '1' ? await withLinked(j, shownTo(req), true) : j); }
  return send(res, r.status, r.json);
}

// The X-Fleet-Assertion header, verified. Shared by /api/verb and Jarvis's yes: one
// implementation, so the second factor on a tapped yes cannot end up weaker than the one on
// a tapped stop. null = no header at all.
//   `want` is the ROUTE's purpose, and every caller names one (assertionPurpose): an assertion
// touched for anything else is refused (`why: 'purpose'`, which each route answers with a 400 that
// asks for the passkey again), and what comes back is the route's word, so every audit row writes
// what the route is, never what the caller said it was.
function headerAssertion(req, c, want) {
  if (req.localTrust) return { purpose: 'local', local: true };
  const hdr = req.headers['x-fleet-assertion'];
  if (!hdr) return null;
  let parsed;
  try { parsed = JSON.parse(Array.isArray(hdr) ? hdr[0] : hdr); }
  catch { return { error: 'X-Fleet-Assertion is not JSON' }; }
  const r = verifyAssertion(parsed, c, req.ls);
  // An assertion signed by a DIFFERENT enrolled client is not this session's
  // confirmation: the token and the fingerprint have to be the same person.
  if (r.error) return { error: r.error };
  if (r.client.id !== req.client.id) return { error: 'that assertion belongs to another enrolled client' };
  return assertionPurpose(r, want) || { purpose: purposeOf(want), uv: r.uv };
}
// THE PURPOSE IS THE ROUTE'S (N6). It travels beside the signature, not inside it: the challenge
// is fetched before the tap (web/passkey.js prepareFresh, because WebKit keeps a tap's activation
// only when nothing is awaited inside it), so no challenge can be minted for one purpose. What
// binds a purpose to a route is that the route names the one it takes and refuses every other,
// and that the route's word, not the caller's, is what is written down. A route that forgot to
// name one is refused too, rather than taking any.
const purposeOf = (want) => String(want || '').slice(0, 40);
function assertionPurpose(r, want) {
  const w = purposeOf(want);
  if (!w) return { error: 'this route names no purpose for a passkey, so it takes none' };
  if (r.purpose !== w) return { error: `that passkey was touched for something else ('${String(r.purpose || '').slice(0, 40) || 'nothing'}'), not for '${w}' — touch it again for this`, why: 'purpose' };
  return null;
}
// The answer to an assertion made for another purpose: a 400, not a 401 (the session is fine, and
// web/api.js locks the app on a 401), which says so and asks for the passkey again.
const purposeRefusal = (a) => ({ ok: false, needs: 'passkey', why: 'purpose', text: a.error });
// A verb's purpose, as the phone names it (web/src/adapter.js verb): the tool and what it acts on.
const verbPurpose = (tool, args) => { const a = args && typeof args === 'object' ? args : {}; return `${tool} ${a.session || a.name || a.path || ''}`.trim(); };

// ── TERMINAL: a real shell from the web client, inside the fleet's own tmux ─────
// Whoever can send a prompt can already ask that session to run commands. Terminal
// and editor therefore use chat authorization: no device switch or second assertion.
// A short-lived one-use ticket binds the upgrade to that exact session (or the direct
// local connection), and paired callers carry a signed pairing plus on-behalf identity.
// Host and Origin are checked on every upgrade. Keystrokes, not output, reset the
// terminal's idle close, and session revocation also ends the connection.
//
// And it is never a shell of its own: it attaches to a fleet TAB (bin/fleet-tab's
// `_term-<project>`), so the desk sees the same session the phone is typing into.
//
// NOTHING A TERMINAL PRINTS IS LOGGED. serve.log gets one line when one opens and one when
// it closes, with byte counts. Not the bytes, not tmux's stderr beyond its first line, and
// not the ticket (it rides in the query string, and only the path is ever logged).
const TERM_TICKET_TTL = 30;
const TERM_MAX_PER_CLIENT = 4;
const TERM_MAX_MESSAGE = 1 << 20;          // a 1 MB paste is plenty; a browser sends less
const TERM_PING_MS = 30_000;               // a phone that slept leaves a socket nobody will close
const tickets = new Map();                 // sha(ticket) -> { client, project, sock, session, cols, rows, exp }
const terms = new Set();                   // the live bridges, for the per-client cap and shutdown

const termIdle = (c = loadConfig()) => Math.max(10, Number(c.terminal_idle) || 900);
const termSize = (n, lo, hi, dflt) => (Number.isInteger(n) && n >= lo && n <= hi ? n : dflt);

// The tab itself: bin/fleet-tab, not a second copy of its naming rule. -d because this
// call has no client of its own to move — and without it fleet-tab's switch-client would
// grab whoever IS attached to the fleet at the desk and drop them into the new tab.
//   KIND IS term OR edit, AND NOTHING ELSE. The editor is the desk's Ctrl-n tab — neovim on
// the folder, with lib/nvim-copy-on-select.lua — made by the same script, so it is a fleet
// tab like the terminal and goes through every gate above it. It is not a second way to a
// shell: `:terminal` inside nvim is one, which is exactly why it gets the terminal's gates
// rather than lighter ones of its own.
//   With no editor installed fleet-tab says so on the desk's status line, where nobody at a
// phone will read it, and exits 1 with nothing on stderr — so the words are said here.
const TERM_KINDS = { term: 'terminal', edit: 'editor' };
function ticketCaller(req) {
  return req.localTrust ? { local: true }
    : req.client.pair ? { pair: req.client.pair.id, onBehalf: req.client.onBehalf }
    : { sessionHash: sha256((req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()) };
}
function ticketCallerLive(t) {
  if (t.local) return localTrustOn();
  if (t.pair) {
    const peer = peers().peers.find(p => p.id === t.pair);
    const project = projects().find(p => p.name === t.project && p.sock === t.sock);
    return !!peer && !!project && pairScope(projects(), peer).sees(project);
  }
  const s = sessions.get(t.sessionHash);
  return !!s && s.client === t.client && s.exp > now() && sessionClientLive(s);
}

// The browser connects only to the host that authenticated it. That host spends its
// own ticket and signs the remote upgrade; the remote checks both the pairing and
// on-behalf caller against its ticket. Raw frames retain WebSocket masking end to end.
function relayTermUpgrade(req, sock, t, refuse) {
  const peer = peers().peers.find(p => p.id === t.remote.peer);
  if (!peer) return refuse(403, 'the host is no longer paired');
  const u = new URL(t.kind === 'view' ? GV.WS_PATH : '/api/term/ws', peer.url);
  if (t.kind === 'view') u.searchParams.set('slug', t.slug);
  u.searchParams.set('ticket', t.remote.ticket);
  const pathq = u.pathname + u.search;
  const headers = { host: u.host, origin: u.origin, connection: 'Upgrade', upgrade: 'websocket',
    'sec-websocket-version': '13', 'sec-websocket-key': req.headers['sec-websocket-key'],
    ...P.signedHeaders(peer, { method: 'GET', pathq, body: Buffer.alloc(0), onBehalf: t.remote.onBehalf }) };
  const lib = u.protocol === 'https:' ? https : http;
  const out = lib.request({ hostname: u.hostname === 'localhost' ? '127.0.0.1' : u.hostname.replace(/^\[|\]$/g, ''),
    port: u.port || (u.protocol === 'https:' ? 443 : 80), method: 'GET', path: pathq, headers });
  out.setTimeout(15000, () => out.destroy(new Error('paired terminal timed out')));
  out.on('error', () => { if (!sock.destroyed) refuse(502, 'paired terminal did not answer'); });
  out.on('response', res => { res.resume(); refuse(res.statusCode === 401 ? 401 : 502, 'paired host refused the terminal ticket'); });
  sock.once('close', () => out.destroy());
  out.on('upgrade', (res, remote, head) => {
    out.setTimeout(0);
    if (!ticketCallerLive(t) || sock.destroyed) { remote.destroy(); if (!sock.destroyed) refuse(401, 'the session ended'); return; }
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
    if (head.length) sock.write(head);
    sock.pipe(remote); remote.pipe(sock);
    const close = () => { clearInterval(tick); sock.destroy(); remote.destroy(); };
    const tick = setInterval(() => { if (!ticketCallerLive(t) || !peers().peers.some(p => p.id === peer.id)) close(); }, 1000);
    tick.unref?.();
    sock.on('close', close); remote.on('close', close);
    remote.on('error', close);
  });
  out.end();
}
function openTermTab(t, kind = 'term') {
  const what = TERM_KINDS[kind];
  return new Promise((resolve) => {
    execFile(path.join(BIN, 'fleet-tab'), [kind, t.sock, t.path, t.name, '-f', TMUX_CONF, '-d'],
      { encoding: 'utf8', timeout: 15000, env: { ...process.env, TMUX: '' } }, (err, stdout, stderr) => {
        const name = String(stdout || '').trim().split('\n').pop() || '';
        const said = String(stderr || '').trim().split('\n')[0] || (kind === 'edit' && err ? 'no editor on this machine — the installer adds Neovim, or set CLAUDE_FLEET_EDITOR' : '');
        if (err || !name.startsWith(`_${kind}-`)) return resolve({ error: `could not open the ${what} tab: ${said || err?.message || 'fleet-tab said nothing'}` });
        // THE LAST TO TYPE DECIDES THE SIZE, on this tab only. The fleet's servers run
        // `window-size largest` so a stack pane never crops a session open full screen at
        // the desk — but a phone sharing a tab with a 200-column desk client would then be
        // handed a 200-column shell at 40 columns of screen. A tab is no agent's pane and
        // in no stack, so here the usual shared-terminal rule is the right one.
        execFile('tmux', ['-L', t.sock, 'set-option', '-w', '-t', name, 'window-size', 'latest'],
          { timeout: 5000, env: { ...process.env, TMUX: '' } }, () => resolve({ name }));
      });
  });
}

// ── THE UPDATE BUTTON (Settings → About) ────────────────────────────────────
// A person who never opens a terminal updates from here. There is ONE updater and this is not
// it: bin/fleet-update does the work, the same run `ghostfleet update` makes, with two things
// added for a run nobody is watching — its progress in UPDATE_REPORT, and --when-idle, which
// restarts each session only once it is between turns. This route asks it, starts it, and reads
// what it wrote.
//
// THE RUN OUTLIVES THIS PROCESS, ON PURPOSE. Its second step restarts the daemon — this one — so
// it is started in a session of its own (detached), which a launchd `kickstart -k` and a WSL
// keepalive's TERM both leave alone. Measured with a throwaway launchd job: a detached child went
// on ticking through the kickstart while the job came back on a new pid; an attached one died
// with it. What the client is told after that comes from the file, read by the daemon that came
// back, and BOOT is how the client knows that it did: a start time after the run's, on the
// version the run installed.
//
// WHO: the owner, by the gate the web terminal uses — this machine's own browser (local trust),
// or a device holding a passkey session. A paired machine is refused before it gets here
// (pairAllows) and again in here; a connected app's bearer opens only its own routes and arrives
// with no session; a ghost or any other session on this machine that names itself (`by`, how
// they ask through the local door) is a helper, not the owner pressing a button. Every refusal is
// audited, with the 401 in the preamble and the paired one in pairAuth.
const readTrim = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const kvParse = (text) => Object.fromEntries(String(text || '').split('\n').map(l => /^([a-z_]+)=(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
const BOOT = {
  at: now(),
  // cf-sync stamps both; a daemon run from a checkout has neither, and its package.json says.
  version: readTrim(path.join(REPO, '.version')) || (() => { try { return JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version || ''; } catch { return ''; } })(),
  commit: (readTrim(path.join(REPO, '.synced')).split('\n')[0] || '').slice(0, 7),
};
const UPDATE_CHECK_EVERY = 6 * 3600;
let updCheck = null, updChecking = null;
// The daemon's own PATH first, then fleet-restart and friends beside this file and npx beside this
// node: a launchd job's PATH is short, and the run must still find the tools this daemon started
// with. Appended, never put first, so whatever the daemon was given to run is what the run runs.
const updateEnv = () => ({ ...process.env, PATH: [process.env.PATH || '/usr/bin:/bin', path.join(REPO, 'bin'), path.dirname(process.execPath)].join(':') });
function updateCheck(force = false) {
  if (updChecking) return updChecking;
  if (!force && updCheck && now() - updCheck.checked < UPDATE_CHECK_EVERY) return Promise.resolve(updCheck);
  updChecking = new Promise((resolve) => execFile(path.join(BIN, 'fleet-update'), ['--check'],
    { env: updateEnv(), timeout: 90000, encoding: 'utf8', cwd: HOME }, (err, out) => {
      const kv = kvParse(out);
      // A check that could not run says so; it does not keep an older answer looking fresh.
      updCheck = kv.kind ? { kind: kv.kind, current: kv.current, latest: kv.latest, behind: Number(kv.behind) || 0,
        available: kv.available === '1', why: kv.why || '', branch: kv.branch, commit: kv.commit, next: kv.next, checked: Number(kv.checked) || now() }
        : { available: false, why: 'check', checked: now() };
      updChecking = null;
      resolve(updCheck);
    })).catch((e) => {
      // execFile THROWS when the system will not make the process (no memory for it), instead of
      // calling back. A read that already has an answer does not wait for this one (updateRoutes), so
      // the rejection went unheard and ended the daemon; and kept here, it was every later check's.
      log('update: the check could not run:', e.message);
      updChecking = null;
      return (updCheck = { available: false, why: 'check', checked: now() });
    });
  return updChecking;
}
const alivePid = (pid) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function updateJob() {
  const kv = kvParse(readTrim(UPDATE_REPORT));
  if (!kv.phase) return null;
  const j = { phase: kv.phase, code: kv.code || '', kind: kv.kind || '', from: kv.from || '', to: kv.to || '',
    from_commit: kv.from_commit || '', to_commit: kv.to_commit || '', daemon: kv.daemon || '',
    busy: Number(kv.busy) || 0, restarted: Number(kv.restarted) || 0, started: Number(kv.started) || 0, updated: Number(kv.updated) || 0 };
  j.running = !['done', 'failed'].includes(j.phase);
  // A run that stopped without saying how (the computer slept through it, somebody killed it).
  if (j.running && !alivePid(Number(kv.pid))) Object.assign(j, { phase: 'failed', code: 'interrupted', running: false });
  return j;
}
async function updateRoutes(req, res, body, ip) {
  if (req.method === 'GET') {
    // The first read after a start waits a little for the answer; after that it is the kept one,
    // refreshed behind the read when it is old. Never while a run is moving the code: the check's
    // fetch would rewrite the FETCH_HEAD the run is about to fast-forward to.
    const job = updateJob();
    const moving = job && job.running && (job.phase === 'code' || job.phase === 'install');
    let check = updCheck;
    if (!moving) {
      const fresh = updateCheck();
      if (!check) check = await Promise.race([fresh, new Promise(r => setTimeout(() => r(null), 3000))]);
    }
    return send(res, 200, { ok: true, current: { version: BOOT.version, commit: BOOT.commit, started: BOOT.at },
      check: check || null, checking: !!updChecking, job });
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'GET or POST' });
  const row = (result, output, extra = {}) => auditAppend({ ts: now(), client: req.client.id, ip, verb: 'update', subject: '-', result, output, ...extra });
  if (req.client.pair) { row('refused', 'a paired machine may not update this one'); return send(res, 403, { ok: false, text: 'a paired machine may not update this one' }); }
  if (body && body.by != null) {
    row('refused', 'a helper may not update the computer — only its owner, from Settings');
    return send(res, 403, { ok: false, text: 'a helper may not update the computer — only its owner, from Settings' });
  }
  const job = updateJob();
  if (job && job.running) return send(res, 409, { ok: false, why: 'running', text: 'an update is already running', job });
  const check = await updateCheck();
  if (!check.available) {
    row('refused', `nothing to update to (${check.why || 'up to date'})`);
    return send(res, 409, { ok: false, why: check.why || 'uptodate', text: 'there is nothing newer to update to' });
  }
  let child;
  try {
    fs.mkdirSync(CFG_HOME, { recursive: true });
    const out = fs.openSync(UPDATE_LOG, 'w');
    child = spawn(path.join(BIN, 'fleet-update'), ['--report', UPDATE_REPORT, '--when-idle'],
      { detached: true, stdio: ['ignore', out, out], env: updateEnv(), cwd: HOME });
    fs.closeSync(out);
    child.unref();
    // The run writes this itself within a moment; written here first, so the read that follows the
    // tap never finds the LAST run's record and reports it as this one's.
    fs.writeFileSync(UPDATE_REPORT, `pid=${child.pid}\nstarted=${now()}\nupdated=${now()}\nkind=${check.kind}\nphase=code\nfrom=${BOOT.version}\n`);
  } catch (e) {
    row('failed', `could not start bin/fleet-update: ${e.message}`);
    return send(res, 500, { ok: false, text: `could not start the update: ${e.message}` });
  }
  row('ran', `${check.kind} ${BOOT.version || '?'} -> ${check.latest || check.next || '?'}`, { confirmed: req.localTrust ? 'local' : 'session' });
  return send(res, 202, { ok: true, job: updateJob(), current: { version: BOOT.version, commit: BOOT.commit, started: BOOT.at } });
}

async function termRoutes(p, req, res, body, c, ip) {
  const cl = req.client;
  // Compatibility with older clients: there is no per-device terminal permission.
  if (p === '/api/term' && req.method === 'GET')
    return send(res, 200, { ok: true, enabled: true, idle: termIdle(c) });
  if (p === '/api/term/enable')
    return send(res, 410, { ok: false, text: 'the terminal follows chat access; there is no device switch' });

  if (p === '/api/term/open') {
    if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
    const rp = resolveProject(typeof body.project === 'string' ? body.project : '', peerScope(req));
    if (rp.error) return send(res, 400, { ok: false, text: rp.error });
    const kind = body.kind == null ? 'term' : body.kind;
    if (!Object.hasOwn(TERM_KINDS, kind)) return send(res, 400, { ok: false, text: `kind is 'term' or 'edit', not ${JSON.stringify(kind)}` });
    let mine = 0;
    for (const b of terms) if (b.client === cl.id) mine++;
    if (mine >= TERM_MAX_PER_CLIENT) return send(res, 429, { ok: false, text: `this device already has ${mine} terminals open — close one first` });
    const tab = await openTermTab(rp.t, kind);
    if (tab.error) return send(res, 502, { ok: false, text: tab.error });
    const ticket = rand(32);
    // Tagged with the listener that minted it: termUpgrade spends it only on that one.
    tickets.set(sha256(ticket), { client: cl.id, ...ticketCaller(req), rp_id: scopeOf(c, req.ls).rp_id, project: rp.t.name, sock: rp.t.sock, session: tab.name,
      cols: termSize(body.cols, 2, 500, 80), rows: termSize(body.rows, 1, 300, 24), exp: now() + TERM_TICKET_TTL });
    for (const [k, v] of tickets) if (v.exp <= now()) tickets.delete(k);
    auditAppend({ ts: now(), client: cl.id, ip, verb: 'terminal', project: rp.t.name, subject: tab.name, args: {},
                  confirmed: req.localTrust ? 'local' : 'session', result: 'ran', output: '' });
    inboxRow(rp.t, tab.name, `${TERM_KINDS[kind]} opened · from ${cl.id}@${ip}`);
    return send(res, 200, { ok: true, project: rp.t.name, session: tab.name, ticket, ttl: TERM_TICKET_TTL, idle: termIdle(c) });
  }
  return send(res, 405, { ok: false, text: `${req.method} is not how ${p} is asked` });
}

// AN UPGRADE THAT THROWS COSTS ITS OWN SOCKET AND NOTHING ELSE. termUpgrade is async and an 'upgrade'
// listener awaits nothing, so what it threw (tmux that could not be started for want of memory, an
// audit row a full disk refused) was a rejection nobody heard, which ends the process: every other
// phone and terminal gone because one could not open. requestHandler does the same for a request.
const upgradeHandler = (req, sock) => termUpgrade(req, sock).catch((e) => { log('upgrade error:', e.stack || e.message); sock.destroy(); });
// The upgrade. Every refusal is a plain HTTP answer on the raw socket, before any 101: a
// browser reports a refused WebSocket as nothing more than a close, so the status is for
// the log and for the suite, which reads it.
async function termUpgrade(req, sock) {
  const ip = req.ls?.relay ? `relay:${req.ls.device || 'pairing'}` : (sock.remoteAddress || '').replace(/^::ffff:/, '');
  let pathname = '';
  const refuse = (status, why) => {
    log(`${ip} WS ${pathname || '?'} -> ${status} (${why})`);
    const body = `${why}\n`;
    try { sock.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] || ''}\r\ncontent-type: text/plain; charset=utf-8\r\n` +
                   `content-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`); } catch {}
  };
  sock.on('error', () => {});
  let url;
  try { url = new URL(req.url, 'http://x'); pathname = url.pathname; } catch { return refuse(400, 'bad request line'); }
  const view = pathname === GV.WS_PATH;
  if (pathname !== '/api/term/ws' && !view) return refuse(404, 'no WebSocket here');
  { const bad = relayHeaderRefused(req); if (bad) return refuse(400, `'${bad}' is not accepted through the relay`); }
  let c;
  try { c = loadConfig(); } catch (e) { return refuse(500, 'config unreadable'); }
  // THIS LISTENER'S Host and origins (scopeOf): the socket the upgrade arrived on stamped
  // req.ls before this ran, and nothing the client sends can move it.
  const scope = scopeOf(c, req.ls);
  const badHost = hostRefused(req, c);
  if (badHost) { log(`${ip} WS ${badHost}`); return refuse(403, 'unexpected Host'); }
  // REQUIRED, not merely checked when present (POSTs check it only when present): every
  // browser sends Origin on a WebSocket, so a missing one is not a browser of ours.
  const origin = req.headers.origin || '';
  if (!origin || !scope.origins.includes(origin)) return refuse(403, `origin '${origin || '(none)'}' is not configured for this listener`);
  if (!rateOk('write', ip, { setHeader() {} })) return refuse(429, 'rate limited');
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' || !req.headers['sec-websocket-key'])
    return refuse(400, 'not a WebSocket upgrade');
  // Asked before the ticket is read, so reading, judging and spending it stay one step that no
  // other upgrade carrying the same ticket can land inside.
  { const asked = localUid(req, c); if (asked) await asked; }
  const raw = url.searchParams.get('ticket') || '';
  const k = sha256(raw), t = raw && tickets.get(k);
  if (t?.local && !localRequest(req, c)) return refuse(403, 'a local ticket requires a direct localhost connection with local trust enabled');
  if (t) tickets.delete(k);                                  // single use, spent even on a refusal below
  if (!t || t.exp <= now()) return refuse(401, view ? 'no live ticket for the live view — open it again' : 'no live terminal ticket — open the terminal again');
  // A terminal's ticket opens a terminal and a live view's opens that ghost's view: neither opens
  // the other, and a view's is for the one ghost it was minted for.
  if ((t.kind === 'view') !== view) return refuse(403, 'that ticket is not for this WebSocket');
  if (view && url.searchParams.get('slug') !== t.slug) return refuse(403, 'that ticket is for another ghost\'s browser');
  // A ticket is the listener's that minted it, as a session token is: one minted on the
  // tailnet is not a way in at localhost, nor the reverse. Spent above all the same.
  if (rpOfRow(c, t) !== scope.rp_id)
    return refuse(403, `that ticket was minted on the other listener ('${rpOfRow(c, t)}'), not this one ('${scope.rp_id}') — open the terminal again here`);
  if (!ticketCallerLive(t)) return refuse(401, 'the session that opened this terminal has ended');
  if (t.pair) {
    const signed = P.verifySigned(peers(), req, url.pathname + url.search, Buffer.alloc(0), pairNonces);
    if (signed.error || signed.peer.id !== t.pair || signed.onBehalf !== t.onBehalf) return refuse(401, 'the terminal ticket belongs to another paired caller');
  } else if (req.headers['x-fleet-pair'] !== undefined) return refuse(401, 'this terminal ticket was not opened by a paired caller');
  if (t.remote) return relayTermUpgrade(req, sock, t, refuse);
  if (view) return viewUpgrade(req, sock, t, ip, refuse);
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
             `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
  sock.setNoDelay(true);
  termBridge(sock, t, ip);
}

function termBridge(sock, t, ip) {
  const born = Date.now();
  let lastInput = Date.now(), lastPong = Date.now(), bytesIn = 0, bytesOut = 0, closed = false, ready = false;
  let cc = null;
  const reader = new FrameReader(TERM_MAX_MESSAGE);
  const write = (op, data) => {
    if (closed || sock.destroyed) return;
    if (op === OP.binary) bytesOut += data.length;
    // BACKPRESSURE: a phone on a weak link reads slower than `cat bigfile` writes. Stop
    // reading tmux until the socket drains rather than buffering the difference here.
    if (!sock.write(wsFrame(op, data)) && cc && !cc.exited) {
      cc.proc.stdout.pause();
      sock.once('drain', () => { try { cc.proc.stdout.resume(); } catch {} });
    }
  };
  const ctl = (o) => write(OP.text, JSON.stringify(o)), pong = newest(sock, (data) => write(OP.pong, data));
  const b = {
    client: t.client, project: t.project, session: t.session,
    end(code, why) {
      if (closed) return;
      ctl({ t: 'closed', code, why });
      const r = Buffer.from(why || '', 'utf8').subarray(0, 120);
      const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code, 0); r.copy(p, 2);
      write(OP.close, p);
      closed = true;
      try { sock.end(); } catch {}
      setTimeout(() => { try { sock.destroy(); } catch {} }, 2000).unref();
      if (cc) cc.close();
      clearInterval(tick);
      terms.delete(b);
      log(`terminal closed: '${t.client}' ${t.project}/${t.session} after ${Math.round((Date.now() - born) / 1000)}s ` +
          `(in ${bytesIn} B, out ${bytesOut} B) — ${why}`);
    },
  };
  cc = new ControlClient({
    sockArgs: ['-L', t.sock], session: t.session,
    onOutput: (bytes) => write(OP.binary, bytes),
    onExit: (why) => b.end(1000, /exit|ended|detached/i.test(why) ? 'the shell exited' : `tmux: ${why}`),
  });
  // Counted once it has its tmux: one that could not start it throws there (upgradeHandler), and must
  // not go on holding one of this device's places.
  terms.add(b);
  log(`terminal open: '${t.client}' ${t.project}/${t.session} from ${ip} (${t.cols}x${t.rows})`);
  b.pid = cc.pid;     // the phone typing here is not someone at a keyboard (readTmuxPresence)
  ctl({ t: 'hello', project: t.project, session: t.session, idle: termIdle() });
  (async () => {
    await cc.resize(t.cols, t.rows);
    // The screen as of one instant, then what the pane wrote after it (lib/web-term.mjs attach).
    const st = await cc.attach();
    ready = true;
    ctl({ t: 'ready', pane: st.pane });
  })().catch((e) => b.end(1011, `could not attach: ${String(e.message || e).slice(0, 100)}`));

  sock.on('data', (chunk) => {
    for (const m of reader.push(chunk)) {
      if (m.error) return b.end(m.code, m.error);
      if (m.op === OP.close) return b.end(1000, 'closed by the browser');
      if (m.op === OP.ping) { pong(m.data); continue; }
      if (m.op === OP.pong) { lastPong = Date.now(); continue; }
      if (m.op === OP.binary) {
        // A KEYSTROKE, which is the only thing that counts as somebody being there.
        lastInput = Date.now(); bytesIn += m.data.length;
        if (ready) typeInto(cc, sock, m.data);
        continue;
      }
      let o = null;
      try { o = JSON.parse(m.data.toString('utf8')); } catch {}
      if (o && o.t === 'resize') {
        const cols = termSize(o.cols, 2, 500, 0), rows = termSize(o.rows, 1, 300, 0);
        if (cols && rows) cc.resize(cols, rows).catch(() => {});
      }
    }
  });
  // 'end' as well as 'close': an HTTP server's sockets are half-open (allowHalfOpen), so a
  // peer that just goes away — a phone put to sleep — delivers its FIN as 'end' and the
  // socket never closes by itself. Measured: without this the tmux client stayed attached
  // until something else ended it.
  sock.on('end', () => b.end(1006, 'the connection dropped'));
  sock.on('close', () => b.end(1006, 'the connection dropped'));
  sock.on('error', () => b.end(1006, 'the connection failed'));
  const tick = setInterval(() => {
    const idle = termIdle();
    if (Date.now() - lastInput > idle * 1000) return b.end(4000, `idle for ${idle >= 120 ? `${Math.round(idle / 60)} minutes` : `${idle}s`} — closed; the tab is still open on the desk`);
    // Revoked, or switched off from another device, since it opened.
    if (!ticketCallerLive(t)) return b.end(4003, 'the session that opened this terminal has ended');
    if (Date.now() - lastPong > TERM_PING_MS * 2 + 5000) return b.end(1001, 'the browser stopped answering');
    write(OP.ping, Buffer.alloc(0));
  }, Math.min(TERM_PING_MS, Math.max(1000, termIdle() * 250)));
  tick.unref?.();
  return b;
}

// ── THE LIVE VIEW OF A GHOST'S BROWSER (lib/ghost-view.mjs, docs/ghosts/browser.md §10) ──────
// The terminal's WebSocket, for a ghost's browser: the same Host, the same required Origin, the
// same rate limit and the same single-use ticket, minted here and spent in termUpgrade. What it
// adds is whose it is. The OWNER'S ALONE:
//   - a ghost's own call (local trust carrying `by`) is refused, as ownerOnly refuses it;
//   - a connected app never reaches this: its gfapp_ bearer is no session, so /api/ghosts is a 401;
//   - a paired machine only on its owner's behalf (an enrolled client of it, or its own localhost),
//     never a session's tools (agent:…) or a service of its own (an app's hop, a push), and only
//     inside the ghosts project's pair setting, which ghostPairServe asked before this.
// And it opens only what is shown: the engine must say mode 'view' now, here and again at the
// upgrade, or the answer is 409 { why: 'not-view' }. Showing it is Show's (browser-show), never this.
const views = new Set();                   // the live bridges, for the per-client cap and shutdown
const VIEW_MAX_PER_CLIENT = 2;
const VIEW_NOT_OWNER = new Set([CONNECT_ON_BEHALF, SMS_ON_BEHALF, 'voice', 'push', 'host']);
// The ghost's browser state folder, where its control socket is (lib/ghost-state.mjs stateDir, the
// one function every caller asks), or null for no such ghost.
const viewDir = (slug) => { const g = ghosts.list().find(x => x.slug === slug); return g ? ghosts.browserState(g) : null; };
async function viewOpen(p, req, res, body, c, ip) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST only' });
  const owner = 'only the owner opens the live view of a ghost\'s browser, from the Ghosts screen';
  if (req.localTrust && body.by) return send(res, 403, { ok: false, text: owner });
  const pair = req.client.pair;
  const behalf = String(req.client.onBehalf || '');
  if (pair && (req.client.agent || !P.CLIENT_OK.test(behalf) || VIEW_NOT_OWNER.has(behalf))) return send(res, 403, { ok: false, text: owner });
  if (!pair && body.host != null && body.host !== '') return ghostForward(p, req, res, body, c, ip);
  const slug = typeof body.slug === 'string' ? body.slug : '';
  if (!GV.SLUG_OK.test(slug) || !ghosts.list().some(g => g.slug === slug)) return send(res, 404, { ok: false, text: 'no such ghost' });
  let mine = 0;
  for (const b of views) if (b.client === req.client.id) mine++;
  if (mine >= VIEW_MAX_PER_CLIENT) return send(res, 429, { ok: false, text: `this device already has ${mine} live views open — close one first` });
  const st = await GV.stateOf(viewDir(slug));
  if (!st.ok || st.mode !== 'view')
    return send(res, 409, { ok: false, why: 'not-view', mode: st.ok ? st.mode : 'stopped', text: 'the ghost\'s browser is not shown here: Show it first' });
  const t = ghosts.ghostsProject();
  const ticket = rand(32);
  tickets.set(sha256(ticket), { kind: 'view', client: req.client.id, ...ticketCaller(req), rp_id: scopeOf(c, req.ls).rp_id,
    project: t ? t.name : '', sock: t ? t.sock : '', slug, exp: now() + TERM_TICKET_TTL });
  for (const [k, v] of tickets) if (v.exp <= now()) tickets.delete(k);
  return send(res, 200, { ok: true, slug, ticket, ttl: TERM_TICKET_TTL, title: String(st.title || ''), url: String(st.url || '') });
}
// A paired machine's ticket, wrapped in one of this machine's, as proxyRemote wraps a terminal's:
// the browser connects only here, and relayTermUpgrade spends the other one, signed.
function viewRemoteTicket(req, peer, remote, slug) {
  const ticket = rand(32);
  tickets.set(sha256(ticket), { kind: 'view', client: req.client.id, ...ticketCaller(req), rp_id: scopeOf(loadConfig(), req.ls).rp_id, slug,
    remote: { peer: peer.id, ticket: remote, onBehalf: req.client.local ? 'localhost' : req.client.id }, exp: now() + TERM_TICKET_TTL });
  return ticket;
}
function viewUpgrade(req, sock, t, ip, refuse) {
  const state = viewDir(t.slug);
  // Returned, so that what the first half throws is upgradeHandler's: the second does not catch it.
  return GV.stateOf(state).then((st) => {
    if (sock.destroyed) return;
    if (!st.ok || st.mode !== 'view') return refuse(409, 'the ghost\'s browser is not shown');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
               `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
    sock.setNoDelay(true);
    const b = GV.viewBridge(sock, t, { state, ip, log, live: () => ticketCallerLive(t), onEnd: (x) => views.delete(x),
      // The two rows a view writes, opened and closed: who, which ghost, and nothing it showed or took.
      audit: (row) => auditAppend({ ts: now(), client: t.client, ip, verb: 'ghost_browser_view', project: ghosts.projectName(), subject: t.slug,
        ...(t.pair ? { via: 'pair', origin_client: t.onBehalf } : t.local ? { confirmed: 'local' } : {}), result: row.result, output: row.output }) });
    views.add(b);
  }, () => refuse(502, 'the ghost\'s browser did not answer'));
}

let awakeHeld = false;
// Resolved ONCE, at startup, and reported there. bin/fleet-serve.mjs runs from wherever
// it was staged, so WEB is the runtime's web/ when the runtime is what is running — but
// cf-sync mirrors a hardcoded dir list, and web/ was not on it, so a staged runtime had
// no client at all while the repo looked perfect. That is CLAUDE.md's repo-vs-runtime
// trap, and a 404 per request is the worst way to learn it: it looks like the client's
// bug. One line at boot instead.
let webPresent = false;

function requestHandler(req, res) {
  const ip = req.ls?.relay ? `relay:${req.ls.device || 'pairing'}` : (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const t0 = Date.now();
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  // Self-contained client, no third-party anything: the strictest policy that still works
  // is the correct one for a page that can spawn processes.
  //   TWO NAMED EXCEPTIONS, both for the terminal and neither for script. style-src allows
  // inline styles because xterm.js's renderer writes its cell metrics and palette into
  // <style> elements it creates at runtime — refused, it draws rows of zero height. Script
  // stays 'self' and nothing else, which is the half of a CSP that stops an injection from
  // running. connect-src names this host's ws:/wss: because CSP2 browsers do not count a
  // WebSocket to the same host as 'self'; the Host was checked against allowedHosts below
  // before any of this is used, and a request it fails never reaches a page.
  //   AND ONE FOR AN IMAGE THE PAGE MADE ITSELF. A picture attached to the composer is shown
  // from the File the person picked, as a blob: URL (web/ui/session.jsx addFiles), before
  // and whether or not the upload lands. 'self' never matches a blob: URL, so under
  // default-src alone every preview was a broken-image icon, on the phone and on the desk.
  // img-src names blob: and data: and no other origin. A blob: is made by this page's own
  // script, and script is still 'self' alone. data: is for the sea's water: it is drawn with
  // SVG data: URIs as CSS masks (web/ui/sea.css, web/phone.css), and a mask is an image fetch,
  // so without it every mask was refused, the browser dropped the failed layer, and the water
  // painted as flat fills with a gradient showing through whole and blinking. A data: image
  // runs no script and fetches nothing, so allowing it opens nothing script-src had closed.
  //   AND ONE FOR A SOUND IT FETCHED. The phone client fetches each spoken sentence with its
  // bearer token, since an <audio> cannot send a header, and plays it from a blob: URL
  // (web/src/adapter.js speakAudio); voice.js unlocks its one audio element with a silent blob:
  // clip. With no media-src, sound fell to default-src 'self' too, so every sentence failed to
  // load on every phone (MEDIA_ERR_SRC_NOT_SUPPORTED) before iOS's own rule about a tap was ever
  // asked, and the client counted the failure as the sentence having played. media-src names
  // blob: and nothing more, for the same reasons as img-src.
  const wsHost = /^[A-Za-z0-9.:[\]-]+$/.test(req.headers.host || '') ? req.headers.host : '';
  res.setHeader('content-security-policy', contentSecurityPolicy(wsHost));
  res.on('finish', () => {
    if (req.url !== '/healthz') log(`${ip} ${req.method} ${(req.url || '').split('?')[0]} -> ${res.statusCode} ${Date.now() - t0}ms${req.client ? ` [${req.client.id}]` : ''}`);
  });

  let url;
  try { url = new URL(String(req.url || '').replace(CONNECT_SLASHES, '$1/$2'), 'http://x'); } catch { return send(res, 400, { ok: false, error: 'bad request line' }); }
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok\n'); return; }
  {
    const bad = relayHeaderRefused(req);
    if (bad) return send(res, 400, { ok: false, error: `'${bad}' is not accepted through the relay` });
  }

  let c;
  try { c = loadConfig(); } catch (e) { log('config:', e.message); return send(res, 500, { ok: false, error: `config unreadable: ${e.message}` }); }
  // The names this server answers to are for the log, not for a page that asked by another.
  const badHost = hostRefused(req, c);
  if (badHost) { log(`${ip} ${req.method} ${badHost}`); return send(res, 403, { ok: false, error: 'unexpected Host' }); }

  // A connected app's sign-in page, and its requests to a session on a paired machine (the
  // base_url the token exchange gave it ends in /host/<key>). Both before the static files:
  // neither is one.
  const via = CONNECT_VIA.exec(url.pathname);
  if ((url.pathname === '/connect' || via) && req.ls?.relay) return send(res, 403, { ok: false, error: 'not through the relay' });
  if (url.pathname === '/connect' || via) {
    const go = url.pathname === '/connect' ? connectPage(req, res, url, ip) : connectVia(req, res, url, ip, via[1], via[2]);
    go.catch((e) => { log('connect error:', e.stack || e.message); if (!res.headersSent) appSend(res, appFail(500, 'bad_request', 'internal error')); });
    return;
  }
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);
  api(req, res, url, ip).catch((e) => {
    log('error:', e.stack || e.message);
    if (!res.headersSent) send(res, e.message?.startsWith('body') ? 400 : 500, { ok: false, error: e.message || 'internal error' });
  });
}

// ── availability (§8) ───────────────────────────────────────────────────────
// The measurement that nearly sinks the whole design: this machine is set to sleep after
// one minute idle ON AC AS WELL AS BATTERY, and the fleet survives today only because
// `ttyskeepawake` holds it up while tmux ttys are active. That is incidental, not
// designed — quiet ttys and the machine sleeps, and the phone sees nothing with no
// explanation. So hold an inhibitor for as long as we run.
//
// Through bin/fleet-awake rather than calling caffeinate here: it already carries the
// platform guard (caffeinate on macOS, systemd-inhibit on Linux, a deliberate no-op on
// WSL and anything else) and the de-duplication, and CLAUDE.md is explicit that
// macOS-only calls need one. It watches a pid, and the pid it is given is ours.
function awakeMode() {
  const env = (process.env.CLAUDE_FLEET_AWAKE || '').trim();
  if (env) return env;
  try { return fs.readFileSync(path.join(CFG_HOME, 'awake'), 'utf8').trim(); } catch { return 'on'; }
}
function armAwake() {
  const mode = awakeMode() || 'on';
  if (/^(0|off|no|false)$/i.test(mode)) { awakeHeld = 'off (CLAUDE_FLEET_AWAKE)'; log('awake: not holding —', mode); return; }
  const bin = path.join(BIN, 'fleet-awake');
  if (!fs.existsSync(bin)) { awakeHeld = 'unavailable (no fleet-awake)'; return; }
  const args = /^(display|screen)$/i.test(mode) ? ['--display', String(process.pid)] : [String(process.pid)];
  try {
    spawn(bin, args, { detached: true, stdio: 'ignore' }).unref();
    awakeHeld = `armed (fleet-awake ${args.join(' ')})`;
  } catch (e) { awakeHeld = `failed (${e.message})`; return; }
  // Proof, not assertion: ask the OS what it is actually holding. A guard that never
  // fires looks identical to one that works, and on a platform with no inhibitor this is
  // the line that says so out loud instead of leaving a silent no-op behind.
  //
  // And it must be OUR hold. The first cut printed the first line `fleet-awake --status`
  // returned, which on this machine was an inhibitor some unrelated shell had been
  // holding for hours — a status line that reads "holding" no matter what we did, which
  // is the precise failure this check exists to catch. Match on our own pid or say no.
  setTimeout(() => {
    execFile(bin, ['--status'], { encoding: 'utf8', timeout: 5000 }, (_e, out) => {
      const lines = String(out || '').trim().split('\n');
      const ours = lines.find(l => l.includes(`for pid ${process.pid} `));
      awakeHeld = ours || `NOT held for pid ${process.pid} — ${lines[0] || '(no answer)'}`;
      log('awake:', awakeHeld);
    });
  }, 1500).unref?.();
}
// The other half of §8, which fleet-serve cannot fix and must not try to: `sudo pmset -c
// sleep 0` is a precondition the user runs. Reported, never attempted.
function pmsetWarning() {
  if (process.platform !== 'darwin') return null;
  let out;
  try { out = execFileSync('pmset', ['-g', 'custom'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); }
  catch { return null; }
  const ac = out.split(/AC Power:/)[1] || '';
  const m = ac.match(/\bsleep\s+(\d+)/);
  if (!m || m[1] === '0') return null;
  return `the Mac is set to sleep after ${m[1]} min idle on AC (pmset -g custom). A slept machine freezes every worker mid-turn and the phone sees nothing. Run:  sudo pmset -c sleep 0`;
}

// ── starting up ─────────────────────────────────────────────────────────────
// Whether the localhost listener is a second socket, and why not when it is not. Two cases
// make it one socket or none:
//   - the configured rp_id IS localhost: the configured listener is already the Mac's door
//     (`fleet-serve init --bind 127.0.0.1`), and a second one would be the same scope twice;
//   - the configured bind is 127.0.0.1 under another name (a tunnel's): that socket is
//     taken, and serving two rp_ids from one socket would mean choosing the scope from the
//     Host header — which the client writes, and which is exactly what must not decide it.
export function localPlan(addrs, rp_id) {
  if (rp_id === LOCAL_RP) return { on: false, why: 'the configured listener is already localhost' };
  if ((addrs || []).some(a => a.address === LOCAL_BIND))
    return { on: false, why: `the configured bind is ${LOCAL_BIND} itself (for '${rp_id}'), and one socket cannot be two relying parties without trusting the Host header` };
  return { on: true };
}
// `quiet`: a retry. It says nothing when it fails again, so a socket held for an hour is
// one line in the log and not 120.
let localErr = '';                          // why the last localhost attempt failed
async function listenLocal(addrs, port, c, tune, { quiet = false } = {}) {
  const plan = localPlan(addrs, c.rp_id);
  if (!plan.on) { if (!quiet) log(`  localhost: not a second listener — ${plan.why}`); return null; }
  const ls = Object.freeze({ local: true, localhost: true, bind: LOCAL_BIND, port });
  const srv = tune(http.createServer((req, res) => { req.ls = ls; requestHandler(req, res); }), ls);
  const err = await new Promise((resolve) => {
    srv.once('error', resolve);
    srv.listen(port, LOCAL_BIND, () => resolve(null));
  });
  if (!err) listensOn(srv);
  if (err) {
    localErr = err.code || err.message;
    if (!quiet) log(`  localhost: NOT listening on ${LOCAL_BIND}:${port} (${localErr}) — the other listener is unaffected; retrying quietly, and saying so only when it comes up`);
    return null;
  }
  log(`  localhost: also listening on ${LOCAL_BIND}:${port} · rp_id ${LOCAL_RP} · origin http://${LOCAL_RP}:${port} — its own passkeys, sessions and origin; nothing crosses to the tailnet listener`);
  return srv;
}

async function serve(argv) {
  const c = loadConfig();
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const bind = flag('--bind') || c.bind;
  const port = Number(flag('--port') || c.port || 8787);

  // fs.writeSync, not console.error. Every refusal here is MULTI-LINE — the bind refusal
  // lists each address this machine has — and console.error to a pipe is asynchronous, so
  // process.exit() on the next line discards whatever had not drained. The reason it
  // refused is the entire value of refusing, and a truncated one is worse than none. This
  // is also the one exit that has to work from inside a listen-error callback, where
  // returning a code is not available.
  const die = (lines) => {
    try { fs.writeSync(2, [].concat(lines).map(l => `fleet-serve: ${l}\n`).join('')); }
    catch { for (const l of [].concat(lines)) console.error(`fleet-serve: ${l}`); }
    process.exit(1);
  };

  // FAIL CLOSED, AND SAY WHY. There is no default bind address on purpose: a default is
  // how a service ends up on 0.0.0.0 without anyone deciding it should be.
  if (!bind) die([
    'no bind address configured, and there is no default — this endpoint is remote code',
    "execution (docs/mobile.md §1), so it binds where you say and nowhere else.",
    `  fleet-serve init --bind 127.0.0.1          # loopback, for local work or a tunnel`,
    `  fleet-serve init --bind "$(command -v tailscale >/dev/null && tailscale ip -4 || echo 100.x.y.z)" --rp-id <name>.ts.net`,
    `  config: ${CONFIG}`,
  ]);
  const b = await assertBindable(bind);
  // A REFUSAL BY POLICY STAYS FATAL: a wildcard, a LAN or a public address is a config that
  // would publish this endpoint, and serving localhost beside it would make that easy to
  // miss. An address that is simply NOT HERE (the tailnet went away, or the machine moved
  // to another one) is not that. It is the moment the Mac's own door matters most, so it
  // is handled below, by the listeners, and is not an exit.
  const policy = (b.addrs || []).some(a => !BINDABLE.has(a.kind));
  if (policy) die([
    `refusing to bind '${bind}':`,
    ...b.why.map(w => `  - ${w}`),
    'only loopback and the tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48) are allowed — the two',
    'transports docs/mobile.md §5 sanctions both land inside that, and a wildcard or a LAN',
    'address would publish an RCE endpoint to whatever network this machine is on.',
    'addresses this machine has:',
    ...localAddrs().map(a => `  - ${a.address}  (${a.iface}, ${a.kind})`),
  ]);
  const kind = b.addrs ? b.addrs[0].kind : classifyAddr(bind).kind === 'name' ? 'tailnet' : classifyAddr(bind).kind;

  // §11.1: Funnel is the one setting that would undo all of §5, so it is asserted rather
  // than remembered — and reported as UNVERIFIED, not as a pass, when the CLI is absent.
  const f = funnelState();
  if (f.checked && f.on.length) die([
    `Tailscale Funnel is ON for ${f.on.join(', ')} — that publishes to the public internet,`,
    'which is the single setting docs/mobile.md §5 rules out. Turn it off and start again:',
    '  tailscale funnel off',
  ]);
  if (!c.rp_id || !(c.origins || []).length) die([
    'rp_id and origins must be configured — a WebAuthn assertion is checked against them,',
    'and an unset origin would accept an assertion made for any site.',
    `  fleet-serve init --bind ${bind} --port ${port} [--rp-id <host>]`,
  ]);

  // Each socket stamps its own scope on the request before anything reads it, so no
  // handler can learn the listener from a header the client chose. That includes the web
  // terminal's WebSocket (TERMINAL, above): an upgrade is a request too, and it is judged
  // by the socket it arrived on like every other. Nothing else here upgrades, and a request
  // that asks to anywhere else is refused by termUpgrade on its path.
  const tune = (srv, ls) => {
    srv.headersTimeout = 20000;
    srv.requestTimeout = 20 * 60 * 1000;       // a spawn can legitimately take minutes
    srv.keepAliveTimeout = 65000;
    srv.maxConnections = 64;
    srv.on('clientError', (e, sock) => { try { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {} });
    srv.on('upgrade', (req, sock) => { req.ls = ls; upgradeHandler(req, sock); });
    // The order a Mac's uid lookup needs, to let a burst share one child (lib/local-trust.mjs).
    if (ls.localhost && process.platform === 'darwin') srv.on('connection', peerUidAccepted);
    return srv;
  };
  const configuredLs = Object.freeze({ local: false, localhost: kind === 'loopback' && c.rp_id === LOCAL_RP, bind, port });
  const onConfigured = (req, res) => { req.ls = configuredLs; requestHandler(req, res); };
  const makeServer = () => tune(c.tls
    ? https.createServer({ cert: fs.readFileSync(c.tls.cert), key: fs.readFileSync(c.tls.key) }, onConfigured)
    : http.createServer(onConfigured), configuredLs);
  const lit = net.isIPv6(bind) ? `[${bind}]` : bind;
  listening = { bind, port };

  // TWO INDEPENDENT LISTENERS. Either may be unavailable; the daemon exits only when
  // NEITHER can listen. Measured on the owner's Mac: the machine moved to another tailnet,
  // its configured 100.x address went away, fleet-serve refused to start, and launchd
  // restarted it every few seconds, thousands of times, while the one door that did not
  // need the tailnet stayed shut with it. So a configured bind that is absent or taken is
  // logged ONCE, retried quietly, and announced once more when it comes up.
  let server = null;                         // the configured listener, once it is up
  const tryConfigured = async () => {
    const bb = await assertBindable(bind);
    // assertBindable's own hint is dropped: fixHint below says the same thing, once.
    if (!bb.ok) return bb.why.map(w => w.replace(/ — is tailscaled running.*$/, '')).join('; ');
    const srv = makeServer();
    const err = await new Promise((resolve) => {
      srv.once('error', resolve);
      srv.listen(port, bind, () => resolve(null));
    });
    if (!err) { server = listensOn(srv); return null; }
    return err.code === 'EADDRNOTAVAIL' ? `${bind} is not an address on this machine right now`
         : err.code === 'EADDRINUSE' ? `port ${port} is already in use on ${bind} — another fleet-serve?`
         : `listen failed: ${err.message}`;
  };
  const fixHint = kind === 'tailnet'
    ? `is tailscaled up, and signed in to the tailnet this config names? \`tailscale ip -4\` should list ${bind}; if the machine moved tailnets: fleet-serve init --bind "$(tailscale ip -4)" --rp-id <name>.ts.net`
    : `check what holds ${lit}:${port}, or re-run: fleet-serve init --bind <addr>`;
  const why = await tryConfigured();
  configuredDown = !!why;
  if (!why) log(`fleet-serve ${VERSION} listening on ${lit}:${port} (${kind}${c.tls ? ', tls' : ''})`);
  log(`  config ${CONFIG} · audit ${AUDIT} · rp_id ${c.rp_id} · origins ${c.origins.join(' ')}`);

  // THE MAC'S OWN DOOR: 127.0.0.1, same port, plain http, rp_id localhost (see scopeOf).
  // Best effort, deliberately: the configured listener is the phone's, and nothing about
  // this one may stop it serving — so a refusal here is a log line, not an exit.
  let localSrv = await listenLocal(b.addrs, port, c, tune);
  if (why && !localSrv) die([
    'nothing can listen, so there is nothing to serve:',
    `  - the configured listener on ${lit}:${port}: ${why}`,
    `    ${fixHint}`,
    `  - localhost: ${localPlan(b.addrs, c.rp_id).on ? `${LOCAL_BIND}:${port} could not be bound (${localErr})` : localPlan(b.addrs, c.rp_id).why}`,
  ]);
  // One retry loop per listener that is down. Silent while it keeps failing; one line when
  // it comes up. Unref'd: a retry must never be the thing that keeps a stopping daemon up.
  const every = Math.max(50, Number(process.env.GHOSTFLEET_SERVE_RETRY_MS) || 30000);
  const keepTrying = (attempt, upLine) => {
    const t0 = Date.now();
    let busy = false;
    const t = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { if (await attempt()) { clearInterval(t); log(upLine(Math.round((Date.now() - t0) / 1000))); } }
      catch (e) { log(`  retry: ${e.message}`); }
      finally { busy = false; }
    }, every);
    t.unref?.();
  };
  const everyText = every >= 1000 ? `${Math.round(every / 1000)}s` : `${every}ms`;
  if (why) {
    log(`fleet-serve ${VERSION}: the tailnet listener is OFF — ${why}. ${fixHint}. Serving localhost only; retrying ${lit}:${port} every ${everyText}, and saying so only when it comes up.`);
    keepTrying(async () => !(configuredDown = !!(await tryConfigured())),
      (s) => `fleet-serve: the tailnet listener is UP — listening on ${lit}:${port} (${kind}${c.tls ? ', tls' : ''}), after ${s}s off`);
  }
  if (!localSrv && localPlan(b.addrs, c.rp_id).on)
    keepTrying(async () => !!(localSrv = await listenLocal(b.addrs, port, c, tune, { quiet: true })),
      (s) => `  localhost: UP after ${s}s off`);
  if (!f.checked) log(`  funnel: UNVERIFIED — ${f.why}. Assert it by hand: tailscale funnel status`);
  else log('  funnel: off (asserted)');
  webPresent = (() => { try { return fs.statSync(WEB).isDirectory(); } catch { return false; } })();
  // A CLIENT THAT WAS NEVER BUILT is the same trap one level down. The phone's app is build output
  // and is not in git, so a server run straight from a clone that skipped the build has a web/, and
  // serves a page whose app 404s: a blank phone, and nothing here to say why. A runtime cf-sync
  // staged always has it (cf-sync builds and checks the client before it copies anything).
  const unbuilt = webPresent && fs.existsSync(path.join(WEB, 'src', 'phone.jsx')) && !fs.existsSync(path.join(WEB, 'phone.js'));
  log(unbuilt ? `  client: NOT BUILT at ${WEB} — there is no phone.js, so the app will not load. Build it (pnpm run build, in ${REPO}) or stage a runtime with cf-sync.`
    : webPresent ? `  client: ${WEB}` :
    `  client: NONE at ${WEB} — the API works, but there is no PWA to open. If this is the staged runtime, cf-sync's dir list has to include web/.`);
  if (kind === 'loopback') log('  loopback only: reachable from this machine (and from a tunnel process on it), nothing else');
  // An overridden port leaves the configured origins naming the old one, and WebAuthn is
  // checked against those — so the passkey would be refused with a confusing message
  // rather than an obvious one. Say it here instead.
  if (port !== c.port || bind !== c.bind)
    log(`  WARNING: --bind/--port override the config (${c.bind}:${c.port}); origins still say ${c.origins.join(' ')}, and a passkey is checked against those. Re-run \`fleet-serve init\` to make this permanent.`);
  if (kind === 'tailnet' && !c.tls) log('  WARNING: no TLS. WireGuard encrypts the hop, but a browser will refuse WebAuthn on a non-localhost http:// origin. Get a cert: tailscale cert <name>.ts.net');
  const pm = pmsetWarning();
  if (pm) log(`  WARNING: ${pm}`);
  if (!c.clients.length) log('  no clients enrolled yet — run: fleet-serve enroll phone');
  const ch0 = auditVerify();
  if (!ch0.ok && ch0.n) log(`  WARNING: audit chain broken at row ${ch0.at} (${ch0.why})`);
  armAwake();
  {
    const ls = loadSessions();
    if (ls.kept || ls.dropped) log(`  sessions: ${ls.kept} restored from ${SESSIONS}${ls.dropped ? `, ${ls.dropped} expired or revoked dropped` : ''}`);
  }
  setInterval(sweep, 30000).unref();
  // A connected app's photo goes at its 24 hours even if nothing asks for it again (§4).
  // A voice turn's clip has the same life, and the same sweep.
  setInterval(() => {
    try { media.sweepAttachments(); } catch (e) { log(`connect: attachment sweep failed: ${e.message}`); }
    try { media.sweepAudio(); } catch (e) { log(`connect: audio sweep failed: ${e.message}`); }
  }, 10 * 60 * 1000).unref();
  armPushWatch();
  armWatchPoller();
  automations.start();
  armGhostKeeper();
  armGhostLearner();
  // RELAY (above): a link while this machine has joined one, matched to relay.json every two
  // seconds, so a join, a revoke or a leave typed in a terminal reaches it without a restart.
  const relaySrv = relayServer();
  const relayTick = () => relayKeep(relaySrv).catch((e) => log(`relay: ${e.message}`));
  await relayTick();
  if (relayRun) log(`  relay: ${relayState().url} as ${relayState().label || relayState().machine} · ${relayState().devices.filter((d) => !d.pending).length} device(s)`);
  setInterval(relayTick, Math.max(50, Number(process.env.GHOSTFLEET_RELAY_POLL_MS) || 2000)).unref();
  if (ledgerWhy) log(`  waiting on you: OFF — ${ledgerWhy}`);
  {
    const n = allSubs().length, pc = loadConfig().push;
    log(n ? `  push: ${n} subscription${n === 1 ? '' : 's'}, ${pc.detail} · scan ${pc.scan}s · one per ${pc.debounce}s · silent while polled within ${pc.quiet_after_poll}s · ${pc.at_mac_idle > 0 ? `held while at a keyboard (${process.platform === 'darwin' ? 'Mac input, unlocked, ' : ''}a fleet tmux keystroke${peers().peers.length ? ', or a paired host saying so' : ''} within ${pc.at_mac_idle}s) for up to ${pc.at_mac_hold}s` : 'at-the-keyboard hold off'}`
          : '  push: nothing subscribed — a home-screen PWA subscribes from its settings sheet (docs/mobile.md §9)');
    if (pc.apns) { const a = apnsNow(); log(`  push: native app ${a.ok ? `${a.bundle_id}, ${a.environment}` : `NOT READY: ${a.problem}`}`); apnsSaid = a.problem; }
  }
  // SHUTTING DOWN IS THE SAME TRUNCATION BUG AS process.exit() AFTER A console.log, one
  // layer out: a socket write is asynchronous, so tearing the process down while a
  // response is still draining cuts it at the pipe buffer with no error on either side —
  // and from the phone that is a malformed body, not a failed request. So: stop accepting,
  // let the in-flight ones finish, drop the idle keep-alives that would otherwise hold
  // close() open forever, and only cut things off after a grace long enough for a real
  // response — saying so when it comes to that, rather than exiting silently.
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
    if (stopping) { log(`${sig} again — exiting now`); process.exit(1); }
    stopping = true;
    persistSessions();                    // the last few seconds of slide, before anything else
    // An upgraded socket is no longer the server's to drain, so close() would wait on it
    // for the whole grace. Say goodbye to each terminal; the tabs stay open in tmux.
    for (const t of [...terms]) t.end(1001, 'fleet-serve is restarting — open the terminal again');
    for (const v of [...views]) v.end(1001, 'fleet-serve is restarting — open the live view again');
    try { relayRun?.link.stop(); } catch {}
    log(`${sig} — draining, then stopping`);
    const live = [server, localSrv].filter(Boolean);
    let open = live.length;
    const closed = () => { if (--open === 0) { log('stopped'); process.exit(0); } };
    for (const srv of live) { srv.close(closed); srv.closeIdleConnections?.(); }
    setTimeout(() => { log('grace expired with a request still open — cutting it off'); process.exit(0); }, 15000).unref();
  });
}

// ── RELAY: the phone's way in from anywhere (docs/relay.md) ─────────────────
// A third listener, and the only one that is not a socket. The machine keeps one outbound link
// to a relay it joined; a phone's session arrives on it as a Noise tunnel that only this machine
// and that phone can read, and each request inside it is parsed by node's own HTTP code from an
// in-memory stream (lib/relay/machine.mjs). That stream carries the tunnel's frozen identity —
// { relay, device, client, session } — and scopeOf, allowedHosts, localRequest and api() judge
// it by that and by nothing the request says.
//
// What a tunnel is NOT: a connection from 127.0.0.1. It is never re-sent to the localhost
// listener, because that listener hands local trust to a request shaped like a local browser,
// and a forwarder would have given that trust to every paired phone.
//
// The state is relay/ beside serve.json (lib/relay/state.mjs). The CLI and this daemon both write
// relay.json, under a lock; the daemon looks at it every two seconds, which is how a revoke or a
// pairing window typed in a terminal reaches a running link.
const RELAY_DIR = RS.relayDirFor(CONFIG);
const RELAY_JSON = path.join(RELAY_DIR, 'relay.json');
let relayCache = null, relayStampSeen = null;
// The inode is in the stamp: every write is a rename, so a rewrite of the same size in the same
// millisecond (a fail counter going from 1 to 2) is still a new file.
const relayStamp = () => { try { const st = fs.statSync(RELAY_JSON); return `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { return ''; } };
function relayState() {
  const st = relayStamp();
  if (st !== relayStampSeen) {
    try { relayCache = st ? RS.readRelay(RELAY_DIR) : null; }
    catch (e) { log(`relay: ${e.message} — the relay is off until it is fixed`); relayCache = null; }
    relayStampSeen = st;
  }
  return relayCache;
}
function relayUpdate(fn) { try { return RS.updateRelay(RELAY_DIR, fn); } finally { relayStampSeen = null; } }

function relayScope() {
  const r = relayState(), o = r ? RS.checkClientOrigin(r.client_origin) : null;
  // No relay, or a client origin that does not parse: a scope nothing can match, so every
  // passkey check and every Host check fails closed.
  if (!o || o.error) return { rp_id: '\0no-relay', origins: [], host: '', local: false, relay: true };
  return { rp_id: o.rp_id, origins: [o.value], host: o.host, local: false, relay: true };
}

const RELAY_REFUSED = new Set(['/api/auth/register', '/api/auth/assert', '/api/pair/accept', '/api/voice/ask', '/api/phone-pair', '/api/desk-enrol', '/api/sms']);
const relayRefused = (p) => RELAY_REFUSED.has(p) || p.startsWith('/api/connect/') || p.startsWith('/api/relay/') || CONNECT_APP.test(p);
// Headers that claim something about the network path or about another identity. Through a
// tunnel the device key says who is asking and the machine says from where, so a phone sending
// one of these is either confused or trying it on, and is told no rather than ignored.
// X-Fleet-Assertion is the one exception: it is a passkey assertion, checked on its own.
const RELAY_BAD_HEADER = /^(?:x-fleet-|x-forwarded-|tailscale-|forwarded$|x-real-ip$|via$)/;
function relayHeaderRefused(req) {
  if (!req.ls?.relay) return null;
  for (const h of Object.keys(req.headers)) if (RELAY_BAD_HEADER.test(h) && h !== 'x-fleet-assertion') return h;
  return null;
}

// The pairing window: five minutes, one phone (relay.md §6.2). The code itself
// goes into the link and is not kept; only the key it makes is.
// `by` is the device that opened it from Connect a phone ('' for local trust and the terminal), so
// GET /api/relay/pair tells only that device about it, as /api/phone-pair does.
// `first`: opened by local trust alone, before any passkey was enrolled (windowGate); the phone it
// pairs is refused if one has been by the time it pairs or registers (relayHooks).
function relayOpenPair(name = '', by = '', first = false) {
  const code = RS.newPairCode(), wid = rand(9), exp = now() + RS.PAIR_TTL;
  const r = relayUpdate((cur) => {
    if (!cur) return { value: { error: 'this machine has not joined a relay — fleet-serve relay join <join-code>' } };
    if (!cur.identity) return { value: { error: `${RELAY_JSON} has no identity — run fleet-serve relay rotate --identity` } };
    cur.pair = { psk: b64u(RS.pskOf(code)), exp, wid, by, ...(first ? { first: true } : {}) };
    return { write: cur, value: cur };
  });
  if (r.error) return r;
  const label = String(name || r.label || os.hostname().split('.')[0] || 'machine').replace(/[^\w .-]/g, '').slice(0, 32);
  return { link: RS.pairLink({ client_origin: r.client_origin, url: r.url, machine: r.machine, pub: Buffer.from(r.identity, 'base64url'), code, name: label }),
           exp, wid };
}

// A device's serve.json client: `relay-<device>`, with this listener's passkeys on it. Revoking it
// is the ordinary revoke, so every place that already honours a revoke honours this one.
const relayClientOf = (id) => `relay-${id}`;
function relayDropDevice(id, why) {
  const d = relayUpdate((cur) => {
    const x = cur?.devices.find((y) => y.id === id);
    if (!x) return { value: null };
    cur.devices = cur.devices.filter((y) => y.id !== id);
    return { write: cur, value: x };
  });
  const c = loadConfig(), cl = c.clients.find((x) => x.id === relayClientOf(id));
  if (cl && !cl.revoked) { cl.revoked = true; cl.creds = []; cl.revoked_at = now(); delete cl.push; delete cl.list_key; saveConfig(c); }
  const gone = cl ? dropPersistedSessions(cl.id) : 0;
  for (const k of [...sessions.keys()]) if (sessions.get(k).client === relayClientOf(id)) sessions.delete(k);
  relayRun?.link.closeDevice(id, 'revoked');
  if (d || cl) auditAppend({ ts: now(), client: relayClientOf(id), ip: 'cli', verb: 'relay_revoke', subject: id, result: 'ran', output: why });
  return { device: d, sessions: gone };
}

// The hooks the link calls (lib/relay/machine.mjs RelayLink). Each answer is read from the state
// at the moment it is asked, so nothing the link holds can outlive a revoke.
function relayHooks(server) {
  const sc = () => relayScope();
  const room = (ip) => rateRoom('auth', ip, { setHeader() {} });
  const failed = (ip) => { rateBucket('auth', ip).b.n++; };
  // What the phone needs to make its passkey, for this session. `left` is how long it may still
  // come back to finish, in seconds because its clock is its own.
  const paired = (d, tun) => ({ t: 'paired', device: d.id, challenge: newChallenge(sc().rp_id, tun.hash), rp_id: sc().rp_id,
    user: { id: d.client, name: d.name }, left: Math.max(0, d.exp - now()) });
  return {
    server,
    host() { const s = sc(); return { host: s.host, origin: s.origins[0] || '' }; },
    // Whether this tunnel's sign-in is live, asked without using it: liveSession() would start its 15 minutes again.
    signed(tun) {
      const s = tun.token ? sessions.get(sha256(tun.token)) : null;
      return !!s && s.exp > now() && s.via === 'relay' && s.client === tun.device?.client && sessionClientLive(s);
    },
    status(snap) { RS.writeStatus(RELAY_DIR, snap); },
    device(pub) {
      const d = relayState()?.devices.find((x) => x.pub === pub);
      const cl = d && clientById(d.client);
      if (!d || !cl || cl.revoked) return null;
      // Paired and not yet holding a passkey: let back in to make it, while its window would still
      // have been open and not a second longer.
      if (d.pending) return (d.exp || 0) > now() ? { id: d.id, client: d.client, pending: true } : null;
      return { id: d.id, client: d.client };
    },
    deviceLive(id) {
      const d = relayState()?.devices.find((x) => x.id === id);
      if (!d) return false;
      if (d.pending) return true;                  // paired a moment ago, its passkey still to come
      const cl = clientById(d.client);
      return !!cl && !cl.revoked;
    },
    pairing() {
      const w = relayState()?.pair;
      return w && w.exp > now() ? { psk: new Uint8Array(Buffer.from(w.psk, 'base64url')) } : null;
    },
    // The first record of a pairing session. The code has already been proved (the record
    // decrypted under keys it was mixed into); this spends the window and makes the device.
    async pair(tun, h) {
      const name = String(h.name || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40) || 'phone';
      const id = rand(12);
      const dev = relayUpdate((cur) => {
        const w = cur?.pair;
        if (!w || w.exp <= now()) return { value: null };
        if (cur.devices.some((d) => d.pub === tun.pub)) { cur.pair = null; return { write: cur, value: null }; }
        // A window local trust opened alone, before any passkey existed, closes once one does
        // (windowGate, enrolRefusal): the same rule as a code's, on the relay's own door.
        if (w.first && passkeyEnrolled(loadConfig())) { cur.pair = null; return { write: cur, value: null }; }
        const d = { id, pub: tun.pub, client: relayClientOf(id), name, created: now(), pending: true, exp: w.exp, ...(w.first ? { first: true } : {}) };
        cur.devices.push(d); cur.pair = null;
        // Which window this phone spent, for the sheet that showed its QR (GET /api/relay/pair).
        cur.pair_used = { wid: w.wid, by: w.by || '', device: id };
        return { write: cur, value: d };
      });
      if (!dev) return { reply: { t: 'bye', reason: 'pair_closed' }, close: true };
      const c = loadConfig();
      c.clients = c.clients.filter((x) => x.id !== dev.client);
      c.clients.push({ id: dev.client, created: now(), revoked: false, creds: [], relay: dev.id, name });
      saveConfig(c);
      log(`relay: paired '${name}' as device ${dev.id} — waiting for its passkey`);
      return { device: { id: dev.id, client: dev.client }, reply: paired(dev, tun) };
    },
    // THE PASSKEY STEP, COME BACK TO (relay.md §6.2). The step waits for a person, and a phone put
    // down for longer than a session lasts (45 seconds) lost it with the code already spent. The
    // code stays spent: what opens this session is the device key the code let in, which no other
    // phone has. A challenge is good in the session it was made for, so each one gets its own.
    resume(tun) {
      const d = relayState()?.devices.find((x) => x.id === tun.device.id);
      if (d?.pending) return { reply: paired(d, tun) };
      // It has its passkey, and the answer that said so was lost with the session it was sent on.
      return { reply: { t: 'paired', device: tun.device.id, rp_id: sc().rp_id, done: true, cred: clientById(tun.device.client)?.creds?.[0]?.id || null } };
    },
    // The passkey, made on the bootstrap's page for this device, in a session of the pairing's own.
    async register(tun, h) {
      const s = sc(), ip = `relay:${tun.device?.id || 'pairing'}`;
      const d = tun.device && relayState()?.devices.find((x) => x.id === tun.device.id);
      if (!tun.pairing || !d || !d.pending) return { reply: { t: 'auth_fail', reason: 'a passkey is registered only in the session that paired this phone' } };
      const c = loadConfig();
      // ...and its passkey too, if one was enrolled some other way between the pairing and now.
      if (d.first && passkeyEnrolled(c)) {
        relayDropDevice(d.id, 'a passkey was enrolled while it paired through a window opened on local trust alone');
        tun.close('machine_closed', { t: 'bye', reason: 'pair_closed' });
        return { reply: { t: 'auth_fail', reason: 'a passkey was set up on this computer while this phone paired — pair it again from a device that has one' } };
      }
      const v = verifyRegistration(h, c, tun.ls);
      if (v.error) {
        failed(ip);
        // Counted on the device and not on the session, or a new session would be three more tries.
        const tries = relayUpdate((cur) => { const x = cur?.devices.find((y) => y.id === d.id); if (!x) return { value: 3 }; x.tries = (x.tries || 0) + 1; return { write: cur, value: x.tries }; });
        if (tries >= 3) {
          tun.close('machine_closed', { t: 'bye', reason: 'pair_closed' });
          relayUndoPair(d.id, 'was refused three times');
          return { reply: { t: 'auth_fail', reason: v.error } };
        }
        return { reply: { t: 'auth_fail', reason: v.error, challenge: newChallenge(s.rp_id, tun.hash) } };
      }
      const cl = c.clients.find((x) => x.id === d.client);
      if (!cl) return { reply: { t: 'auth_fail', reason: 'this device was removed while it paired' } };
      cl.creds = [v.cred]; cl.revoked = false;
      enrolNotice(c, cl, v.cred, { how: 'relay', name: d.name });
      saveConfig(c);
      relayUpdate((cur) => { const x = cur?.devices.find((y) => y.id === d.id); if (!x) return { value: false }; for (const k of ['pending', 'first', 'exp', 'tries']) delete x[k]; return { write: cur, value: true }; });
      tun.registered = true;
      const sess = mintSession(cl.id, 'relay-pair', s.rp_id, 'relay');
      tun.token = sess.token;
      auditAppend({ ts: now(), client: cl.id, ip, verb: 'enroll', subject: v.cred.id.slice(0, 12), result: 'ran', output: `relay device '${d.name}' paired with a passkey` });
      log(`relay: device ${d.id} ('${d.name}') has its passkey`);
      return { reply: { t: 'auth_ok', token: sess.token, expires_at: sess.expires_at, device: d.id } };
    },
    async auth(tun, h) {
      const s = sc();
      const given = typeof h.token === 'string' && h.token;
      const ses = given ? liveSession(h.token, s.rp_id) : null;
      if (ses && ses.via === 'relay' && ses.client === tun.device.client) { tun.token = h.token; return { reply: { t: 'auth_ok', expires_at: ses.exp } }; }
      // Asked to authenticate again and not given a live session: the tunnel is locked from here
      // on. It was already locked for a token that died; this also covers the phone LOCKING an
      // open machine (auth with no token), which before this went on carrying the old session.
      //   A LOCK ENDS THE SIGN-IN, as /api/auth/end does on the other listeners: the one this tunnel
      // carries and no other, and on the disk too, so a restart does not bring it back. This half
      // stands alone, because the phone's page is published separately and may be older. A token that
      // is dead, or another device's, is not a lock: it says nothing about the session here.
      if (!given && tun.token) {
        sessions.delete(sha256(tun.token)); persistSessions();
        log(`relay: device ${tun.device.id} locked, and its sign-in ended`);
      }
      tun.token = null;
      const cl = clientById(tun.device.client);
      return { reply: { t: 'need_passkey', challenge: newChallenge(s.rp_id, tun.hash), rp_id: s.rp_id,
                        allow: (cl && !cl.revoked ? cl.creds || [] : []).map((x) => x.id) } };
    },
    async assert(tun, h) {
      const s = sc(), ip = `relay:${tun.device.id}`;
      if (!room(ip)) return { reply: { t: 'auth_fail', reason: 'too many refused passkey attempts — wait a minute' } };
      const v = verifyAssertion(h, loadConfig(), tun.ls);
      if (v.error) { failed(ip); log(`relay: auth FAILED for device ${tun.device.id}: ${v.error}`); return { reply: { t: 'auth_fail', reason: v.error } }; }
      const sess = mintSession(v.client.id, v.purpose || 'open', s.rp_id, 'relay');
      tun.token = sess.token;
      return { reply: { t: 'auth_ok', token: sess.token, expires_at: sess.expires_at } };
    },
  };
}

// The listener that never listens: the link hands it each tunnel request as a 'connection'.
function relayServer() {
  const srv = http.createServer((req, res) => { req.ls = req.socket.relayLs; requestHandler(req, res); });
  srv.headersTimeout = 20000;
  srv.requestTimeout = 20 * 60 * 1000;
  srv.keepAliveTimeout = 65000;
  srv.on('clientError', (e, sock) => { try { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {} });
  srv.on('upgrade', (req, sock) => { req.ls = sock.relayLs; upgradeHandler(req, sock); });
  return srv;
}

let relayRun = null;                 // { key, link } while a link runs
// Start, stop or restart the link to match relay.json: called at start and every two seconds.
//   ONE RUN AT A TIME. A run waits for its key between finding no link and keeping the one it
// starts, and a run that came in during that wait started another. Only the last was kept, so
// nothing could stop the rest: each took the machine's place at the relay from the others until
// the daemon ended, a leave included. A run that finds one in progress leaves it to the next
// tick, which reads relay.json again, so what changed meanwhile is acted on then.
let relayKeeping = false;
async function relayKeep(srv) {
  if (relayKeeping) return;
  relayKeeping = true;
  try { await relayMatch(srv); } finally { relayKeeping = false; }
}
async function relayMatch(srv) {
  relaySweepPending();
  const r = relayState();
  const key = r && r.identity ? `${r.url}\n${r.machine}\n${r.identity}` : '';
  if (relayRun && relayRun.key !== key) {
    relayRun.link.stop(); relayRun = null;
    log(key ? 'relay: the relay settings changed — reconnecting' : 'relay: left the relay — link stopped');
  }
  if (!relayRun && key) {
    const raw = RS.readNoise(RELAY_DIR);
    if (!raw || !RS.readLinkKey(RELAY_DIR)) { log(`relay: ${RELAY_DIR} is missing its keys — the relay is off. fleet-serve relay status says more.`); relayStampSeen = null; return; }
    const backend = await noiseBackend();
    const noise = await backend.keyPairFromPrivate(raw);
    if (b64u(noise.pub) !== r.identity) { log('relay: noise.key does not match relay.json\'s identity — the relay is off until `fleet-serve relay rotate --identity`'); return; }
    let limits = {};
    try { limits = JSON.parse(process.env.GHOSTFLEET_RELAY_LIMITS || '{}'); } catch {}
    const link = new RelayLink({ url: r.url, machine: r.machine, noise, backend, hooks: relayHooks(srv), log,
      linkKey: () => RS.readLinkKey(RELAY_DIR), limits });
    relayRun = { key, link };
    link.start();
  }
  if (r?.self && relayRun?.link.refusedAs === 'unknown') await relayLetGo(r);
  relayRun?.link.sweepDevices();
}
function relayUndoPair(id, why = 'did not make its passkey in time') {
  const d = relayUpdate((cur) => {
    const x = cur?.devices.find((y) => y.id === id && y.pending);
    if (!x) return { value: null };
    cur.devices = cur.devices.filter((y) => y !== x);
    return { write: cur, value: x };
  });
  if (!d) return;
  const c = loadConfig();
  const n = c.clients.length;
  c.clients = c.clients.filter((x) => !(x.id === d.client && !(x.creds || []).length));
  if (c.clients.length !== n) saveConfig(c);
  log(`relay: '${d.name}' ${why} — that pairing is undone`);
}
// A phone that paired and never made its passkey is not left with a pinned key and no way to use it.
// It has until its window's own end to come back (relayHooks device); past that it is undone, unless
// it is on the line, where it may finish what it is in the middle of. One written with no end, by a
// version that undid it the moment its session closed, was cut off by the daemon stopping.
function relaySweepPending() {
  for (const d of relayState()?.devices || [])
    if (d.pending && !((d.exp || 0) > now()) && !relayRun?.link.holds(d.id)) relayUndoPair(d.id);
}

// ── joining: the CLI's and Connect a phone's (POST /api/relay/join) ─────────
// What a join can fail on, as a word the app turns into a sentence (web/ui/phonepair.jsx) and a
// text the terminal prints as it is.
class RelayJoinError extends Error { constructor(why, text) { super(text); this.why = why; } }
// THE PAGE A CODE PASTED INTO THE APP MAY NAME (docs/relay.md §9). A join code is opaque, and the
// page in it is what every phone paired from this machine's relay QR will open, and that page is
// handed the phone's key to this machine. The relay URL is not the risk: the official page's CSP
// reaches only our relays, and a relay carries ciphertext. The page is. Before the app could join,
// naming a page took a terminal and three visible URLs; a paste is one opaque string from whoever
// says "paste the code you were given". So the app's join takes the official page, or one the
// owner listed on THIS machine under `relay_client_origins` in serve.json (a self-hosted page),
// and refuses anything else before the relay is asked. The terminal's join takes any page: the
// one typing it is the one self-hosting, and it prints the page it joined.
function relayPages(c) {
  const listed = Array.isArray(c && c.relay_client_origins) ? c.relay_client_origins : [];
  return [DEFAULT_CLIENT_ORIGIN, ...listed.map((o) => RS.checkClientOrigin(o)).filter((o) => !o.error).map((o) => o.value)];
}
// One join at a time in this process. Two taps on Join (or a paste and a retry) would otherwise
// both read "not joined", both sign in, and the second relay.json would overwrite the first. The
// check is made again under relay.json's lock just before the write, for the CLI running beside
// the daemon: the loser's enrolment at the relay is then left unused, and it says so.
let relayJoining = false;
// BY ITSELF, with no invite: on the relay this installation names (join-code.mjs ownRelay), from the tap on Connect
// a phone or `relay pair`, and never before. → what relayJoin answers, or null when it is on a relay already.
//   The page is the official one, or the first that this installation lists when it names a relay of its own: the
// official page reaches only our relays.
async function relayJoinItself(c) {
  const url = ownRelay(c);
  let cur = null;
  try { cur = RS.readRelay(RELAY_DIR); } catch (e) { throw new RelayJoinError('broken', e.message); }
  if (cur || !url) return null;
  try { return await relayJoin({ url, client: relayPages(c)[url === DEFAULT_RELAY ? 0 : 1] || DEFAULT_CLIENT_ORIGIN, self: true }); }
  catch (e) { if (e.why === 'joined') return null; throw e; }       // the terminal was first, and that is as good
}
// LET GO: a place on that relay is lent (docs/relay.md §5.1), and one that no phone used, or that nobody saw for
// long, goes to somebody else. The relay then says it does not know this computer. Where a phone knows it, or a
// QR is on the screen, it asks again, as itself, for its id is made from its key. Otherwise it is on no relay any
// more, and the next tap joins again.
let relayAskedAgain = 0;
async function relayLetGo(r) {
  const qr = r.pair && r.pair.exp > now();
  if (!r.devices.length && !qr) {
    relayUpdate((cur) => (cur && cur.self && cur.machine === r.machine && !cur.devices.length && !(cur.pair?.exp > now()) ? { write: null } : {}));
    log('relay: no phone uses this computer, and its place there went to another one. Connect a phone joins again.');
    return;
  }
  if (now() - relayAskedAgain < (qr ? 20 : 3600)) return;
  relayAskedAgain = now();
  let s;
  try { s = await relaySignIn({ url: r.url, kind: 'signup', linkKey: RS.readLinkKey(RELAY_DIR) }); }
  catch (e) { log(`relay: this computer lost its place there, and did not get one now (${e.message}) — asking again later`); return; }
  try { s.ws.close(1000, 'joined'); } catch {}
  // Another id: its link key was changed after it joined (relay rotate), and its phones know the old one.
  if (s.machine !== r.machine) log('relay: this computer has a new place there, under a new id: its phones have to be connected again');
  relayUpdate((cur) => (cur && cur.self && cur.machine === r.machine ? { write: { ...cur, machine: s.machine } } : {}));
  if (s.machine === r.machine) relayRun?.link.again();
}
async function relayJoin({ url: url0, invite, client, self = false }) {
  if (relayJoining) throw new RelayJoinError('busy', 'this machine is already joining a relay');
  relayJoining = true;
  try {
    let cur;
    try { cur = RS.readRelay(RELAY_DIR); } catch (e) { throw new RelayJoinError('broken', e.message); }
    if (cur) throw new RelayJoinError('joined', `already joined to ${cur.url} as ${cur.label || cur.machine} — fleet-serve relay leave first`);
    const co = RS.checkClientOrigin(client);
    if (co.error) throw new RelayJoinError('client', co.error);
    let url;
    try { url = normalizeRelayUrl(url0); } catch (e) { throw new RelayJoinError('url', e.message); }
    const keys = RS.ensureKeys(RELAY_DIR);
    let s;
    try { s = await relaySignIn({ url, kind: self ? 'signup' : 'join', invite, linkKey: keys.link }); }
    catch (e) {
      if (self && e.reason) throw new RelayJoinError(e.reason === 'no_room' ? 'no_room' : 'refused', `${url}: ${e.message}`);
      // The relay answered and said no (e.reason is its word), or it never answered at all. Only
      // the second is this computer's network; an invite the relay will not take is never that.
      if (e.reason === 'invite' || e.reason === 'refused') throw new RelayJoinError('used', `the relay refused that invite (${e.message}) — it is single use and good for 24 hours; ask for a new one`);
      if (e.reason) throw new RelayJoinError('refused', `${url} refused to let this machine join (${e.message}) — ask for a new invite`);
      throw new RelayJoinError('offline', `could not join ${url}: ${e.message}`);
    }
    try { s.ws.close(1000, 'joined'); } catch {}
    const backend = await noiseBackend();
    const identity = b64u((await backend.keyPairFromPrivate(keys.noise)).pub);
    const raced = relayUpdate((now0) => now0 ? { value: now0 }
      : { write: { v: RS.RELAY_V, url, machine: s.machine, label: s.label, client_origin: co.value, identity, joined: now(), devices: [], pair: null, ...(self ? { self: true } : {}) }, value: null });
    if (raced) throw new RelayJoinError('joined', `joined ${raced.url} from somewhere else while this join ran; the relay's new entry for this machine (${s.machine}) goes unused`);
    return { url, machine: s.machine, label: s.label, client: co.value };
  } finally { relayJoining = false; }
}

// ── fleet-serve relay … ─────────────────────────────────────────────────────
const RELAY_USAGE = `fleet-serve relay — reach this machine from anywhere, through a relay (docs/relay.md)

  fleet-serve relay join <join-code>                       the one code relay-admin prints
  fleet-serve relay join <relay-url> <invite> --client https://<client-host>
  fleet-serve relay pair [--name <shown on the phone>] [--qr]   a five-minute, one-phone pairing QR and link
  fleet-serve relay status                                the link, the devices, an open window
  fleet-serve relay devices                               the paired phones
  fleet-serve relay revoke <device>                       that phone is out, at once
  fleet-serve relay rotate [--identity]                   a new link key; --identity: every phone pairs again
  fleet-serve relay leave [--force]                       off the relay; --force: without telling it`;

async function relayCli(argv) {
  const sub = argv[1];
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const say = (s) => console.log(s);
  const fail = (s, code = 1) => { console.error(`fleet-serve relay: ${s}`); process.exitCode = code; };
  const ago = (t) => { const s = now() - t; return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 129600 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`; };
  const alive = (st) => { if (!st || !st.pid) return false; try { process.kill(st.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  let r;
  try { r = RS.readRelay(RELAY_DIR); } catch (e) { if (sub !== 'leave') return fail(e.message); r = null; }

  if (!sub || sub === 'help' || sub === '-h' || sub === '--help') { say(RELAY_USAGE); return; }

  if (sub === 'join') {
    // Two forms: the three parts, or the one join code relay-admin prints that carries them
    // (lib/relay/join-code.mjs). A code is one argument with no --client beside it: it already
    // names the page, and a second answer to "which page" would have to lose to one of them.
    const a2 = argv[2], a3 = argv[3], client = flag('--client');
    const oneCode = a2 && !a2.startsWith('-') && (!a3 || a3.startsWith('-'));
    let want;
    if (oneCode) {
      if (client) return fail('a join code already names the page the phone opens: give it alone, without --client', 2);
      const jc = parseJoinCode(a2);
      if (jc.why) return fail(jc.error, 2);
      want = jc;
    } else {
      if (!a2 || !a3 || a2.startsWith('-') || a3.startsWith('-')) return fail(`join needs a join code, or a relay URL and an invite\n\n${RELAY_USAGE}`, 2);
      if (!client) return fail('join needs --client https://<client-host>: the page the phone opens, and the host its passkey is made for', 2);
      want = { url: a2, invite: a3, client };
    }
    let j;
    try { j = await relayJoin(want); }
    catch (e) { return fail(e.message, e.why === 'client' || e.why === 'url' ? 2 : 1); }
    auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_join', subject: j.machine, result: 'ran', output: `joined ${j.url} as '${j.label}'; phones will open ${j.client}` });
    say(`joined ${j.url} as '${j.label || j.machine}' (machine ${j.machine}).`);
    // The page, said every time: it is what each phone paired from here opens, and hands its key to.
    say(`Phones paired from it will open ${j.client}${j.client === DEFAULT_CLIENT_ORIGIN ? ', the official page.'
      : `. That is not the official page (${DEFAULT_CLIENT_ORIGIN}): every phone paired from this machine trusts it with its key.`}`);
    say('A running fleet-serve connects within a few seconds. Next: fleet-serve relay pair');
    return;
  }
  // The tap's other form: where this installation joins a relay by itself, `pair` joins it first.
  if (!r && sub === 'pair') {
    let j;
    try { j = await relayJoinItself(loadConfig()); r = RS.readRelay(RELAY_DIR); }
    catch (e) { return fail(e.why === 'no_room' ? 'the relay takes no new computers right now: try tomorrow, or connect the phone over Tailscale (fleet-serve enroll)' : e.message); }
    if (j) {
      auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_join', subject: j.machine, result: 'ran', output: `joined ${j.url} by itself; phones will open ${j.client}` });
      say(`joined ${j.url} (machine ${j.machine}).`);
    }
  }
  if (!r && !(sub === 'leave' && argv.includes('--force')))
    return fail(`this machine has not joined a relay${sub === 'leave' ? ` (or ${RELAY_JSON} is unreadable: --force removes what is there)` : ''} — fleet-serve relay join <join-code>, the code relay-admin prints`);

  if (sub === 'pair') {
    const w = relayOpenPair(flag('--name') || '');
    if (w.error) return fail(w.error);
    auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_pair_open', subject: w.wid, result: 'ran', confirmed: 'terminal', output: 'a relay pairing window opened from the terminal' });
    const st = RS.readStatus(RELAY_DIR);
    // As `fleet-serve enroll` draws its QR: on a terminal, or asked for with --qr.
    if (process.stdout.isTTY || argv.includes('--qr')) {
      let qr = null, why = '';
      // `under`: the lines printed below it, wrapped, and a prompt. A QR whose top scrolled off reads nowhere.
      try { qr = terminalQr(w.link, { columns: process.stdout.columns, rows: process.stdout.rows, under: 14 }); } catch (e) { why = e.message; }
      if (!qr) say(`No QR: ${why}.`);
      else if (process.stdout.columns && process.stdout.columns < qr.width) say(`No QR: this window is ${process.stdout.columns} columns wide and it needs ${qr.width}.`);
      else say(`${qr.text}\nScan it with the phone's camera, within five minutes. It works once.${qr.large ? '' : `\nIf it does not read, open the link. A window of ${qr.needs.columns}x${qr.needs.rows} draws a larger one.`}\n`);
    }
    say('Open this on the phone, within five minutes. It works once:');
    say('');
    say(`  ${w.link}`);
    say('');
    say('Anyone who sees this link in the next five minutes can pair a phone, so show it only to that phone.');
    if (!alive(st) || st.state !== 'up')
      say(`\nNOTE: this machine's link is not up (${!alive(st) ? 'no fleet-serve is running' : st.state + (st.error ? `: ${st.error}` : '')}), so the phone will find it offline.`);
    return;
  }

  if (sub === 'status') {
    const st = RS.readStatus(RELAY_DIR);
    const live = alive(st);
    say(`relay    ${r.url}`);
    say(`machine  ${r.label || '-'} (${r.machine})`);
    say(`client   ${r.client_origin}`);
    say(`link     ${!st ? 'no running fleet-serve has reported' : !live ? `down — no fleet-serve is running (it last said ${st.state})` : `${st.state}${st.error ? ` — ${st.error}` : ''} · since ${new Date(st.since).toISOString().slice(0, 16).replace('T', ' ')}${st.state === 'up' ? ` · ${st.streams} open session${st.streams === 1 ? '' : 's'}` : ''}`}`);
    const n = r.devices.filter((d) => !d.pending).length;
    say(`devices  ${n}${n ? `: ${r.devices.filter((d) => !d.pending).map((d) => d.name).join(', ')}` : ''}`);
    say(`pairing  ${r.pair && r.pair.exp > now() ? `open, ${r.pair.exp - now()}s left` : 'closed'}`);
    return;
  }

  if (sub === 'devices') {
    if (!r.devices.length) { say('no paired phones — fleet-serve relay pair'); return; }
    for (const d of r.devices) say(`${d.id}  ${d.name}  paired ${ago(d.created)} ago${d.pending ? '  (pairing, no passkey yet)' : ''}`);
    return;
  }

  if (sub === 'revoke') {
    const id = argv[2];
    if (!id) return fail('revoke needs a device id (fleet-serve relay devices)', 2);
    if (!r.devices.some((d) => d.id === id)) return fail(`no device '${id}' (fleet-serve relay devices)`);
    const x = relayDropDevice(id, 'revoked from the terminal');
    say(`revoked '${x.device?.name || id}': its device key, passkey and sessions are gone${x.sessions ? ` (${x.sessions} persisted)` : ''}. A running fleet-serve closes its open sessions within two seconds.`);
    return;
  }

  if (sub === 'rotate') {
    if (argv.includes('--identity')) {
      // Every pin is to the old key, so every phone pairs again: the QR is the only thing allowed
      // to move a pin (relay.md §6.5).
      for (const d of [...r.devices]) relayDropDevice(d.id, 'rotate --identity');
      const raw = RS.newNoise(RELAY_DIR);
      const identity = b64u((await (await noiseBackend()).keyPairFromPrivate(raw)).pub);
      relayUpdate((cur) => cur ? { write: { ...cur, identity, devices: [], pair: null }, value: null } : { value: null });
      auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_rotate', subject: 'identity', result: 'ran', output: `new machine identity; ${r.devices.length} device(s) dropped` });
      say(`new machine identity. ${r.devices.length ? `${r.devices.length} phone(s) were removed and pair again with` : 'Pair a phone with'}: fleet-serve relay pair`);
      return;
    }
    const old = RS.readLinkKey(RELAY_DIR), neu = RS.newLinkKey();
    if (!old) return fail(`${RELAY_DIR} has no link.key — leave and join again`);
    try {
      const s = await relaySignIn({ url: r.url, kind: 'control', machine: r.machine, linkKey: old });
      try { await relayControl(s, { t: 'rotate', link_pub: relayLinkPub(neu), sig: relaySignLink(neu, r.url, s.challenge) }, 'rotated'); }
      finally { try { s.ws.close(1000, 'done'); } catch {} }
    } catch (e) { return fail(`the relay did not take the new link key (${e.message}); the old one stays`); }
    RS.writeLinkKey(RELAY_DIR, neu);
    auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_rotate', subject: 'link', result: 'ran', output: 'new link key enrolled at the relay' });
    say('new link key enrolled at the relay. Phones notice nothing; the running link uses it from its next connection.');
    return;
  }

  if (sub === 'leave') {
    const force = argv.includes('--force');
    if (r && !force) {
      try {
        const s = await relaySignIn({ url: r.url, kind: 'control', machine: r.machine, linkKey: RS.readLinkKey(RELAY_DIR) });
        try { await relayControl(s, { t: 'leave' }, 'left'); } finally { try { s.ws.close(1000, 'done'); } catch {} }
      } catch (e) { return fail(`could not tell ${r.url} (${e.message}). To leave without telling it: fleet-serve relay leave --force`); }
    }
    for (const d of [...(r?.devices || [])]) relayDropDevice(d.id, 'left the relay');
    const f = RS.files(RELAY_DIR);
    for (const x of [f.json, f.noise, f.link, f.status]) { try { fs.unlinkSync(x); } catch {} }
    auditAppend({ ts: now(), client: '-', ip: 'cli', verb: 'relay_leave', subject: r?.machine || '-', result: 'ran', output: force ? 'left without telling the relay' : `left ${r?.url}` });
    say(`left${r ? ` ${r.url}` : ''}${force ? ' (the relay was not told; whoever runs it can remove this machine)' : ''}. Every relay phone is removed.`);
    return;
  }
  return fail(`unknown relay command '${sub}'\n\n${RELAY_USAGE}`, 2);
}

// ── CLI ─────────────────────────────────────────────────────────────────────
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';    // no 0/O/1/I/L/U: it gets typed on a phone
const enrolCode = () => Array.from(crypto.randomBytes(10)).map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('').replace(/(.{5})(.{5})/, '$1-$2');

const USAGE = `fleet-serve — the fleet's HTTP endpoint, for the phone (docs/mobile.md)

  fleet-serve [--bind ADDR] [--port N]     run the daemon
  fleet-serve init --bind ADDR [--port N] [--rp-id HOST] [--origin URL]
  fleet-serve enroll <client-id> [--add] [--qr]
                                           open a one-time enrolment for a passkey; a terminal
                                           gets a QR a phone's camera opens (--qr: a pipe too)
  fleet-serve clients                      who is enrolled, and who is revoked
  fleet-serve revoke <client-id>           kill a client's token and its live sessions
  fleet-serve audit [-n N] [--verify]      the append-only log of every mutation
  fleet-serve push [--detail named|anonymous] [--test]
                                           who is subscribed, what a lock screen shows,
                                           and one real notification to prove it arrives
  fleet-serve push apns --key FILE --key-id ID --team-id ID --bundle-id ID [--env production|sandbox]
                                           send to a native app too, through Apple, with a key
                                           from your own Apple account (docs/OPERATIONS.md)
  fleet-serve push apns --details on|off   whether its alerts name projects and sessions. Apple
                                           can read an alert, so this is off unless turned on
  fleet-serve push apns off                stop sending to it, and forget these settings
  fleet-serve pair [--as LABEL]            open a one-time pairing with another machine (prints a code)
  fleet-serve pair <URL> <CODE> [--as LABEL] [--label LABEL] [--url THIS-URL]
                                           pair with the machine that printed the code: each
                                           then shows the other's projects in its web client
  fleet-serve pair --agents on|off [<host>]
                                           let a paired machine's sessions send, interrupt and
                                           spawn HERE through their fleet tools, ask for a file
                                           here that the person there names, and its Settings
                                           turn on a connected app's sign-in switch here (off by
                                           default; their reads, and turning a switch off, need
                                           none). <host> may be left out when there is only one
                                           pairing
  fleet-serve pairs                        the paired machines, when each was last heard from,
                                           and whether its sessions may act here
  fleet-serve unpair <host>                revoke a pairing, on both machines if the other answers
  fleet-serve relabel <host|self> <LABEL>  rename how a machine is shown here
  fleet-serve relay join|pair|status|devices|revoke|rotate|leave
                                           reach this machine from anywhere, end to end
                                           encrypted through a relay (fleet-serve relay help)
  fleet-serve check                        preflight: bind, funnel, config — no listen
  fleet-serve check-bind <addr>            classify one address and exit

Bind refusal is not configurable: loopback and the tailnet only. See §1 and §5.
Config: ${CONFIG}`;

// What `fleet-serve push` says about a native app: set up or not, what is missing, how many devices,
// and what Apple last answered. The key id is printed and the key never is.
function apnsLines(c, a = apnsNow(c)) {
  const n = allSubs().filter(isApns).length, devices = `${n} device${n === 1 ? '' : 's'}`;
  if (!a.configured) return [`native app not set up, so only browsers are sent to${n ? ` (${devices} waiting)` : ''}. How: docs/OPERATIONS.md, "Pushing to a native app"`];
  const out = [`native app ${a.ok ? `ready: ${a.bundle_id}, ${a.environment}, key ${a.key_id} from ${a.file}` : `NOT READY: ${a.problem}`} · ${devices}`];
  out.push(`  text     ${a.details && c.push.detail !== 'anonymous' ? 'names the project and the session, which Apple can read'
    : `names nothing, because Apple can read it${a.details ? ' (push detail is anonymous)' : ' (--details on names them)'}`}`);
  const l = AP.lastAnswer(APNS_STATE);
  out.push(`  Apple    ${!l ? 'has not been asked yet' : `last answer ${new Date(l.at * 1000).toLocaleString()}: ${apnsSays(l)}${l.outcome === 'sent' ? ', accepted' : l.outcome === 'maybe' ? ' (that push may have arrived)' : ''}`}`);
  if (AP.isRefusal(l)) out.push(`           ${AP.refusalWords(l.reason)}`);
  if (l?.reason === 'BadDeviceToken') out.push(`           that device's token is not one for ${a.environment}: a build run from Xcode gets a sandbox one, TestFlight and the App Store a production one`);
  return out;
}

// A GHOST'S SESSION, as far as a command can tell (bin/fleet-secret.mjs ghostSession, the same
// test): run from inside the ghosts home, or with the fleet slot of a ghost there. A ghost can
// clear both, which is why the guard refuses these verbs by name too.
function ghostSession() {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const home = real(ghosts.ghostsHome());
  const inside = (p) => p === home || p.startsWith(home + path.sep);
  let cwd = '';
  try { cwd = real(process.cwd()); } catch {}
  if (cwd && inside(cwd)) return true;
  const slot = process.env.CLAUDE_FLEET_SLOT || '';
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slot) && fs.existsSync(path.join(home, slot, '.ghost.json'));
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : (argv.includes('-h') || argv.includes('--help') ? 'help' : 'serve');
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };

  if (cmd === 'help') { console.log(USAGE); return; }

  // A GHOST'S SESSION MAKES NO DEVICE. The verbs that open a window a passkey is made through, or
  // that make a pairing or a relay identity, are the owner's at their own terminal: the Windows
  // installer runs `enroll` as the person, and nothing of the fleet's runs any of them for itself.
  // A ghost that uses this computer runs commands as the owner's account, so it could otherwise
  // make a passkey of its own here and then touch it for every switch (lib/ghosts.mjs PASSKEY_ON).
  // The guard refuses them by name (lib/ghost-guard.mjs, case 'fleet-serve'); this is the second
  // lock, for a call the guard cannot read (the runtime's file run by node, a variable naming the
  // command), as far as a command can tell it is a ghost's (ghostSession), and only for these verbs:
  // a session that is not a ghost's runs them as before.
  if ((cmd === 'enroll' || cmd === 'pair' || (cmd === 'relay' && ['join', 'pair'].includes(argv[1]))) && ghostSession()) {
    console.error(`fleet-serve: a ghost does not ${cmd === 'enroll' ? 'open an enrolment' : cmd === 'pair' ? 'pair machines' : `${argv[1] === 'join' ? 'join' : 'pair a phone to'} a relay`} — that is the owner's, at their own terminal`);
    process.exitCode = 1; return;
  }

  if (cmd === 'check-bind') {
    // An EMPTY address is a thing to classify, not a usage error: `"bind": ""` in the
    // config is a real state, and this is where you ask what would happen. Only a
    // MISSING argument is the usage error.
    const addr = argv[1];
    if (addr === undefined) { console.error('fleet-serve: check-bind needs an address (use "" to ask about an unset one)'); process.exitCode = 2; return; }
    const r = await assertBindable(addr, { requireLocal: !argv.includes('--any') });
    const c0 = classifyAddr(addr);
    console.log(`${addr}  ->  ${(r.addrs || [{ kind: c0.kind }]).map(a => `${a.address || addr} (${a.kind})`).join(', ')}`);
    if (r.ok) { console.log('bindable: yes'); return; }
    console.log('bindable: no');
    for (const w of r.why) console.log(`  - ${w}`);
    process.exitCode = 1; return;
  }

  // process.exit() DISCARDS a pending stdout write: a pipe is asynchronous on macOS, so
  // a `console.log` big enough to fill the 64KB buffer is truncated mid-write with no
  // error on either side (measured next door: 200,000 bytes written, 65,536 arriving,
  // JSON stopping mid-string). Set the code and RETURN — node exits when the writes have
  // drained. Used by every path below that prints before it fails.
  if (cmd === 'check') {
    const c = loadConfig();
    const b = c.bind ? await assertBindable(c.bind) : { ok: false, why: ['no bind address configured'] };
    const f = funnelState();
    const chain = auditVerify();
    const pm = pmsetWarning();
    console.log(`config     ${CONFIG}${stampOf(CONFIG) ? '' : '  (missing)'}`);
    console.log(`bind       ${c.bind || '(unset)'}:${c.port}  ->  ${b.ok ? 'ok' : 'REFUSED'}`);
    if (!b.ok) for (const w of b.why) console.log(`             - ${w}`);
    console.log(`rp_id      ${c.rp_id || '(unset)'}`);
    console.log(`origins    ${(c.origins || []).join(' ') || '(unset)'}`);
    console.log(`tls        ${c.tls ? `${c.tls.cert}` : 'none'}`);
    { const lp = localPlan(b.addrs, c.rp_id);
      console.log(`localhost  ${lp.on ? `${LOCAL_BIND}:${c.port} also, rp_id ${LOCAL_RP} · origin http://${LOCAL_RP}:${c.port}` : `no second listener — ${lp.why}`}`); }
    console.log(`clients    ${c.clients.length ? c.clients.map(x => `${x.id}${x.revoked ? ' (revoked)' : ''}/${(x.creds || []).length} passkeys${(x.creds || []).some(y => y.rp_id === LOCAL_RP && c.rp_id !== LOCAL_RP) ? ` (${(x.creds || []).filter(y => y.rp_id === LOCAL_RP).length} localhost)` : ''}`).join(', ') : '(none enrolled)'}`);
    console.log(`grid --json ${gridSupportsJson() ? 'present' : 'MISSING — /api/grid will 503'}`);
    console.log(`client     ${(() => { try { return fs.statSync(WEB).isDirectory() ? WEB : `${WEB} is not a directory`; } catch { return `NONE at ${WEB}`; } })()}`);
    console.log(`funnel     ${f.checked ? (f.on.length ? `ON for ${f.on.join(', ')} — REFUSED` : 'off (asserted)') : `unverified (${f.why})`}`);
    console.log(`audit      ${chain.ok ? `ok, ${chain.n} rows` : `BROKEN at row ${chain.at}: ${chain.why}`}`);
    console.log(`push       ${(() => { const n = allSubs().length; return `${c.push.detail}, ${n} subscription${n === 1 ? '' : 's'}${c.push.vapid ? '' : ', no VAPID key yet'}`; })()}`);
    console.log(`awake      ${awakeMode()}`);
    if (pm) console.log(`sleep      WARNING: ${pm}`);
    const bad = !b.ok || !c.rp_id || !(c.origins || []).length || (f.checked && f.on.length) || (!chain.ok && chain.n);
    process.exitCode = bad ? 1 : 0; return;
  }

  if (cmd === 'init') {
    const bind = flag('--bind');
    if (!bind) { console.error('fleet-serve: init needs --bind (there is deliberately no default)'); process.exitCode = 2; return; }
    const r = await assertBindable(bind);
    if (!r.ok) { for (const w of r.why) console.error(`fleet-serve: ${w}`); process.exitCode = 1; return; }
    const port = Number(flag('--port') || 8787);
    const kind = r.addrs[0].kind;
    const rp = flag('--rp-id') || (kind === 'loopback' ? 'localhost' : null);
    if (!rp) { console.error('fleet-serve: --rp-id is required for a non-loopback bind (the MagicDNS name the phone will open)'); process.exitCode = 2; return; }
    const scheme = kind === 'loopback' && !flag('--origin') ? 'http' : 'https';
    const origin = asOrigin(flag('--origin') || `${scheme}://${rp}${(scheme === 'https' && port === 443) || (scheme === 'http' && port === 80) ? '' : ':' + port}`);
    const c = loadConfig();
    saveConfig({ ...c, bind, port, rp_id: rp, origins: [origin] });
    console.log(`fleet-serve: wrote ${CONFIG}`);
    console.log(`  bind ${bind}:${port} (${kind}) · rp_id ${rp} · origin ${origin}`);
    console.log(`  next: fleet-serve enroll phone`);
    return;
  }

  if (cmd === 'enroll') {
    const id = argv[1];
    if (!id || !/^[A-Za-z0-9._-]{1,32}$/.test(id)) { console.error('fleet-serve: enroll needs a client id (A-Za-z0-9._-)'); process.exitCode = 2; return; }
    const c = loadConfig();
    const existing = c.clients.find(x => x.id === id);
    if (existing && !argv.includes('--add')) {
      console.error(`fleet-serve: '${id}' is already enrolled (${(existing.creds || []).length} passkeys).`);
      console.error(`  add another passkey to it:  fleet-serve enroll ${id} --add`);
      console.error(`  or revoke it and start over: fleet-serve revoke ${id}`);
      process.exitCode = 1; return;
    }
    if (!existing && argv.includes('--add')) { console.error(`fleet-serve: no client '${id}' to add a passkey to`); process.exitCode = 1; return; }
    const { code } = openEnrolment(c, id);
    console.log(`enrolment open for '${id}' — ${Math.round((c.enroll_ttl || 900) / 60)} minutes, one use.`);
    // The QR, above the code. A picture made of colour escapes is for a terminal: a pipe gets
    // the words alone unless it asks (--qr). Unlike the daemon, this process cannot know
    // whether the listener is up.
    if (process.stdout.isTTY || argv.includes('--qr')) {
      const at = phoneAt(c);
      const qr = at.address ? terminalQr(pairLink(at.address, code), { columns: process.stdout.columns, rows: process.stdout.rows, under: 12 }) : null;
      if (at.missing) console.log(`\nNo QR: ${MISSING[at.missing]}.`);
      else if (process.stdout.columns && process.stdout.columns < qr.width) console.log(`\nNo QR: this window is ${process.stdout.columns} columns wide and it needs ${qr.width}.`);
      // THE APP HAS TO SCAN IT ITSELF. The camera opens the link in the browser, and the page there
      // makes a passkey with the code at once: the one use is gone, and the app still has no key.
      else console.log(`\n${qr.text}\nScan it in the ghostfleet app if the phone has it, or else with its camera.${qr.large ? ' Or type the code.' : `\nIf it does not read, type the code. A window of ${qr.needs.columns}x${qr.needs.rows} draws a larger one.`}`);
    }
    console.log(`\n    code:  ${code}\n`);
    // A LOOPBACK SERVER IS NOT A PHONE'S. With rp_id localhost (`init --bind 127.0.0.1`, this
    // machine only) the origin is this machine's own localhost, which no phone can open, and
    // the reader was told to open it on the phone anyway. There the code is typed into a
    // browser on this machine, and the way to the phone is the tailnet (docs/mobile.md §5).
    const origin = (c.origins || ['(no origin configured)'])[0], loopback = c.rp_id === LOCAL_RP;
    if (loopback) {
      console.log(`Open ${origin} in a browser on this machine (or: ghostfleet web) and enter it.`);
      console.log("This server listens on this machine only, so a phone cannot open it: docs/mobile.md §5 sets up the tailnet a phone can reach.");
    } else {
      console.log(`Open ${origin} on the phone and enter it.`);
      // The same window serves this machine's own door; the passkey it makes is a localhost one.
      if (c.rp_id) console.log(`On this machine, open http://${LOCAL_RP}:${c.port || 8787} instead (or: ghostfleet web) — it enrols a localhost passkey.`);
    }
    console.log(existing ? 'It adds a passkey to that client.'
                         : `It enrols the passkey; from then on ${loopback ? 'that browser' : 'the phone'} signs in with it.`);
    console.log('A running daemon picks this up on its next request; no restart needed.');
    return;
  }

  if (cmd === 'clients') {
    const c = loadConfig();
    if (!c.clients.length) { console.log('(no clients enrolled)'); return; }
    console.log(`${'CLIENT'.padEnd(18)} ${'STATE'.padEnd(9)} ${'PASSKEYS'.padEnd(9)} CREATED`);
    for (const x of c.clients)
      console.log(`${x.id.padEnd(18)} ${(x.revoked ? 'revoked' : 'active').padEnd(9)} ${String((x.creds || []).length).padEnd(9)} ${new Date((x.created || 0) * 1000).toISOString().slice(0, 16).replace('T', ' ')}${x.added_by ? `  added by ${x.added_by}` : ''}`);
    if (c.enroll && c.enroll.exp > now()) console.log(`\nenrolment open for '${c.enroll.id}' (${c.enroll.exp - now()}s left)`);
    return;
  }

  // §12: "revocation has to be one action and it has to be testable." This is the one
  // action. It kills the bearer token by dropping its digest, so nothing can present it
  // again, and it leaves the row behind marked revoked rather than deleting it — the
  // record of which device this was is the thing you want afterwards. A daemon already
  // running notices on its next request (the config's mtime moved), and liveSession()
  // re-checks the client every time, so its live sessions die with it too.
  if (cmd === 'revoke') {
    const id = argv[1];
    // The one revoke (revokeClient), which a notice's "Remove it" takes too.
    const r = revokeClient(id);
    if (r.error) { console.error(`fleet-serve: ${r.error}`); process.exitCode = 1; return; }
    if (r.push) log(`fleet-serve: dropped ${r.push} push endpoint(s) with '${id}'`);
    const gone = r.sessions;
    console.log(`fleet-serve: revoked '${id}' — bearer token and passkeys dropped${gone ? `, ${gone} persisted session(s) deleted` : ''}; a running daemon refuses its tokens from the next request.`);
    return;
  }

  // §9's open question, and the only one that is not a code decision: his project names
  // ARE client names, and a lock screen is readable by anyone holding the phone. So the
  // granularity is configuration with a default, not a choice made in a source file.
  // --test is here because a push that does not arrive fails SILENTLY on every layer —
  // wrong VAPID key, wrong endpoint, a phone that revoked the subscription — and one
  // button that either buzzes or names the HTTP status is worth more than all of them.
  if (cmd === 'push') {
    const c = loadConfig();
    // A NATIVE APP'S SETTINGS (lib/apns.mjs). The PATH of the key is kept and the key never is: it is
    // read where it lies, each time, so taking the file away is enough to stop.
    if (argv[1] === 'apns') {
      const die = (m) => { console.error(`fleet-serve: ${m}`); process.exitCode = 2; };
      if (argv[2] === 'off') { c.push.apns = null; saveConfig(c); console.log('fleet-serve: nothing is sent to a native app now. The key file is where you put it; its settings are forgotten here'); return; }
      const NAMES = { '--key': 'key', '--key-id': 'key_id', '--team-id': 'team_id', '--bundle-id': 'bundle_id', '--env': 'environment', '--details': 'details' };
      const next = { ...(c.push.apns || {}) };
      for (let i = 2; i < argv.length; i += 2) {
        const name = NAMES[argv[i]], v = argv[i + 1];
        if (!name) return die(`push apns does not know '${argv[i]}' (it takes ${Object.keys(NAMES).join(', ')}, or off)`);
        if (v === undefined || v.startsWith('--')) return die(`${argv[i]} needs a value`);
        if (name === 'details' && v !== 'on' && v !== 'off') return die("--details takes 'on' (the alert names projects and sessions, and Apple can read them) or 'off'");
        if (name === 'environment' && !Object.hasOwn(AP.HOSTS, v)) return die("--env takes 'production' (the App Store and TestFlight) or 'sandbox' (a build run from Xcode)");
        next[name] = name === 'details' ? v === 'on' : name === 'key' ? path.resolve(v.replace(/^~(?=\/|$)/, HOME)) : v;
      }
      if (argv.length > 2) { c.push.apns = next; saveConfig(c); }
      const a = apnsNow(c);
      for (const l of apnsLines(c, a)) console.log(l);
      if (!a.ok) process.exitCode = 1;
      return;
    }
    const want = flag('--detail');
    if (want !== null) {
      if (want !== 'named' && want !== 'anonymous') {
        console.error("fleet-serve: --detail takes 'named' (project/session on the lock screen) or 'anonymous' (a count only)");
        process.exitCode = 2; return;
      }
      c.push.detail = want; saveConfig(c);
      console.log(`fleet-serve: push detail is now '${want}'`);
    }
    const subs = allSubs();
    const v = c.push.vapid;
    console.log(`detail     ${c.push.detail}${c.push.detail === 'anonymous' ? '  (a count only — no project or session names leave this machine)' : '  (project/session travel to the lock screen)'}`);
    console.log(`vapid      ${v && v.public ? v.public.slice(0, 24) + '…  (private key in ' + CONFIG + ', 0600)' : 'not generated yet — the first subscription makes one'}`);
    console.log(`subject    ${vapidSubject(c)}${c.push.subject ? '' : '  (default — push.subject in the config overrides it)'}`);
    console.log(`debounce   one push per ${c.push.debounce}s, leading edge`);
    console.log(`quiet      nothing sent while a client has polled within ${c.push.quiet_after_poll}s`);
    // WHICH KEYBOARD, AND WHAT IT SAYS NOW: "why did that push wait" has an answer here, read
    // the same way the watcher reads it — including a paired host's, over the pairing.
    const limit = Number(c.push.at_mac_idle) || 0;
    const srcs = [process.platform === 'darwin' || process.env.GHOSTFLEET_AT_MAC_FILE ? 'input on the Mac (screen unlocked)' : '',
                  "a keystroke in a fleet's tmux", peers().peers.length ? 'a paired host saying either' : ''].filter(Boolean);
    console.log(`keyboard   ${!(limit > 0) ? 'off (push.at_mac_idle is 0)' : `held while there was ${srcs.join(', or ')} within ${limit}s; sent when he leaves, dropped after ${c.push.at_mac_hold}s`}`);
    if (limit > 0) {
      const kb = keyboardStep(await presenceReadings(), limit);
      console.log(`now        ${kb.why ? (kb.here ? `at ${kb.place}` : 'away') + kb.why : 'no reading — nothing would be held'}`);
    }
    console.log(`scan       every ${c.push.scan}s, over ${fleetDirs().length} fleet dir(s): ${fleetDirs().join(' ') || '(none — no projects registered)'}`);
    console.log(`subscribed ${subs.length ? subs.map(x => `${x.client} ${isApns(x) ? 'native app' : new URL(x.endpoint).host} (workers ${workersOn(x) ? 'on' : 'off'})`).join(', ') : '(nobody — a home-screen PWA subscribes from its settings sheet)'}`);
    for (const l of apnsLines(c)) console.log(l);
    if (!argv.includes('--test')) return;
    if (!subs.length) { console.error('fleet-serve: nothing to test — no subscriptions'); process.exitCode = 1; return; }
    // The same payload builder and the same encryption the watcher uses, so a test that
    // arrives proves the real path rather than a simpler one beside it.
    const payload = pushPayload([{ kind: 'answer', project: 'ghostfleet', session: 'push-test' }], c.push.detail);
    // EVERY SUBSCRIPTION, so a phone with both kinds gets two here: the question is whether each path works.
    for (const sb of subs) {
      if (isApns(sb)) {
        const r = await apnsPost(sb, payload, [], { force: true });
        console.log(`${sb.client}  native app: ${apnsSays(r)}${r.outcome === 'sent' ? ' — accepted; the phone should buzz' : r.outcome === 'maybe' ? ' — it may have arrived' : r.dead ? ' — that device is gone, dropped it' : r.refused ? ` — ${r.refused}` : ''}`);
        continue;
      }
      let st;
      try { st = await pushPost(sb, encryptPush(sb, Buffer.from(JSON.stringify(payload)))); }
      catch (e) { console.log(`${sb.client}  FAILED to encrypt/post: ${e.message}`); continue; }
      if (st && st.err) { console.log(`${sb.client}  unreachable: ${st.err}`); continue; }
      if (st === 404 || st === 410) { dropSub(sb.endpoint, `HTTP ${st}`); console.log(`${sb.client}  HTTP ${st} — endpoint is dead, dropped it`); continue; }
      console.log(`${sb.client}  HTTP ${st}${st >= 200 && st < 300 ? ' — accepted; the phone should buzz' : ''}`);
    }
    apns.close();
    return;
  }

  if (cmd === 'audit') {
    if (argv.includes('--verify')) {
      const r = auditVerify();
      console.log(r.ok ? `audit: chain intact, ${r.n} rows` : `audit: BROKEN at row ${r.at}${r.n ? `/${r.n}` : ''} — ${r.why}`);
      process.exitCode = r.ok ? 0 : 1; return;
    }
    let lines = [];
    try { lines = fs.readFileSync(AUDIT, 'utf8').split('\n').filter(Boolean); } catch { console.log('(no audit log yet)'); return; }
    const n = Number(flag('-n') || 20);
    for (const l of lines.slice(-Math.max(1, n))) {
      let o; try { o = JSON.parse(l); } catch { console.log(`?? ${l}`); continue; }
      console.log(`${new Date((o.ts || 0) * 1000).toISOString().slice(0, 19).replace('T', ' ')}  ${String(o.client || '-').padEnd(12)} ${String(o.verb || '-').padEnd(12)} ${String(o.subject || '-').padEnd(16)} ${o.result || '-'}${o.confirmed ? ' ' + o.confirmed : ''}`);
    }
    return;
  }

  // ── pairing: one web client for several machines (PAIRED HOSTS, above) ──────
  // `pair` with nothing after it OPENS a window here and prints a code; `pair <url> <code>`
  // on the other machine JOINS it. One explicit act on each machine, and nothing ever pairs
  // by being reachable.
  // THE AGENTS SWITCH (AGENT_ACTS): one per pairing, run on the machine being ACTED ON, because
  // that is the machine whose fleet would be worked. Off is the absence of the field, so every
  // pairing made before the switch existed is off, and a file edited by hand back to no field is
  // off too. Branched before the open/join below, which would read `--agents` as "no target" and
  // open a pairing window instead.
  if (cmd === 'pair' && argv.includes('--agents')) {
    const val = flag('--agents');
    if (val !== 'on' && val !== 'off') { console.error('fleet-serve: pair --agents on|off [<host>] — on lets that machine\'s sessions send, interrupt and spawn here; off leaves them reading'); process.exitCode = 2; return; }
    const rest = argv.slice(1).filter((x, i, all) => x !== '--agents' && all[i - 1] !== '--agents');
    const v = P.loadPeers(PEERS, { force: true });
    const peer = rest[0] ? P.findPeer(v, rest[0]) : v.peers.length === 1 ? v.peers[0] : null;
    if (!peer) {
      console.error(rest[0] ? `fleet-serve: no paired host '${rest[0]}' (see: fleet-serve pairs)`
        : v.peers.length ? `fleet-serve: this machine has ${v.peers.length} pairings — name one: ${v.peers.map(x => x.key).join(', ')}` : 'fleet-serve: this machine is not paired with anything (fleet-serve pair)');
      process.exitCode = 1; return;
    }
    const was = peer.agents === true;
    if (val === 'on') peer.agents = true; else delete peer.agents;
    P.savePeers(PEERS, v);
    const said = val === 'on'
      ? `sessions on '${peer.label}' may now send, interrupt and spawn on '${P.selfLabel(v)}' through their fleet tools`
      : `sessions on '${peer.label}' may read '${P.selfLabel(v)}' but not act on it`;
    auditAppend({ ts: now(), client: 'cli', ip: 'cli', verb: 'pair_agents', subject: peer.key, args: { agents: val }, result: 'ran',
                  output: `${said}${was === (val === 'on') ? ' (it already was)' : ''}` });
    console.log(`fleet-serve: ${said}${was === (val === 'on') ? ' (it already was)' : ''}.`);
    if (val === 'on') console.log(`  They may also ask for a file here by its path, up to 6 MB, when the person there names one. Never a hidden file, a key, a browser profile or an app's own folder (docs/ORCHESTRATION.md, "A file you name").\n  Its Settings may also turn on a connected app's sign-in switch here, with a passkey touched for it there (docs/CONNECT.md §11).\n  Every such call is in this machine's audit log (fleet-serve audit) with the session or client that made it. Turn it off: fleet-serve pair --agents off ${peer.key}`);
    return;
  }

  if (cmd === 'pair') {
    const c = loadConfig();
    const v = P.loadPeers(PEERS, { force: true });
    const as = flag('--as');
    if (as !== null) {
      if (!P.LABEL_OK.test(as)) { console.error('fleet-serve: --as takes 1-24 letters, digits, space, dot, dash or underscore'); process.exitCode = 2; return; }
      v.self = as;
    }
    const target = argv[1] && !argv[1].startsWith('-') ? argv[1] : null;
    if (!target) {
      const code = enrolCode();
      v.open = { code_sha256: sha256(normCode(code)), exp: now() + P.PAIR_TTL };
      P.savePeers(PEERS, v);
      console.log(`pairing open on '${P.selfLabel(v)}' — ${Math.round(P.PAIR_TTL / 60)} minutes, one use.`);
      console.log(`\n    code:  ${code}\n`);
      console.log('On the other machine:');
      console.log(`    fleet-serve pair ${(c.origins || ['<this host\'s https origin>'])[0]} ${code}`);
      console.log(`The other machine will show this one as '${P.selfLabel(v)}' (rename it here with --as, or there with relabel).`);
      return;
    }
    const code = argv[2];
    if (!code || code.startsWith('-')) { console.error('fleet-serve: pair <url> <code> — the code `fleet-serve pair` printed on the other machine'); process.exitCode = 2; return; }
    const bad = P.urlProblem(target);
    if (bad) { console.error(`fleet-serve: ${bad}`); process.exitCode = 1; return; }
    const mine = flag('--url') || (c.origins || [])[0];
    const badMine = mine ? P.urlProblem(mine) : 'this host has no origin configured (fleet-serve init), so the other machine could not call it back';
    if (badMine) { console.error(`fleet-serve: this host's own URL — ${badMine}. Pass --url <this host's https origin>`); process.exitCode = 1; return; }
    const label = flag('--label');
    if (label !== null && !P.LABEL_OK.test(label)) { console.error('fleet-serve: --label takes 1-24 letters, digits, space, dot, dash or underscore'); process.exitCode = 2; return; }
    const id = P.rand(18), secret = P.rand(32);
    const r = await P.request(P.originOf(target), { method: 'POST', pathq: '/api/pair/accept', timeout: 15000,
      body: { code, id, label: P.selfLabel(v), url: P.originOf(mine), secret } });
    if (r.status !== 200 || !r.json || typeof r.json.secret !== 'string' || !P.LABEL_OK.test(String(r.json.label || ''))) {
      console.error(`fleet-serve: ${P.originOf(target)} did not pair: ${(r.json && r.json.text) || r.error || `HTTP ${r.status}`}`);
      process.exitCode = 1; return;
    }
    const name = label || r.json.label;
    const key = P.keyFor(name, new Set(v.peers.map(x => x.key)));
    v.peers.push({ id, key, label: name, url: P.originOf(target), out: r.json.secret, in: secret, created: now() });
    P.savePeers(PEERS, v);
    auditAppend({ ts: now(), client: 'cli', ip: 'cli', verb: 'pair', subject: key, result: 'ran',
                  output: `paired with '${name}' at ${P.originOf(target)}; its projects appear here as <name>@${key}` });
    console.log(`fleet-serve: paired with '${name}' (${P.originOf(target)}).`);
    console.log(`  its projects appear in this web client as <name>@${key}, under tabs '${name} · <profile>';`);
    console.log(`  it shows this machine as '${P.selfLabel(v)}'. A running daemon picks this up on its next request.`);
    return;
  }

  if (cmd === 'pairs') {
    const v = P.loadPeers(PEERS, { force: true });
    const seen = P.loadSeen(PEERS_SEEN);
    console.log(`this machine: '${P.selfLabel(v)}'`);
    if (v.open && v.open.exp > now()) console.log(`pairing open (${v.open.exp - now()}s left)`);
    if (!v.peers.length) { console.log('(no paired machines — fleet-serve pair)'); return; }
    // AGENTS: whether that machine's sessions may act HERE (pair --agents). `read` when off,
    // because reading is what they can still do, and a bare `off` read as "cut off".
    console.log(`${'HOST'.padEnd(12)} ${'LABEL'.padEnd(18)} ${'URL'.padEnd(36)} ${'AGENTS'.padEnd(7)} LAST SEEN`);
    for (const x of v.peers) console.log(`${x.key.padEnd(12)} ${x.label.padEnd(18)} ${x.url.padEnd(36)} ${(x.agents === true ? 'act' : 'read').padEnd(7)} ${A.ago(Number(seen[x.key]) || x.created)}`);
    return;
  }

  if (cmd === 'unpair') {
    const v = P.loadPeers(PEERS, { force: true });
    const peer = P.findPeer(v, argv[1]);
    if (!peer) { console.error(`fleet-serve: no paired host '${argv[1] || ''}' (see: fleet-serve pairs)`); process.exitCode = 1; return; }
    const r = await unpairPeer(peer, 'cli', 'cli');
    console.log(r.told ? `fleet-serve: unpaired '${peer.label}' — here and there${r.why ? ` (${r.why})` : ''}.`
      : `fleet-serve: unpaired '${peer.label}' here. It did not answer (${r.why}); its signature no longer works on this machine, and it will see the pairing refused the next time it calls.`);
    return;
  }

  if (cmd === 'relabel') {
    const v = P.loadPeers(PEERS, { force: true });
    const label = argv[2];
    if (!label || !P.LABEL_OK.test(label)) { console.error('fleet-serve: relabel <host|self> <label> — 1-24 letters, digits, space, dot, dash or underscore'); process.exitCode = 2; return; }
    if (argv[1] === 'self') v.self = label;
    else {
      const peer = P.findPeer(v, argv[1]);
      if (!peer) { console.error(`fleet-serve: no paired host '${argv[1] || ''}' (see: fleet-serve pairs)`); process.exitCode = 1; return; }
      peer.label = label;
    }
    P.savePeers(PEERS, v);
    console.log(`fleet-serve: ${argv[1] === 'self' ? 'this machine' : `'${argv[1]}'`} is now shown as '${label}' here (its address does not change).`);
    return;
  }

  if (cmd === 'relay') return relayCli(argv);
  if (cmd === 'serve') return serve(argv);
  console.error(`fleet-serve: unknown command '${cmd}'\n`);
  console.error(USAGE);
  process.exitCode = 2;
}

// Importable for the test suite (classifyAddr / assertBindable / cborDecode) without
// starting a server: only a direct run gets a main().
if (isMain(import.meta.url)) main().catch((e) => { console.error(`fleet-serve: ${e.stack || e.message}`); process.exitCode = 1; });
