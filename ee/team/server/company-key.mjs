// server/company-key.mjs — the company's Anthropic API key in spaces mode (docs/ghosts-team.md
// §6): set by the admin in Administration → AI account, read by the key gateway, and by nothing
// else. It never enters a container and never goes back to a browser: the admin sees `sk-…last4`.
//
// AT REST it is AES-256-GCM under a key that is NOT beside it. The key file (GFW_SECRET_KEY_FILE,
// 32 bytes as hex, /etc/ghostfleet/team.key on a real install) is outside GFW_DATA, so a copy of
// the data directory, a backup of it or a stray `tar` of it, holds ciphertext and nothing that
// opens it. Each write takes a fresh random 12-byte IV, so the same key stored twice is two
// different files, and GCM's tag means a changed byte is refused rather than decrypted into
// something else.
//
// IT FAILS CLOSED. A key file that is missing, unreadable, or not 32 bytes of hex is an error
// that says which; a key file that IS 32 bytes but not the one the stored key was written with
// fails the tag, and that is an error too. Nothing here ever returns bytes it could not
// authenticate, so a replaced key file cannot hand the gateway a garbage key to send upstream.
//
// Nothing here logs, audits or puts the key in an error. Callers audit "set" and "cleared".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const FILE = 'company-key.json';
const AAD = Buffer.from('ghostfleet-team company-key v1');
export const KEY_OK = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
export const hintOf = (plain) => `sk-…${String(plain).slice(-4)}`;
const fail = (status, text) => Object.assign(new Error(text), { status });

export function createCompanyKey({ dir, keyFile }) {
  const file = path.join(dir, FILE);

  function secret() {
    if (!keyFile) throw fail(500, 'company key: GFW_SECRET_KEY_FILE is not set, so the key cannot be stored or read');
    let raw;
    try { raw = fs.readFileSync(keyFile, 'utf8'); }
    catch (e) { throw fail(500, `company key: cannot read GFW_SECRET_KEY_FILE (${e.code || 'error'})`); }
    const hex = raw.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw fail(500, 'company key: GFW_SECRET_KEY_FILE does not hold 32 bytes as hex (64 characters)');
    return Buffer.from(hex, 'hex');
  }
  function read() {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw fail(500, 'company key: the stored key is unreadable'); }
    return rec && typeof rec === 'object' ? rec : null;
  }
  function decrypt(rec) {
    const key = secret();
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'base64'));
      d.setAAD(AAD);
      d.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const plain = Buffer.concat([d.update(Buffer.from(rec.data, 'base64')), d.final()]).toString('utf8');
      if (!KEY_OK.test(plain)) throw new Error('shape');
      return plain;
    } catch {
      throw fail(500, 'company key: the stored key does not open with GFW_SECRET_KEY_FILE (was the key file replaced?). Remove it and set it again.');
    }
  }

  return {
    // Stores `plain`, replacing any key before it. Refuses a value that is not an Anthropic key,
    // without repeating any of it.
    set(plain) {
      const k = String(plain || '').trim();
      if (!KEY_OK.test(k)) throw fail(400, 'That is not an Anthropic API key (sk-ant-…).');
      const key = secret();
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(AAD);
      const data = Buffer.concat([c.update(k, 'utf8'), c.final()]);
      const rec = { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
    },
    clear() { try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; } },
    has: () => !!read(),
    // `sk-…abcd`, or null when no key is stored. Decrypts to say it, so a key file that no longer
    // opens the stored key is reported here, where the admin sees it, not first at the gateway.
    last4() { const rec = read(); return rec ? hintOf(decrypt(rec)) : null; },
    // THE KEY GATEWAY ONLY. The Team server's routes never call this.
    reveal() { const rec = read(); return rec ? decrypt(rec) : null; },
  };
}
