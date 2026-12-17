// Profile-local secrets. Values have one browser write path and no read API.
// This prevents accidental disclosure, not deliberate exfiltration by a same-user process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
export function validName(name) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('name must match [A-Z][A-Z0-9_]{1,63}');
  return name;
}
// NAMES THE SERVER MAKES for a ghost's sign-ins and their sources (lib/ghost-signins.mjs): a
// sign-in's password and seed, and a password manager's own token. They are filled into a page by
// the browser tool and read by the source's command, and nothing else: `fleet-secret run` refuses
// them, since a value in a command's environment is one `| base64` from the conversation, and a
// 1Password token there is every item its account can read. No one asks for them either: only the
// owner's sign-in and source sheets write them.
export const RESERVED = /^(SIGNIN|SOURCE)_/;
const notReserved = (name) => { if (RESERVED.test(name)) throw new Error(`secret ${name} is kept for a sign-in, and is only filled by the browser`); return name; };
function canonical(dir) {
  // Resolve existing ancestors too: a symlink must not move a path out of a profile whose keys are off.
  let ancestor = dir;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  return path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, dir));
}
export function secretDir() {
  return usableDir(process.env.CLAUDE_FLEET_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude-personal'), 'fleet'));
}
// A profile's fleet dir as the store, refused under a profile whose keys the owner turned off
// (KEYS, PER PROFILE, below): secretDir() for the process's own, and a named one for a caller that
// keeps a key for a session of another profile (a ghost).
export function usableDir(where) {
  const physical = canonical(path.resolve(where));
  if (offProfiles().some(p => physical === p || physical.startsWith(p + path.sep))) throw keysOffError();
  return physical;
}

// ── KEYS, PER PROFILE ────────────────────────────────────────────────────────────────────────
// Every profile keeps keys, ~/.claude included, unless its owner turned them off. A new install
// has only ~/.claude, and when that one kept none by default a ghost there could not ask for a key
// at all, with no way in the app to change it. So the default is on: a ghost asks once, in its
// private box, and the key is saved for its next need.
//   An off is one entry in PROFILES_FILE, { on: false, at, by }, keyed by the profile's canonical
// path, so a symlink or a second spelling is the same profile and a different HOME is a different
// one. An entry with on: true (an older install's opt-in, or an `on` written here) reads as on, and
// a version that kept ~/.claude off by default reads on: false as off too, so a rollback keeps an
// owner's off. The file is under ~/.config/ghostfleet, which the ghost guard refuses any ghost's
// write to (lib/ghost-guard.mjs protectedRoots), and its only writer is `fleet-secret keys`, which
// refuses a ghost's session; the guard refuses the verb itself too, however it is spelled.
//   THE THREAT MODEL, the same for every profile: a store keeps a value out of conversations,
// transcripts, logs and command output by accident. It does not stop a program run as this user
// from reading it: on Linux (and wherever GHOSTFLEET_SECRET_FILE_KEY=1) its key is a 0600 file
// beside the store, and on a Mac the key is a login Keychain item that any program this user runs
// can read through the security command. A machine a company runs, which wants no store, turns
// keys off for that profile with `fleet-secret keys off`. Said once more when keys are turned on.
export const PROFILES_FILE = 'secret-profiles.json';
const profilesFile = () => path.join(os.homedir(), '.config', 'ghostfleet', PROFILES_FILE);
// A profile as its entry is keyed: the canonical path of its folder, which need not exist yet.
export const profileKey = (profile) => canonical(path.resolve(String(profile)));
function readProfiles() {
  try {
    const j = JSON.parse(fs.readFileSync(profilesFile(), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
const entries = () => Object.entries(readProfiles()).filter(([k, e]) => path.isAbsolute(k) && e && typeof e === 'object');
// Each off profile, as it was keyed and as it resolves now: a folder made after its off was
// written, as a link to somewhere else, is still the profile the owner turned off.
const offProfiles = () => [...new Set(entries().filter(([, e]) => e.on === false).flatMap(([k]) => [k, canonical(k)]))];
// THE REFUSAL, in both languages the screens speak: what a ghost, the owner's sheets and the CLI
// all say when a profile's keys are off.
export const KEYS_OFF = 'keys are turned off for this profile on this computer; the owner can turn them on from their own terminal: fleet-secret keys on';
export const KEYS_OFF_ES = 'las claves están desactivadas para este perfil en esta computadora; el dueño de esta computadora puede activarlas desde su propia terminal: fleet-secret keys on';
export const keysOffError = () => Object.assign(new Error(KEYS_OFF), { keysOff: true, json: { text_es: KEYS_OFF_ES } });
export function keysOn(profile) {
  try { usableDir(profile); return true; } catch (e) { if (e.keysOff) return false; throw e; }
}
// The profile asked about first, then every other profile with an entry: each on or off, and
// since when where an entry says.
export function keysStatus(profile) {
  const target = profileKey(profile);
  const rows = entries().map(([k, e]) => ({ profile: k, on: keysOn(k), at: Number(e.at) || 0 }));
  const own = rows.find(r => r.profile === target) || { profile: target, on: keysOn(target), at: 0 };
  return { profile: target, on: own.on, at: own.at, profiles: [own, ...rows.filter(r => r !== own)] };
}
export function setKeys(on, { profile, by = 'local' } = {}) {
  if (typeof on !== 'boolean') throw new Error('say on or off');
  if (typeof profile !== 'string' || !profile) throw new Error('name the profile');
  const key = profileKey(profile), all = readProfiles();
  all[key] = { on, at: Date.now(), by: String(by).slice(0, 64) };
  fs.mkdirSync(path.dirname(profilesFile()), { recursive: true, mode: 0o700 });
  write(profilesFile(), `${JSON.stringify(all, null, 2)}\n`);
  return keysStatus(key);
}
// What turning keys on means, said each time they are turned on (THE THREAT MODEL above).
export const KEYS_THREAT = 'Every profile keeps keys by default, ~/.claude included. A profile\'s store keeps a value out of conversations, transcripts, logs and command output by accident; it does not stop a program run as this user from reading it. Like every profile\'s, this store is readable by any process running as this user: on Linux (and wherever GHOSTFLEET_SECRET_FILE_KEY=1) its key is a 0600 file beside the store, and on a Mac its key is a login Keychain item that any program this user runs can read through the security command. On a machine a company runs, which wants no store, turn keys off for that profile with: fleet-secret keys off';
function prepare(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
function write(file, data) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}
function locked(dir, fn) {
  prepare(dir);
  const lock = path.join(dir, 'secrets.lock');
  try { fs.mkdirSync(lock, { mode: 0o700 }); } catch { throw new Error('secret store is busy; retry (remove secrets.lock only after its writer has stopped)'); }
  try { return fn(); } finally { fs.rmdirSync(lock); }
}
function key(dir, create = false) {
  if (process.platform === 'linux' || process.env.GHOSTFLEET_SECRET_FILE_KEY === '1') {
    const file = path.join(dir, 'secrets.key');
    if (create) try { fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if ((fs.lstatSync(file).mode & 0o777) !== 0o600 || fs.lstatSync(file).isSymbolicLink()) throw new Error('secret key must be a regular 0600 file');
    const k = fs.readFileSync(file); if (k.length !== 32) throw new Error('invalid secret key'); return k;
  }
  if (process.platform !== 'darwin') throw new Error('secret storage requires macOS or Linux');
  const account = crypto.createHash('sha256').update(dir).digest('hex');
  const service = 'ghostfleet.secrets.v1';
  const override = process.env.GHOSTFLEET_SECRET_KEYCHAIN;
  if (override && /[\r\n\0]/.test(override)) throw new Error('invalid Keychain path');
  const keychain = override ? path.resolve(override) : '';
  const keychainArgs = keychain ? [keychain] : [];
  // Only our own generic item is queried. security errors are never propagated: they can
  // contain command arguments. Interactive stdin keeps a new key out of process arguments.
  const read = () => execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w', ...keychainArgs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let hex;
  try { hex = read(); } catch {
    if (!create) throw new Error('could not open the fleet secret Keychain item');
    const made = crypto.randomBytes(32).toString('hex');
    const quoted = keychain ? ` "${keychain.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : '';
    try { execFileSync('/usr/bin/security', ['-i'], { input: `add-generic-password -s ${service} -a ${account} -w ${made}${quoted}\n`, stdio: ['pipe', 'ignore', 'ignore'] }); hex = read(); }
    catch { throw new Error('could not open the fleet secret Keychain item'); }
  }
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('invalid fleet secret Keychain item');
  return Buffer.from(hex, 'hex');
}
function load(dir) {
  const file = path.join(dir, 'secrets.enc');
  if (!fs.existsSync(file)) return {};
  try {
    const b = fs.readFileSync(file);
    if (b.subarray(0, 4).toString() !== 'GFS1') throw new Error();
    const d = crypto.createDecipheriv('aes-256-gcm', key(dir), b.subarray(4, 16));
    d.setAAD(Buffer.from('ghostfleet.secrets.v1'));
    d.setAuthTag(b.subarray(16, 32));
    return JSON.parse(Buffer.concat([d.update(b.subarray(32)), d.final()]).toString());
  } catch { throw new Error('could not decrypt the fleet secret store'); }
}
function save(dir, values) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(dir, true), iv);
  c.setAAD(Buffer.from('ghostfleet.secrets.v1'));
  const encrypted = Buffer.concat([c.update(JSON.stringify(values)), c.final()]);
  write(path.join(dir, 'secrets.enc'), Buffer.concat([Buffer.from('GFS1'), iv, c.getAuthTag(), encrypted]));
}
function requestsDir(dir) { return path.join(dir, 'secret-requests'); }
function requestFile(dir, id) {
  if (!/^[a-f0-9-]{36}$/.test(id || '')) throw new Error('invalid request id');
  return path.join(requestsDir(dir), `${id}.json`);
}
export function requestStatus(dir, id) {
  const row = JSON.parse(fs.readFileSync(requestFile(dir, id), 'utf8'));
  return { ...row, status: row.status === 'pending' && row.expires <= Date.now() ? 'timeout' : row.status };
}
export function createRequest(dir, { name, why, session, sock = '', timeout = 3600 }) {
  notReserved(validName(name));
  if (typeof why !== 'string' || !why.trim() || why.length > 1000) throw new Error('why must be 1–1000 characters');
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 3600) throw new Error('timeout must be >0 and <=3600 seconds');
  return locked(dir, () => {
    const existing = pendingRequests(dir).find(r => r.name === name);
    if (existing) return existing;
    fs.mkdirSync(requestsDir(dir), { recursive: true, mode: 0o700 });
    // Bound stale metadata, without ever persisting the owner's answer here.
    for (const f of fs.readdirSync(requestsDir(dir))) {
      if (!/^[a-f0-9-]{36}\.json$/.test(f)) continue;
      const file = path.join(requestsDir(dir), f);
      try { if (fs.statSync(file).mtimeMs < Date.now() - 86400000) fs.unlinkSync(file); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    const row = { id: crypto.randomUUID(), name, why, session: String(session).slice(0, 200), sock: String(sock).slice(0, 200), at: Date.now(), expires: Date.now() + timeout * 1000, status: 'pending' };
    write(requestFile(dir, row.id), JSON.stringify(row)); return row;
  });
}
export function namedRequest(dir, name) {
  validName(name);
  if (!fs.existsSync(requestsDir(dir))) throw new Error('no request for that name');
  const rows = fs.readdirSync(requestsDir(dir)).filter(f => /^[a-f0-9-]{36}\.json$/.test(f)).flatMap(f => {
    try { const row = requestStatus(dir, f.slice(0, -5)); return row.name === name ? [row] : []; } catch { return []; }
  }).sort((a, b) => b.at - a.at);
  if (!rows.length) throw new Error('no request for that name');
  return rows[0];
}
export function cancelRequest(dir, name) {
  return locked(dir, () => {
    const r = namedRequest(dir, name);
    if (r.status !== 'pending') throw new Error('request is no longer pending');
    write(requestFile(dir, r.id), JSON.stringify({ ...r, status: 'cancelled' }));
  });
}
export function pendingRequests(dir) {
  if (!fs.existsSync(requestsDir(dir))) return [];
  return fs.readdirSync(requestsDir(dir)).filter(f => /^[a-f0-9-]{36}\.json$/.test(f)).flatMap(f => {
    try { const r = requestStatus(dir, f.slice(0, -5)); return r.status === 'pending' ? [r] : []; } catch { return []; }
  }).sort((a, b) => a.at - b.at);
}
export function listSecrets(dir) { return Object.entries(load(dir)).map(([name, { session, sock, at }]) => ({ name, session, sock, at })); }
export function answerRequest(dir, { id, decline, value }) {
  return locked(dir, () => {
    const r = requestStatus(dir, id);
    if (r.status !== 'pending') throw new Error('request is no longer pending');
    if (decline !== true) {
      if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > 16384 || value.includes('\0')) throw new Error('value must be 1–16384 bytes without NUL');
      const values = load(dir);
      values[validName(r.name)] = { value, session: r.session, sock: r.sock, at: Date.now() };
      save(dir, values);
    }
    const status = decline === true ? 'declined' : 'saved';
    write(requestFile(dir, id), JSON.stringify({ ...r, status }));
    return { status, name: r.name };
  });
}
export function forgetSecret(dir, name) {
  validName(name);
  return locked(dir, () => { const values = load(dir); if (values[name]) { delete values[name]; save(dir, values); } });
}
// Internal command execution only; never exported by a CLI verb or an HTTP handler.
export function commandSecrets(dir, names) {
  names.forEach(n => notReserved(validName(n))); const values = load(dir);
  return names.map(name => { if (!values[name]) throw new Error(`secret ${name} is not saved`); return { name, value: values[name].value }; });
}
// ── THE OWNER'S OWN WAY IN, AND THE FILL'S WAY OUT (lib/ghost-signins.mjs) ─────────────────────
// ownerSave: a value the owner typed in a sign-in or source sheet, saved under a name the server
// made, with no request in between (the sheet is the owner, on the owner's route). Never reached
// from a ghost's route or a CLI verb. The value is never echoed: an error names the name only.
export function ownerSave(dir, name, value, { session = 'owner', sock = '' } = {}) {
  validName(name);
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > 16384 || value.includes('\0')) throw new Error(`the value for ${name} must be 1–16384 bytes without NUL`);
  return locked(dir, () => {
    const values = load(dir);
    values[name] = { value, session: String(session).slice(0, 200), sock: String(sock).slice(0, 200), at: Date.now() };
    save(dir, values);
    return { name };
  });
}
export function hasSecret(dir, name) { try { validName(name); return !!load(dir)[name]; } catch { return false; } }
// fillSecret: one value, for the server's own fill (a sign-in's password or seed, a source's
// token), reserved names included. Like commandSecrets, never a CLI verb or a route's answer.
export function fillSecret(dir, name) {
  validName(name);
  const v = load(dir)[name];
  if (!v) throw new Error(`secret ${name} is not saved`);
  return v.value;
}
