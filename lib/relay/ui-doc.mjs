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
// WHY ONE DOCUMENT AND NOT A SHELL OF FILES. The frame it runs in is sandboxed without
// allow-same-origin, so it has an opaque origin: no storage, no cookies, and (by its own policy)
// no network at all. It cannot fetch a stylesheet or a script by URL; everything it runs has to
// arrive in the one document the bootstrap writes into it. Composing it here, from the files that
// ship in web/, keeps one copy of each: the stylesheet the phone client already builds, and the
// frame's own script, inlined as they are.
//
// A stylesheet's own files (the fonts fonts.css names) arrive the same way, as data: URLs in the
// stylesheet: the frame's policy allows fonts from data: and from nowhere else.
//
// Composed at request time and kept until one of its files changes (their sizes and mtimes are
// the key), so a cf-sync is seen on the next request, as the static shell's is.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UI_DIR = 'relay-ui';                 // under web/
const LINK = /<link rel="stylesheet" href="([^"]+)">/g;
const SCRIPT = /<script src="([^"]+)"><\/script>/g;
// url(...) in a stylesheet that names a file beside it: not data:, not a scheme, not a fragment.
const CSS_URL = /url\((['"]?)(?![a-z][a-z0-9+.-]*:|#)([^'")]+)\1\)/gi;
const TYPES = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png' };
export const HASH_RE = /^[0-9a-f]{64}$/;

export class UiDocError extends Error {}

let memo = null;                                  // { key, doc }

// The template and every file it names, each resolved inside web/ and nowhere else.
function parts(web) {
  const dir = path.join(web, UI_DIR);
  const tplPath = path.join(dir, 'index.html');
  let tpl;
  try { tpl = fs.readFileSync(tplPath, 'utf8'); } catch { throw new UiDocError(`${tplPath} is missing`); }
  const root = path.resolve(web) + path.sep;
  const inside = (from, rel) => {
    const p = path.resolve(from, rel);
    if (!p.startsWith(root)) throw new UiDocError(`${rel} is outside web/`);
    return p;
  };
  const files = [];
  for (const re of [LINK, SCRIPT]) for (const m of tpl.matchAll(re)) files.push(inside(dir, m[1]));
  // A stylesheet's own files: read here (once the stylesheet is known to exist) so their stamps
  // are part of the key, and a font that changes is a new document.
  for (const m of tpl.matchAll(LINK)) {
    const css = inside(dir, m[1]);
    let text = '';
    try { text = fs.readFileSync(css, 'utf8'); } catch { continue; }  // stamp() names it
    for (const u of text.matchAll(CSS_URL)) {
      const f = inside(path.dirname(css), u[2]);
      if (!TYPES[path.extname(f).toLowerCase()]) throw new UiDocError(`${u[2]} in ${path.basename(css)}: not a font or an image`);
      files.push(f);
    }
  }
  return { dir, tplPath, tpl, files, inside };
}

function stamp(file) {
  try { const s = fs.statSync(file); return `${file}:${s.size}:${s.mtimeMs}`; }
  catch { throw new UiDocError(`${path.basename(file)} is missing — is the phone client built? (pnpm run build)`); }
}

// { bytes, hash, size }, or a UiDocError saying which file is missing.
export function uiDoc(web) {
  const { dir, tplPath, tpl, files, inside } = parts(web);
  const key = [tplPath, ...files].map(stamp).join('|');
  if (memo && memo.key === key) return memo.doc;
  const read = (rel) => fs.readFileSync(path.resolve(dir, rel), 'utf8');
  const sheet = (href) => {
    const css = path.resolve(dir, href);
    return read(href).replace(CSS_URL, (_, q, rel) => {
      const f = inside(path.dirname(css), rel);
      return `url(data:${TYPES[path.extname(f).toLowerCase()]};base64,${fs.readFileSync(f).toString('base64')})`;
    });
  };
  // A stylesheet or a script that contained its own end tag would end the element early and let
  // the rest be read as markup. Neither does; this keeps it true of the next one too.
  const html = tpl
    .replace(LINK, (_, href) => `<style>${sheet(href).replace(/<\/style/gi, '<\\/style')}</style>`)
    .replace(SCRIPT, (_, src) => `<script>${read(src).replace(/<\/script/gi, '<\\/script')}</script>`);
  const bytes = Buffer.from(html, 'utf8');
  const doc = { bytes, hash: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  memo = { key, doc };
  return doc;
}
