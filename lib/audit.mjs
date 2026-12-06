// lib/audit.mjs — fleet-serve's audit log: append-only, hash-chained, one file per machine.
//
// THE FILE HAS MORE THAN ONE WRITER, and that is why this is a module and not a function inside
// bin/fleet-serve.mjs. The daemon appends on every mutating request; `fleet-serve enroll`, `revoke`
// and `pair` append from a terminal; and a session's fleet tools append when they act on a paired
// machine (mcp/fleet-remote.mjs), because both machines audit a call that crosses and the calling
// side of a tool call is not the daemon at all. Three writers of one chain have to compute `prev`
// the same way under the same lock, or an ordinary call breaks the chain and the log starts
// accusing the owner of tampering — which is what the first cut did with two writers (15 rows,
// verify red, no tampering at all). So there is one implementation, here.
//
// The chain is what makes "append-only" more than a filename: each row carries the digest of the
// line before it, so a deletion or an edit in the middle breaks the chain at that point and
// `fleet-serve audit --verify` says where. It cannot stop a root user rewriting the file, and does
// not pretend to; it makes doing so detectable.
//
// Node builtins only, like everything else in ghostfleet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactCallback } from './connect-reauth.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Where this machine's log is: the daemon's own rule, so a tool process and the daemon it sits
// beside write the SAME file (GHOSTFLEET_SERVE_AUDIT moves both, which is how the suite gives each
// of its two hosts its own).
export function auditFile(env = process.env) {
  return env.GHOSTFLEET_SERVE_AUDIT || path.join(os.homedir(), '.config', 'ghostfleet', 'serve-audit.jsonl');
}

// The tail digest is read from disk inside the lock on every append, never cached: a cached tail
// chains the next row onto the row THIS process last wrote and skips another writer's.
function tail(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return 'genesis'; }
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return 'genesis';
    const want = Math.min(size, 65536);            // the last line, not the whole log
    const buf = Buffer.alloc(want);
    fs.readSync(fd, buf, 0, want, size - want);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    // A partial first line is possible when we started mid-file; it is never the LAST one.
    return lines.length ? sha256(lines[lines.length - 1]) : 'genesis';
  } finally { try { fs.closeSync(fd); } catch {} }
}
function withLock(file, fn) {
  const lock = `${file}.lock`;
  for (let i = 0; i < 20; i++) {
    let fd;
    try { fd = fs.openSync(lock, 'wx'); }
    catch (e) {
      if (e.code !== 'EEXIST') break;
      // A lock nobody released belongs to a writer that died; five seconds is far longer than an
      // append takes and far shorter than anyone would wait for one.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock); } catch {}
      const until = Date.now() + 10; while (Date.now() < until);   // sync: so is the write
      continue;
    }
    try { return fn(); } finally { try { fs.closeSync(fd); fs.unlinkSync(lock); } catch {} }
  }
  return fn();      // never lose a row to a stuck lock: an unchained row is still evidence
}
// A SIGN-IN CALLBACK IS NOT KEPT HERE EITHER (lib/connect-reauth.mjs). Every row is scrubbed as one
// line, before its digest is taken, so the chain is the chain of what was written: the pattern
// stops at a quote and a backslash, so the JSON stays JSON.
export function appendAudit(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, () => {
    const line = redactCallback(JSON.stringify({ ...row, prev: tail(file) }));
    fs.appendFileSync(file, line + '\n', { mode: 0o600 });
    return line;
  });
}
export function verifyAudit(file) {
  let lines = [];
  // A log with no rows yet is intact, not broken: ENOENT reported as a broken chain would cry wolf
  // on every fresh install, and an alarm that is always on is an alarm nobody reads.
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); }
  catch (e) { return e.code === 'ENOENT' ? { ok: true, n: 0 } : { ok: false, at: 0, n: 0, why: e.message }; }
  let prev = 'genesis';
  for (let i = 0; i < lines.length; i++) {
    let o; try { o = JSON.parse(lines[i]); } catch { return { ok: false, at: i + 1, why: 'not JSON' }; }
    if (o.prev !== prev) return { ok: false, at: i + 1, n: lines.length, why: `chain broken: row ${i + 1} follows ${o.prev}, previous row hashes to ${prev}` };
    prev = sha256(lines[i]);
  }
  return { ok: true, n: lines.length };
}
