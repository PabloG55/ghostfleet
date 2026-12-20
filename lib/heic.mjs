// lib/heic.mjs — an iPhone's photo on this machine: which converter reads it, and how a Linux
// machine gets one (`fleet-attach heic`, and the installer's question).
//
// WHY THIS EXISTS. A Linux server installed from npm answered a dropped iPhone photo with
// `POST /api/attach -> 501`: a HEIC on a machine with no converter (lib/attach.mjs). A stock
// Ubuntu has no sips, no heif-convert and no magick, and the browser cannot help, because
// Chrome does not decode HEIC. The fix is the distribution's own libheif, offered by the
// installer the way voice is — never bundled, never a dependency of the package.
//
// WHAT THE DISTRIBUTIONS SHIP, read off the packages themselves (the .deb contents and the
// Packages indexes on the mirrors, the Fedora and openSUSE spec files), not their descriptions:
//   - THE TOOL HAS TWO NAMES. Debian 13's libheif-examples (1.23.6), Ubuntu 26.04's (1.21.2) and
//     Arch's libheif (1.23.7) install heif-dec, and heif-convert as a link to it; Ubuntu 24.04's
//     (1.17.6) and Debian 12's (1.15.1) install heif-convert alone. Upstream calls the link the
//     OLD name, so heif-dec is looked for first and heif-convert still counts. Both take
//     `<input> <output>` and pick the format from the output's extension; neither writes the
//     depth map or the HDR gain map an iPhone photo carries unless asked to (--with-aux).
//   - THE TOOL IS NOT THE DECODER. An iPhone writes HEVC, and libheif reads HEVC only through
//     libde265. Where that is a plugin, the package with the tool does not bring it: Ubuntu
//     24.04's and 26.04's libheif1 only SUGGEST libheif-plugin-libde265 (Debian 13's depends on
//     it; Debian 12 has no plugin package and links libde265 in). So `apt-get install
//     libheif-examples` on Ubuntu installs a heif-dec that refuses every iPhone photo. Fedora
//     builds libheif without libde265 and its ffmpeg-free enables no HEVC decoder: the decoder is
//     RPM Fusion's libheif-freeworld. openSUSE builds heif-examples only with x265, which Factory
//     leaves off; it is Packman's (heif-examples and libheif-HEIF).
// So a libheif tool counts as a converter only when it can list a HEIC decoder, and an install
// names the decoder's package beside the tool's.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// THE SUITE ASKS THE LINUX QUESTIONS ON A MAC. Both CI legs run every row, and a row that only
// meant something on one of them would pass on the other by testing nothing. So the two facts
// the plan reads off the process itself can be stated instead. Nothing else reads these.
const hostPlatform = () => process.env.CLAUDE_FLEET_HEIC_PLATFORM || process.platform;
const hostUid = () => {
  const u = process.env.CLAUDE_FLEET_HEIC_UID;
  if (u !== undefined && u !== '') return Number(u);
  return typeof process.getuid === 'function' ? process.getuid() : -1;
};

