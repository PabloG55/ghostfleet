// lib/hand-over.mjs — the machine that HAS a file decides whether the paired one may have it.
//
// THE FAILURE THIS IS FOR. The owner tells a session on one machine to look at a file that is on
// the other, paired one, and the session says it does not exist. So the session's machine asks for
// that one path (lib/named-files.mjs), and this is the answer: the file, or a reason. The asker is
// another machine, so nothing it says about the path is believed here, and nothing it asked for
// widens what is handed over.
//
// WHAT IS REFUSED IS REFUSED BY NAME AND PLACE, BEFORE THE DISK IS TOUCHED. A dotfile, anything
// under a dot-folder, a key, a browser profile, Claude's and the fleet's own folders: asked about
// ~/.ssh/x, the answer is the same words whether that file is there or not, because nothing looked.
// A refusal that came after a stat would answer "is it there" for every credential on the machine.
//
// A LINK IS JUDGED BY WHERE IT ENDS, and one that ends in a refused place is answered as a file
// that is not there. Its own name is an ordinary one, so "refused" would say what it points at.
//
// WHAT WAS JUDGED IS WHAT IS OPENED. The real path is resolved, judged, opened with O_NOFOLLOW, and
// then asked for again: the file held open must still be the one at the judged path. Swapping a
// folder or the file for a link between the two steps gets the answer for a missing file.
//
// NOTHING HERE MAY HOLD THE DAEMON. Every call is the async one: on macOS an open() inside
// Documents can wait on a permission dialog nobody is looking at, and a sync one would stop the
// whole server behind it. HAND_MS bounds the answer, and AT_ONCE bounds how many of node's few
// file threads such an open can be sitting on.
//
// Node builtins only.
import fsp from 'node:fs/promises';
import { constants as C } from 'node:fs';
import path from 'node:path';

export const HAND_MS = 2500;       // under the asker's own 3 s, so a slow disk is said as one
const AT_ONCE = 3;                 // node has four file threads; the daemon keeps one
const PATH_MAX = 4096;

// Compared the way the disks compare: a Mac's is case-blind by the full Unicode folding, where
// `Keychainſ` opens Keychains. NFKC and then lower case folds that one, and a character that draws
// nothing is dropped, so one hidden inside a name cannot make it another name here.
const fold = (s) => String(s).normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

// PLACES, as runs of folder names found anywhere in the path: a home is not always where this
// process thinks it is (another account, a mounted backup). `Library` is where a Mac's apps keep
// their sign-ins, so the parts of it that hold them are listed; iCloud Drive (Mobile Documents),
// CloudStorage and Logs are files a person names, and are not.
const PLACES = [
  ...['Keychains', 'Application Support', 'Cookies', 'Safari', 'Containers', 'Group Containers', 'Mail', 'Messages',
      'Accounts', 'IdentityServices', 'HTTPStorages', 'WebKit', 'Caches', 'Preferences', 'Passes'].map(d => ['library', fold(d)]),
  ['appdata'],                                                  // a Windows disk seen from WSL
  ['snap', 'firefox'], ['snap', 'chromium'], ['snap', 'brave'],
  ['etc', 'ssh'], ['etc', 'ssl'], ['etc', 'wireguard'], ['etc', 'networkmanager'], ['etc', 'sudoers.d'],
  ['run', 'secrets'], ['var', 'db'],
];
// The kernel's own folders are not files somebody named: /proc/<pid>/environ is a process's secrets.
const ROOTS = ['proc', 'sys', 'dev', 'run'];
const NAMES = new Set(['credentials', 'credential', 'secrets', 'passwd', 'shadow', 'gshadow', 'sudoers', 'authorized_keys',
  'known_hosts', 'htpasswd', 'cookies', 'login data', 'web data', 'local state', 'logins.json', 'key3.db', 'key4.db',
  'cert9.db', 'cookies.sqlite', 'cookies.binarycookies', 'wallet.dat', 'serve.json', 'serve-peers.json', 'serve-peers-seen.json',
  'serve-sessions.json', 'serve-audit.jsonl', 'kubeconfig', 'service-account.json', 'env']);
const NAME_LIKE = /^(?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)|(?:credentials?|secrets?|client_secrets?|service[-_]account)[-_.])|(?:^|[-_.])(?:credentials?|secrets?|passwords?|private[-_]?key)\.[a-z0-9]+$|_(?:rsa|dsa|ecdsa|ed25519)$/;
const KEY_TYPES = new Set(['pem', 'key', 'ppk', 'p8', 'p12', 'pfx', 'pkcs12', 'jks', 'keystore', 'bks', 'kdbx', 'kdb', '1pux', 'opvault',
  'agilekeychain', 'keychain', 'keychain-db', 'gpg', 'pgp', 'asc', 'jwk', 'jwks', 'ovpn', 'mobileprovision', 'provisionprofile',
  'tfstate', 'tfvars', 'env', 'netrc', 'npmrc', 'pgpass']);

const within = (p, dir) => { const a = fold(p), b = fold(dir).replace(/\/+$/, ''); return b !== '' && (a === b || a.startsWith(`${b}/`)); };

// Is this a path this machine never hands over? By its words alone: no disk is read here.
// `state` is the folders Claude and the fleet keep on THIS machine, wherever its settings put them.
export function refusedPlace(p, { state = [] } = {}) {
  const segs = fold(p).split('/').filter(s => s && s !== '.');
  if (segs.some(s => s.startsWith('.') && s !== '..')) return true;
  if (ROOTS.includes(segs[0])) return true;
  if (PLACES.some(run => segs.some((_, i) => run.every((d, k) => segs[i + k] === d)))) return true;
  const name = segs[segs.length - 1] || '';
  if (NAMES.has(name) || NAME_LIKE.test(name)) return true;
  // Every extension, not the last: a key.pem.bak is the key.
  if (name.split('.').slice(1).some(x => KEY_TYPES.has(x))) return true;
  return state.some(d => d && within(p, d));
}

