#!/usr/bin/env node
// scripts/build-relay.mjs — the phone's bootstrap (web/relay/) as a static site, for its own host
// (docs/relay.md §7, decision 1).
//
//     node scripts/build-relay.mjs --out <dir> --origins 'wss://relay.example'
//     RELAY_ORIGINS='wss://relay.example' node scripts/build-relay.mjs --out <dir>
//     node scripts/build-relay.mjs --out <dir> --origins 'ws://127.0.0.1:4123' --loopback   # a test
//
// THE RELAYS IT MAY REACH ARE AN INPUT, NEVER A TRACKED FILE. The page's policy names them in
// connect-src, and the deploy (.github/workflows/connect-pages.yml) reads them from a repository
// Actions variable. So the repo says nothing about where any relay runs; a build with no input
// refuses rather than producing a page that can reach nowhere (or anywhere).
//
// WHAT IT CHECKS BEFORE IT SAYS DONE. A build can exit 0 having emitted nothing (CLAUDE.md, "A
// build can succeed loudly and emit nothing"), so the output is read back: the script carries
// names the source defines (the Noise handshake, the tunnel, the loader), the page carries the
// policy and no inline script, and the frame, the worker, the manifest, the icons and CNAME are
// all there. The service worker's file list and version are written from the emitted bytes.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_HOST } from '../lib/relay/join-code.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web', 'relay');
const ICONS = ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];

// docs/relay.md decision 1: where the bootstrap is served. The relay's passkeys are made for this
// name (the machine joins its relay with `--client https://<this>`, or a join code that names it),
// so it does not change lightly. Said once, beside the join code relay-admin puts it in.
export { CLIENT_HOST };

// The relays, as connect-src sources: wss://<host>[:port] and nothing after it. ws:// only for a
// test's loopback, and only when asked for.
export function checkOrigins(input, { loopback = false } = {}) {
  const list = String(input || '').split(/[\s,]+/).filter(Boolean);
  const problems = [], origins = [];
  if (!list.length) problems.push('no relay origins: pass --origins or set RELAY_ORIGINS (e.g. wss://relay.example)');
  for (const o of list) {
    let u;
    try { u = new URL(o); } catch { problems.push(`'${o}' is not an origin like wss://relay.example`); continue; }
    const local = u.protocol === 'ws:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
    if (u.protocol !== 'wss:' && !(loopback && local)) { problems.push(`'${o}': a relay is reached over wss://${loopback ? ' (or ws:// on this computer)' : ''}`); continue; }
    if (u.username || u.password || (u.pathname && u.pathname !== '/') || u.search || u.hash) { problems.push(`'${o}': an origin only, with no path, query or credentials`); continue; }
    // A host, spelled out: in a policy `*.` is a wildcard, and this list names relays, not patterns.
    if (!/^[a-z0-9.-]+$/.test(u.hostname)) { problems.push(`'${o}': name one host, with no wildcard`); continue; }
    origins.push(`${u.protocol}//${u.host}`);
  }
  return { origins: [...new Set(origins)], problems };
}

// The page's policy. No inline script; the one inline style (the ground before the stylesheet) by
// its hash; the sandboxed frame from this origin only; the relays and nothing else to connect to.
export function policy(origins, styleHashes = []) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self'${styleHashes.map((h) => ` '${h}'`).join('')}`,
    "img-src 'self'",
    "font-src 'self'",
    `connect-src ${origins.join(' ')}`,
    "frame-src 'self'",
    "child-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

const sha = (b) => crypto.createHash('sha256').update(b).digest();
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});

// What the emitted site must hold, read back from disk. [] when it is whole.
export function siteProblems(out) {
  const p = [];
  const read = (f) => { try { return fs.readFileSync(path.join(out, f), 'utf8'); } catch { p.push(`${f} was not emitted`); return ''; } };
  const html = read('index.html');
  if (/__RELAY_CSP__/.test(html)) p.push('index.html still carries the policy placeholder');
  if (!/<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self';/.test(html)) p.push('index.html has no policy');
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) p.push('index.html has an inline script');
  const app = read('app.js');
  for (const name of ['webcryptoBackend', 'class Handshake', 'openTunnel', 'uiDocument', 'allow-scripts', 'putMachine', 'navigator.credentials', 'clipboard.readText', 'markSeen']) {
    if (!app.includes(name)) p.push(`app.js does not carry ${name}: the build dropped part of the source`);
  }
  const css = fs.existsSync(out) ? walk(out).filter((f) => f.endsWith('.css')) : [];
  if (css.length !== 1) p.push(`one stylesheet expected, got [${css.join(', ')}]`);
  else { const s = read(css[0]); for (const sel of ['.auth-card', '.relay-frame', '--gf-bg']) if (!s.includes(sel)) p.push(`${css[0]} has no ${sel}`); }
  const frame = read('frame.html');
  if (!/connect-src 'none'/.test(frame)) p.push('frame.html lost its policy');
  read('frame.js');
  // NO start_url. Measured on iOS 26.5: Add to Home Screen takes a manifest's start_url over the
  // tab's address, so the installed app would open without the pairing link the landing put back
  // there (web/relay/src/app.js landing), and the first machine could not pair with nothing typed.
  try { if ('start_url' in JSON.parse(read('manifest.webmanifest') || '{}')) p.push('manifest.webmanifest has a start_url, which drops the pairing link on iOS'); }
  catch { p.push('manifest.webmanifest is not JSON'); }
  for (const i of ICONS) if (!fs.existsSync(path.join(out, 'icons', i))) p.push(`icons/${i} was not copied`);
  const sw = read('sw.js');
  if (/__RELAY_SW_/.test(sw)) p.push('sw.js was not stamped');
  if (!fs.existsSync(path.join(out, 'CNAME'))) p.push('CNAME was not written');
  return p;
}

