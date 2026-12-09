// lib/relay/ui-doc.mjs — the document a phone's bootstrap mounts in its sandboxed frame
// (docs/relay.md §7, "What D looks like").
//
// ONE SELF-CONTAINED DOCUMENT, NAMED BY ITS SHA-256. The bootstrap on <client-host> holds no UI of
// the machine's: it asks the machine, through the tunnel, which document is current (GET
// /api/ui-doc answers its hash), keeps a copy in IndexedDB under that hash, and uses the copy only
// when the machine names the same hash again. A new copy is fetched by its name (GET
// /api/ui-doc/<hash>) and the bootstrap checks the bytes against the name before it keeps or
// mounts them. So the document is whatever this machine's ghostfleet ships, and a bootstrap that
// was built months earlier still mounts today's.
//
// IT IS THE PHONE CLIENT, THE ONE fleet-serve ALREADY SERVES. web/index.html, with what it would
// fetch put inside it: its stylesheets as <style> (their fonts as data: URLs), and its module
// graph (phone.js and every module it imports, web/api.js included) as an import map of data:
// URLs. No second build and no fork of web/ui for the relay: the bytes of each module are the
// ones a phone on the tailnet runs, and the client decides what to do differently inside the
// frame by one switch it reads at start (web/api.js, `gfBridge`).
//
// WHY THE SPECIFIERS ARE REWRITTEN. The frame is sandboxed without allow-same-origin, so it has an
// opaque origin and (by its own policy) no network: it cannot fetch `./api.js`. A module that
// arrives as a data: URL has no hierarchical base either, so a relative import inside it cannot
// resolve to anything. Each relative specifier is therefore renamed to a bare one, `gf/<path under
// web/>`, and the import map names that module's data: URL. Only an import's own specifier is
// renamed (`from "./x.js"`, `import("./x.js")`, `import "./x.js"`), each must name a file inside
// web/, and the composed document is refused if anything it would still fetch is left in it.
//
// WHY WHAT IT DROPS. The shell's icons and manifest are the installed app's, which in the relay's
// case is the bootstrap: fetched from the frame they would only be refused by its policy.
//
// Composed at request time and kept until one of its files changes (their sizes and mtimes are
// the key), so a cf-sync is seen on the next request, as the static shell's is.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SHELL = 'index.html';                // under web/: the phone client's shell
const LINK = /<link rel="stylesheet" href="([^"]+)">/g;
// The shell's other links (icons, the manifest): the installed app's, and the bootstrap is that.
const OTHER_LINK = /<link rel="(?:apple-touch-icon|icon|manifest)"[^>]*>\n?/g;
const ENTRY = /<script type="module" src="([^"]+)"><\/script>/g;
// An import's own specifier, when it is relative: `from "./x.js"`, `import("./x.js")`, `import "./x.js"`.
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]+?)\2/g;
// url(...) in a stylesheet that names a file beside it: not data:, not a scheme, not a fragment.
const CSS_URL = /url\((['"]?)(?![a-z][a-z0-9+.-]*:|#)([^'")]+)\1\)/gi;
const TYPES = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png' };
export const HASH_RE = /^[0-9a-f]{64}$/;
export const BARE = 'gf/';                         // the prefix every module's name takes

export class UiDocError extends Error {}

let memo = null;                                  // { key, doc }

// The shell and every file it reaches, each resolved inside web/ and nowhere else.
function parts(web) {
  const root = path.resolve(web) + path.sep;
  const shellPath = path.join(web, SHELL);
  let shell;
  try { shell = fs.readFileSync(shellPath, 'utf8'); } catch { throw new UiDocError(`${shellPath} is missing`); }
  const inside = (from, rel) => {
    const p = path.resolve(from, rel);
    if (!p.startsWith(root)) throw new UiDocError(`${rel} is outside web/`);
    return p;
  };
  const files = [];
  const sheets = [...shell.matchAll(LINK)].map((m) => inside(web, m[1]));
  files.push(...sheets);
  // A stylesheet's own files: read here (once the stylesheet is known to exist) so their stamps
  // are part of the key, and a font that changes is a new document.
  for (const css of sheets) {
    let text = '';
    try { text = fs.readFileSync(css, 'utf8'); } catch { continue; }  // stamp() names it
    for (const u of text.matchAll(CSS_URL)) {
      const f = inside(path.dirname(css), u[2]);
      if (!TYPES[path.extname(f).toLowerCase()]) throw new UiDocError(`${u[2]} in ${path.basename(css)}: not a font or an image`);
      files.push(f);
    }
  }
  // The module graph, from each entry: every relative import, followed.
  const entries = [...shell.matchAll(ENTRY)].map((m) => inside(web, m[1]));
  if (!entries.length) throw new UiDocError(`${SHELL} names no module to run`);
  const modules = new Map();                      // absolute path -> { name, text }
  const walk = (file) => {
    if (modules.has(file)) return;
    if (path.extname(file) !== '.js') throw new UiDocError(`${path.relative(web, file)}: a module here is a .js file`);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch { throw new UiDocError(`${path.relative(web, file)} is missing — is the phone client built? (pnpm run build)`); }
    const name = BARE + path.relative(web, file).split(path.sep).join('/');
    const deps = [];
    const out = text.replace(SPEC, (_, lead, q, spec) => {
      const dep = inside(path.dirname(file), spec);
      deps.push(dep);
      return `${lead}${q}${BARE}${path.relative(web, dep).split(path.sep).join('/')}${q}`;
    });
    modules.set(file, { name, text: out });
    for (const d of deps) walk(d);
  };
  for (const e of entries) walk(e);
  files.push(...modules.keys());
  return { shellPath, shell, files, inside, web, entries, modules };
}

function stamp(file) {
  try { const s = fs.statSync(file); return `${file}:${s.size}:${s.mtimeMs}`; }
  catch { throw new UiDocError(`${path.basename(file)} is missing — is the phone client built? (pnpm run build)`); }
}

// { bytes, hash, size, modules }, or a UiDocError saying which file is missing.
export function uiDoc(web) {
  const { shellPath, shell, files, inside, entries, modules } = parts(web);
  const key = [shellPath, ...files].map(stamp).join('|');
  if (memo && memo.key === key) return memo.doc;
  const sheet = (href) => {
    const css = inside(web, href);
    return fs.readFileSync(css, 'utf8').replace(CSS_URL, (_, q, rel) => {
      const f = inside(path.dirname(css), rel);
      return `url(data:${TYPES[path.extname(f).toLowerCase()]};base64,${fs.readFileSync(f).toString('base64')})`;
    });
  };
  const imports = {};
  for (const m of modules.values()) imports[m.name] = `data:text/javascript;base64,${Buffer.from(m.text, 'utf8').toString('base64')}`;
  const map = JSON.stringify({ imports });
  // A stylesheet that contained its own end tag would end the element early and let the rest be
  // read as markup. None does; this keeps it true of the next one too. (The import map is JSON of
  // base64 and names, which holds no `<`.)
  let html = shell
    .replace(OTHER_LINK, '')
    .replace(LINK, (_, href) => `<style>${sheet(href).replace(/<\/style/gi, '<\\/style')}</style>`)
    .replace(ENTRY, (_, src) => {
      const name = modules.get(inside(web, src)).name;
      return `<script type="importmap">${map}</script>\n<script type="module">import ${JSON.stringify(name)};</script>`;
    });
  // Anything else in the shell pointing at a file would be a fetch the frame's policy refuses, at
  // the moment it is needed. Refused here instead, where the next change to the shell is made.
  // (Asked of the shell's own markup, less its comments, not of the stylesheets inlined into it.)
  const left = shell.replace(/<!--[\s\S]*?-->/g, '').replace(OTHER_LINK, '').replace(LINK, '').replace(ENTRY, '')
    .match(/<link\b[^>]*>|<script\b[^>]*\bsrc=[^>]*>|\b(?:src|href|poster|srcset)="(?!#)[^"]*"/);
  if (left) throw new UiDocError(`${SHELL} still names something to fetch: ${left[0]}`);
  if (entries.length !== 1) throw new UiDocError(`${SHELL} names ${entries.length} modules to run; the document runs one`);
  const bytes = Buffer.from(html, 'utf8');
  const doc = { bytes, hash: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
    modules: [...modules.values()].map((m) => m.name) };
  memo = { key, doc };
  return doc;
}
