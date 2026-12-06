// lib/release.mjs: the package tree the installer runs from, as a release on the VM.
//
// What goes in is what the npm package ships: package.json's `files`, read from the package
// itself. Run from the npx cache, that is the whole directory; run from a git checkout, the
// same list keeps .git, node_modules and the test fixtures out, so both make the same release.
// The release is named by its version and a hash of its contents, so the same package is the
// same release and a re-run finds it already there.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Never part of a release, wherever they sit: what npm itself never packs, including a
// dependency tree (the Team web's is rebuilt in a container), so a release made from a
// checkout is the one made from the npx cache. The web build is kept out by `files` itself
// (`!ee/team/web/dist/`), which is what npm reads too.
const NPM_NEVER = new Set(['node_modules', '.git', '.DS_Store', '.gitignore', '.npmignore', '.npmrc', 'package-lock.json']);
const SKIP = (rel) => rel.split('/').some((s) => NPM_NEVER.has(s));

export function packageInfo(pkgRoot) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  return { name: pkg.name, version: pkg.version, files: pkg.files || [] };
}

/** Every file of the package, as sorted paths relative to its root. */
export function packageFiles(pkgRoot) {
  const { files } = packageInfo(pkgRoot);
  const neg = files.filter((f) => f.startsWith('!')).map((f) => f.slice(1).replace(/\/$/, ''));
  const out = new Set(['package.json']);
  for (const always of ['README.md', 'LICENSE', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(pkgRoot, always))) out.add(always);
  }
  const walk = (rel) => {
    if (SKIP(rel) || neg.some((n) => rel === n || rel.startsWith(`${n}/`))) return;
    const abs = path.join(pkgRoot, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) return;          // a link in a checkout points outside it
    if (st.isDirectory()) { for (const e of fs.readdirSync(abs)) walk(rel ? `${rel}/${e}` : e); return; }
    if (st.isFile()) out.add(rel);
  };
  for (const f of files) if (!f.startsWith('!')) walk(f.replace(/\/$/, ''));
  return [...out].sort();
}

const isExec = (abs) => (fs.statSync(abs).mode & 0o111) !== 0;

/** `<version>-<12 hex of the contents>`: path, executable bit and bytes of every file. */
export function releaseId(pkgRoot, list = packageFiles(pkgRoot)) {
  const h = crypto.createHash('sha256');
  for (const rel of list) {
    const abs = path.join(pkgRoot, rel);
    h.update(rel); h.update('\0'); h.update(isExec(abs) ? 'x' : '-'); h.update('\0');
    h.update(fs.readFileSync(abs)); h.update('\0');
  }
  const { version } = packageInfo(pkgRoot);
  return `${version}-${h.digest('hex').slice(0, 12)}`;
}

/** Copies the package into `dest` (a path under the sys root): dirs 0755, files 0644 or 0755. */
export function copyRelease(sys, pkgRoot, dest, list = packageFiles(pkgRoot)) {
  sys.mkdir(dest, 0o755);
  const made = new Set([dest]);
  for (const rel of list) {
    const dir = path.posix.dirname(`${dest}/${rel}`);
    if (!made.has(dir)) {
      // Each level, so every one gets 0755 whatever the umask made of it.
      const parts = path.posix.relative(dest, dir).split('/');
      let cur = dest;
      for (const p of parts) { cur = `${cur}/${p}`; if (!made.has(cur)) { sys.mkdir(cur, 0o755); made.add(cur); } }
    }
    sys.copyFile(path.join(pkgRoot, rel), `${dest}/${rel}`, isExec(path.join(pkgRoot, rel)) ? 0o755 : 0o644);
  }
  return list.length;
}