// The path as this machine means it: `~` is the home of the machine that has the file.
export function named(raw, home) {
  const s = String(raw ?? '');
  if (!s || s.length > PATH_MAX || /[\u0000-\u001f\u007f]/.test(s)) return '';
  const abs = s.startsWith('~/') ? `${home}/${s.slice(2)}` : s;
  return abs.startsWith('/') ? path.posix.normalize(abs) : '';
}

// Where a path ends once every link in it is followed, one name at a time, so that a path which
// stops part way (nothing there, or a folder this process may not enter) still says WHERE it was
// going: a link into ~/.ssh is judged as ~/.ssh even when what it names is not there.
async function locate(p) {
  let todo = p.split('/').filter(Boolean), at = '/', links = 0;
  while (todo.length) {
    const seg = todo.shift();
    if (seg === '.') continue;
    if (seg === '..') { at = path.posix.dirname(at); continue; }
    const next = path.posix.join(at, seg);
    try {
      const st = await fsp.lstat(next);
      if (!st.isSymbolicLink()) { at = next; continue; }
      if (++links > 40) return { end: next, code: 'ELOOP' };
      const to = await fsp.readlink(next);
      if (to.startsWith('/')) at = '/';
      todo = [...to.split('/').filter(Boolean), ...todo];
    } catch (e) { return { end: path.posix.join(next, ...todo), code: e.code || 'EIO' }; }
  }
  return { end: at };
}

// A project kept from paired machines (`fleet-project set <name> pair hide`) is answered as one this
// machine never had, so its files are files that are not there. Its worktrees are the project too:
// a linked one says whose it is in its .git file.
async function inHidden(real, hidden) {
  if (!hidden.length) return false;
  const roots = await Promise.all(hidden.map(d => fsp.realpath(d).catch(() => d)));
  if (roots.some(d => within(real, d))) return true;
  for (let d = path.posix.dirname(real); d !== '/'; d = path.posix.dirname(d)) {
    let link;
    try { link = await fsp.readFile(path.posix.join(d, '.git'), 'utf8'); } catch (e) { if (e.code === 'EISDIR') return false; continue; }
    const main = /^gitdir:\s*(.+?)\/\.git\/worktrees\//m.exec(link)?.[1];
    if (!main) return false;
    const m = await fsp.realpath(main).catch(() => main);
    return roots.some(r => within(m, r));
  }
  return false;
}

const DENIED = new Set(['EACCES', 'EPERM']);
const no = (why, seen = '') => ({ ok: false, why, seen });

async function read(raw, { home, max, state = [], hidden = [] }) {
  const p = named(raw, home);
  if (!p) return no('badpath');
  if (refusedPlace(p, { state })) return no('refused');
  const where = await locate(p);
  // From here on a refused place was reached through a link: `missing`, and only this machine's own
  // log is told why (`seen`).
  if (refusedPlace(where.end, { state })) return no('missing', 'a link into a place that is not handed over');
  if (where.code) return no(DENIED.has(where.code) ? 'denied' : 'missing', where.code);
  let real, fh;
  try { real = await fsp.realpath(where.end); } catch (e) { return no(DENIED.has(e.code) ? 'denied' : 'missing', e.code); }
  if (refusedPlace(real, { state })) return no('missing', 'a link into a place that is not handed over');
  if (await inHidden(real, hidden)) return no('missing', 'in a project kept from paired machines');
  try {
    // Asked before it is opened: opening a device or a pipe can do something.
    const st = await fsp.lstat(real);
    if (st.isDirectory()) return no('folder');
    if (!st.isFile()) return no('special');
    fh = await fsp.open(real, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
    const got = await fh.stat({ bigint: true });
    if (!got.isFile()) return no('missing', 'it changed while it was being opened');
    const now = await fsp.lstat(real, { bigint: true });
    if (now.ino !== got.ino || now.dev !== got.dev || await fsp.realpath(real) !== real)
      return no('missing', 'it changed while it was being opened');
    if (got.size > BigInt(max)) return no('big');
    if (got.size === 0n) return no('empty');
    // One byte past the cap: a file still being written can outgrow what was measured.
    const buf = Buffer.alloc(Math.min(Number(got.size) + 1, max + 1));
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > max) return no('big');
    if (!n) return no('empty');
    return { ok: true, buf: buf.subarray(0, n), name: path.posix.basename(real), real };
  } catch (e) {
    return no(DENIED.has(e.code) ? 'denied' : 'missing', e.code || e.message);
  } finally { if (fh) await fh.close().catch(() => {}); }
}

let running = 0;
// { ok: true, buf, name, real } or { ok: false, why, seen }. `why` is all the other machine is told:
//   refused   by name and place, nothing looked at      missing   not there, or not to be spoken of
//   denied    this machine's system would not let the daemon read that folder
//   folder, special, empty, big, badpath                slow      the disk did not answer in HAND_MS
export async function handOver(raw, opts) {
  if (running >= AT_ONCE) return no('slow', 'other reads are still waiting on the disk');
  running++;
  const work = read(raw, opts).catch(e => no('missing', String(e && e.message))).finally(() => { running--; });
  let t;
  const late = new Promise(r => { t = setTimeout(() => r(no('slow', `no answer from the disk in ${opts.ms || HAND_MS}ms`)), opts.ms || HAND_MS); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(t); }
}
