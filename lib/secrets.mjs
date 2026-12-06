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
function canonical(dir) {
  // Resolve existing ancestors too: a symlink must not turn a personal path into work state.
  let ancestor = dir;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  return path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, dir));
}
export function secretDir() {
  return usableDir(process.env.CLAUDE_FLEET_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude-personal'), 'fleet'));
}
// A profile's fleet dir as the store, refused for the work profile: secretDir() for the process's
// own, and a named one for a caller that keeps a key for a session of another profile (a ghost).
export function usableDir(where) {
  const dir = path.resolve(where);
  const physical = canonical(dir), work = canonical(path.join(os.homedir(), '.claude'));
  if (physical === work || physical.startsWith(work + path.sep)) throw new Error('secrets are disabled for the work profile');
  return physical;
}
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
  validName(name);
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
  names.forEach(validName); const values = load(dir);
  return names.map(name => { if (!values[name]) throw new Error(`secret ${name} is not saved`); return { name, value: values[name].value }; });
}