// Build into `out`, which is emptied first. Returns { out, version, files, policy }.
export async function buildRelay({ out, origins: input, loopback = false, host = CLIENT_HOST, log = () => {} }) {
  const { origins, problems } = checkOrigins(input, { loopback });
  if (problems.length) throw Object.assign(new Error(problems.join('\n')), { problems });
  if (!out) throw new Error('no --out directory');
  out = path.resolve(out);
  let vite;
  try { vite = await import('vite'); }
  catch (e) { throw new Error(`cannot load vite (${e.code || e.message}): run pnpm install --dir ${ROOT}`); }
  await vite.build({
    configFile: false,
    root: SRC,
    base: './',
    publicDir: path.join(SRC, 'public'),
    logLevel: 'warn',
    build: {
      outDir: out,
      emptyOutDir: true,
      // Readable, like the phone client (vite.config.mjs says why): the file the phone fetched is
      // the one you read when something goes wrong on it.
      minify: false,
      target: 'safari16',
      modulePreload: false,
      // Fonts as files, never data: URIs, which the policy's font-src 'self' would refuse.
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      reportCompressedSize: false,
      rollupOptions: {
        input: path.join(SRC, 'index.html'),
        output: { entryFileNames: 'app.js', chunkFileNames: '[name].js', assetFileNames: '[name][extname]' },
      },
    },
  });
  // The policy, with the hash of each inline style the page keeps.
  const htmlPath = path.join(out, 'index.html');
  let html = fs.readFileSync(htmlPath, 'utf8');
  const hashes = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => `sha256-${sha(m[1]).toString('base64')}`);
  const csp = policy(origins, hashes);
  html = html.replace('__RELAY_CSP__', csp);
  fs.writeFileSync(htmlPath, html);
  fs.mkdirSync(path.join(out, 'icons'), { recursive: true });
  for (const i of ICONS) fs.copyFileSync(path.join(ROOT, 'web', 'icons', i), path.join(out, 'icons', i));
  fs.writeFileSync(path.join(out, 'CNAME'), `${host}\n`);
  // The worker last: its list is what was emitted, and its version the bytes of all of it.
  const tpl = fs.readFileSync(path.join(SRC, 'sw.js'), 'utf8');
  const files = walk(out).filter((f) => f !== 'CNAME' && f !== 'sw.js' && f !== 'index.html').sort();
  const h = crypto.createHash('sha256').update(tpl);
  for (const f of ['index.html', ...files]) h.update(`\0${f}\0`).update(fs.readFileSync(path.join(out, f)));
  const version = h.digest('hex').slice(0, 12);
  const shell = ['./', ...files];
  fs.writeFileSync(path.join(out, 'sw.js'), tpl.replace("'__RELAY_SW_VERSION__'", `'${version}'`).replace('__RELAY_SW_SHELL__', JSON.stringify(shell)));
  const bad = siteProblems(out);
  if (bad.length) throw Object.assign(new Error(bad.join('\n')), { problems: bad });
  log(`built the bootstrap into ${out}: ${version}, ${shell.length} files, connect-src ${origins.join(' ')}`);
  return { out, version, files: shell, policy: csp };
}

// Both sides realpath'd: node resolves the main module through symlinks, and argv[1] keeps
// the caller's spelling (see lib/slot-claim.mjs's own guard for what that cost).
const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  try {
    await buildRelay({ out: opt('--out'), origins: opt('--origins') ?? process.env.RELAY_ORIGINS, loopback: args.includes('--loopback'),
                       host: opt('--host') || CLIENT_HOST, log: (l) => process.stdout.write(`${l}\n`) });
  } catch (e) {
    for (const l of String(e.message).split('\n')) process.stderr.write(`build-relay: ${l}\n`);
    process.stderr.write('build-relay: REFUSED\n');
    process.exit(1);
  }
}