// Asked of PATH directly, not of a shell's `command -v`: the answer has to be the one the spawn
// below gets, and it costs no process — the photo path asks it whenever it has no converter.
export function onPath(name, PATH = process.env.PATH || '') {
  for (const d of PATH.split(path.delimiter)) {
    if (!d) continue;
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return '';
}

// How many HEIC decoders this libheif tool has: a number, or null when it cannot say (a libheif
// older than --list-decoders, 1.15, which is counted as it always was). Every version that has
// the option prints `HEIC decoders:` and one `- <id> = <name>` line per decoder under it, and
// exits 0 (examples/heif_convert.cc 1.15.1 and 1.17.6, examples/heif_dec.cc 1.23.7).
export function heicDecoders(bin) {
  const r = spawnSync(bin, ['--list-decoders'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  const lines = String(r.stdout || '').split('\n').map((l) => l.trim());
  const at = lines.indexOf('HEIC decoders:');
  if (at < 0) return null;
  let n = 0;
  for (const l of lines.slice(at + 1)) {
    if (/decoders:$/.test(l)) break;
    if (l.startsWith('- ')) n++;
  }
  return n;
}

// The converter that reads an iPhone photo here, or why there is none. In order: macOS's own
// sips, libheif's tool under its new name and its old one, then ImageMagick (whose HEIC is the
// same libheif, and is not asked about its decoders: it has no flag that answers).
export const CONVERTERS = [['sips', 'sips'], ['heif-dec', 'heif'], ['heif-convert', 'heif'], ['magick', 'magick']];
export function heicStatus({ PATH = process.env.PATH || '' } = {}) {
  let blind = '';
  for (const [name, kind] of CONVERTERS) {
    const bin = onPath(name, PATH);
    if (!bin) continue;
    if (kind === 'heif' && heicDecoders(bin) === 0) { blind = blind || bin; continue; }
    return { ok: true, bin, kind };
  }
  return { ok: false, why: blind
    ? `${blind} is here but has no HEIC decoder (libheif reads an iPhone's HEVC only through libde265)`
    : 'there is no HEIC converter on this machine (looked for sips, heif-dec, heif-convert and magick)' };
}

// ── installing one ──────────────────────────────────────────────────────────
// COVERED: apt-get (Debian, Ubuntu), dnf (Fedora, with RPM Fusion), pacman (Arch). Looked for in
// the order install.sh's ensure_pkg looks. zypper is recognised and answered with what to do,
// not run: the decoder is only in Packman, and moving libheif1 to Packman's build is a vendor
// change that a non-interactive zypper refuses — a question whose only answer is a failure.
const APT_PLUGIN = 'libheif-plugin-libde265';

// Whether apt knows a package. Asked of the package lists, as the user: apt-cache needs no root.
// An empty list (a fresh image) knows nothing, which is why the install plans again after an
// `apt-get update` rather than trusting the first answer.
function aptKnows(pkg, PATH) {
  const bin = onPath('apt-cache', PATH);
  if (!bin) return false;
  return spawnSync(bin, ['show', pkg], { stdio: 'ignore', timeout: 30000, env: { ...process.env, PATH } }).status === 0;
}

// RPM Fusion's free repository, enabled: a [rpmfusion-free] or [rpmfusion-free-updates] section
// in a repo file, whose `enabled` is not 0 (dnf's default for a section that does not say is on).
export function rpmFusionFree(dirs = ['/etc/yum.repos.d', '/etc/distro.repos.d']) {
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.repo')); } catch { continue; }
    for (const f of files) {
      let text = '';
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      let inFree = false, on = true, found = false;
      const close = () => { if (inFree && on) found = true; };
      for (const raw of text.split('\n')) {
        const l = raw.trim();
        const sec = l.match(/^\[(.+)\]$/);
        if (sec) { close(); inFree = /^rpmfusion-free(-updates)?$/.test(sec[1]); on = true; continue; }
        const en = l.match(/^enabled\s*=\s*(\S+)/);
        if (en && inFree) on = !/^(0|false|no)$/i.test(en[1]);
      }
      close();
      if (found) return true;
    }
  }
  return false;
}

// What `fleet-attach heic --install` would run here, or the one reason it cannot. { ok, manager,
// sudo, pkgs, argv, line } or { ok: false, why }. Everything it reads is a parameter, so the
// suite can put a Fedora or an Arch in front of it.
export function heicPlan({ platform = hostPlatform(), uid = hostUid(), PATH = process.env.PATH || '',
                           yumRepoDirs, knows = (p) => aptKnows(p, PATH) } = {}) {
  if (platform === 'darwin') return { ok: false, why: 'macOS reads HEIC with its own sips, so there is nothing to install here' };
  if (platform !== 'linux') return { ok: false, why: "installing libheif is only done here on Linux — install its heif-dec, with an HEVC decoder, yourself" };
  const root = uid === 0;
  const sudo = root ? [] : ['sudo'];
  const say = (argv) => [...sudo, ...argv].join(' ');
  let manager = '', args = [], pkgs = [];
  if (onPath('apt-get', PATH)) {
    manager = 'apt-get'; args = ['install', '-y'];
    pkgs = ['libheif-examples', ...(knows(APT_PLUGIN) ? [APT_PLUGIN] : [])];
  } else if (onPath('dnf', PATH)) {
    manager = 'dnf'; args = ['install', '-y']; pkgs = ['libheif-tools', 'libheif-freeworld'];
    if (!rpmFusionFree(yumRepoDirs))
      return { ok: false, why: `this distribution's libheif has no HEVC decoder, which is what an iPhone writes — it is RPM Fusion's: enable RPM Fusion (rpmfusion.org), then: ${say([manager, ...args, ...pkgs])}` };
  } else if (onPath('pacman', PATH)) {
    manager = 'pacman'; args = ['-S', '--needed', '--noconfirm']; pkgs = ['libheif'];
  } else if (onPath('zypper', PATH)) {
    return { ok: false, why: "openSUSE's own repositories leave libheif's HEVC decoder out (only Packman builds it): with Packman added, install heif-examples and libheif-HEIF from it" };
  } else {
    return { ok: false, why: "there is no package manager here this knows (apt-get, dnf, pacman) — install libheif's heif-dec, with an HEVC decoder, with this system's own" };
  }
  const argv = [...sudo, manager, ...args, ...pkgs];
  if (!root && !onPath('sudo', PATH))
    return { ok: false, why: `installing it needs root and there is no sudo here — as root, run: ${[manager, ...args, ...pkgs].join(' ')}` };
  return { ok: true, manager, sudo: !root, pkgs, argv, line: argv.join(' ') };
}

// The later command, for a sentence that already said a HEIC cannot be read here: what the 501
// says, in the server's log and on the command line.
export const HEIC_FIX = 'fleet-attach heic --install';
export function heicFix(opts = {}) {
  const p = heicPlan(opts);
  return p.ok ? `install a converter with: ${HEIC_FIX}` : p.why;
}

// Install it, saying what runs before it runs. Never run without a person's yes: install.sh asks
// first, and this is otherwise only ever typed. Returns { ok, bin } or { ok: false, code, why },
// 3 being "there is no way through here" (the --can-install refusal), and never throws.
//   APT'S LISTS CAN BE EMPTY OR STALE, and the error then names the package, not the cause
// (install.sh's pkg_run measured it on a stock ubuntu:24.04). So a failed apt install refreshes
// the lists once, said out loud as the second privileged command it is, and plans again — the
// decoder's package may be one the old lists did not know.
//   CHECKED AFTER, by the same question the photo path asks: a package manager that exits 0
// while the tool still lists no HEIC decoder has installed nothing a photo can use.
export function installHeic({ log = (s) => console.log(`fleet-attach: ${s}`),
                              run = (argv) => spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' }),
                              ...opts } = {}) {
  const PATH = opts.PATH || process.env.PATH || '';
  const before = heicStatus({ PATH });
  if (before.ok) return { ok: true, bin: before.bin, already: true };
  let p = heicPlan(opts);
  if (!p.ok) return { ok: false, code: 3, why: p.why };
  log(p.line);
  let r = run(p.argv);
  if (r.status !== 0 && p.manager === 'apt-get') {
    const upd = [...(p.sudo ? ['sudo'] : []), 'apt-get', 'update'];
    log(`apt could not install it, which is what an empty or stale package list looks like — ${upd.join(' ')}`);
    if (run(upd).status === 0) {
      p = heicPlan(opts);
      if (!p.ok) return { ok: false, code: 3, why: p.why };
      log(p.line);
      r = run(p.argv);
    }
  }
  if (r.status !== 0) return { ok: false, code: 1, why: `${p.line} failed` };
  const after = heicStatus({ PATH });
  if (!after.ok)
    return { ok: false, code: 1, why: `${p.pkgs.join(' ')} installed, and still ${after.why}`
      + (p.manager === 'apt-get' && !p.pkgs.includes(APT_PLUGIN) ? ` — apt does not know ${APT_PLUGIN} (on Ubuntu it is in universe)` : '') };
  return { ok: true, bin: after.bin };
}
