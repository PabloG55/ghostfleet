// test/relay/bootstrap.test.mjs — the phone's bootstrap (web/relay/) where node can reach it:
// §11's words against the doc's own table, the loader's answers to a machine that cannot send its
// document, the document a machine composes (lib/relay/ui-doc.mjs), and the build's two inputs
// that decide what the page may reach (scripts/build-relay.mjs). The browser half, against the
// real relay and real machines, is test/helpers/relay-boot-check.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { FAIL, W, ago } = await import('../../web/relay/src/words.js');

// ── §11, word for word ──────────────────────────────────────────────────────────────────────
// The table is parsed out of docs/relay.md, so a change to either side is a red row here: the
// words are the design (words.js says why), and a paraphrase on the phone is a second design.
function table() {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'relay.md'), 'utf8');
  const at = doc.indexOf('## 11. Failure modes, in the words the person sees');
  assert.ok(at >= 0, 'relay.md has §11');
  const rows = new Map();
  for (const line of doc.slice(at).split('\n').slice(0, 40)) {
    const m = line.match(/^\| (.+?) \| (.+) \|$/);
    if (m && !/^-+$/.test(m[1]) && m[1] !== 'what happened') rows.set(m[1], m[2]);
    if (line.startsWith('The relay\'s own answers')) break;
  }
  return rows;
}
// What the phone draws, written back as the table writes it: the bold sentence, then the rest,
// with the command in backticks.
const md = (f) => `**${f.title}** ${f.text}${f.code ? `\`${f.code}\`${f.after}` : ''}`;
const threeHoursAgo = new Date(Date.now() - 3 * 3600e3).toISOString();

test('§11: every phone row the bootstrap says is the table\'s, word for word', () => {
  const rows = table();
  const said = {
    'the machine is not connected to the relay': md(FAIL.offline('vm', threeHoursAgo)),
    'the relay cannot be reached': md(FAIL.relay_down('vm')),
    'the machine that answered does not hold the pinned key': md(FAIL.wrong_key('vm')),
    'the machine does not know this phone': md(FAIL.forgotten('vm')),
    'the QR\'s code was used or has expired': md(FAIL.code_spent('vm')),
    'the relay refused because of a limit': md(FAIL.busy('vm')),
    'the machine used up its monthly transfer': md(FAIL.allowance('vm')),
    'the app\'s storage on this phone was cleared': md(FAIL.none('vm')),
    'the machine\'s ghostfleet is too old for this app': md(FAIL.too_old('vm')),
    '15 minutes without a request': `${W.unlock('Face ID')}, as today.`,
  };
  for (const [row, words] of Object.entries(said)) {
    assert.ok(rows.has(row), `§11 still has the row "${row}"`);
    assert.equal(words, rows.get(row), row);
  }
  // The one phone row the bootstrap does not say yet is the bridge's (2c): a change in flight.
  const left = [...rows.keys()].filter((r) => !(r in said));
  assert.deepEqual(left, ['the connection dropped after a change was sent and before its answer came']);
});

test('§11: "the relay says ... last connected" counts as the table does', () => {
  assert.equal(ago(new Date(Date.now() - 20e3).toISOString()), 'a moment ago');
  assert.equal(ago(new Date(Date.now() - 60e3).toISOString()), '1 minute ago');
  assert.equal(ago(threeHoursAgo), '3 hours ago');
  assert.equal(ago(new Date(Date.now() - 50 * 3600e3).toISOString()), '2 days ago');
  // No time from the relay: the sentence says what the relay said and nothing it did not.
  assert.equal(md(FAIL.offline('vm', null)), '**vm is not reachable.** The relay says vm is not connected. vm may be asleep, offline, or not running fleet-serve.');
});

// ── the loader, against a machine that cannot send its document ─────────────────────────────
// globalThis.crypto is node's WebCrypto, which is all uiDocument needs before it reaches storage.
const { uiDocument } = await import('../../web/relay/src/loader.js');
const fake = (answers) => ({
  asked: [],
  async request(method, p) {
    this.asked.push(`${method} ${p}`);
    const a = answers[p] || { status: 404, body: { text: 'not found' } };
    const bytes = Buffer.from(JSON.stringify(a.body ?? {}));
    return { status: a.status, bytes, text: () => bytes.toString(), json: () => a.body ?? null };
  },
});

test('the loader: a machine without the route is "needs a newer ghostfleet", and is asked nothing more', async () => {
  const t = fake({});
  await assert.rejects(uiDocument(t, { id: 'x', name: 'vm' }), (e) => e.code === 'too_old');
  assert.deepEqual(t.asked, ['GET /api/ui-doc']);
});

test('the loader: any other refusal is the machine\'s own, with its words', async () => {
  const t = fake({ '/api/ui-doc': { status: 503, body: { text: 'phone.css is missing — is the phone client built? (pnpm run build)' } } });
  await assert.rejects(uiDocument(t, { id: 'x', name: 'vm' }), (e) => e.code === 'ui_failed' && /phone\.css is missing/.test(e.info.text));
});

test('the loader: an answer that names no document fetches nothing', async () => {
  for (const hash of [undefined, '', 'ABC', 'a'.repeat(63), '../../etc/passwd']) {
    const t = fake({ '/api/ui-doc': { status: 200, body: { ok: true, hash } } });
    await assert.rejects(uiDocument(t, { id: 'x', name: 'vm' }), (e) => e.code === 'ui_failed', String(hash));
    assert.deepEqual(t.asked, ['GET /api/ui-doc'], String(hash));
  }
});

// ── the document a machine composes ─────────────────────────────────────────────────────────
const { uiDoc, UiDocError, HASH_RE } = await import('../../lib/relay/ui-doc.mjs');
function webTree(files) {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-doc-'));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(web, rel)), { recursive: true });
    fs.writeFileSync(path.join(web, rel), body);
  }
  return web;
}
const TPL = '<!doctype html><head><link rel="stylesheet" href="../fonts/f.css"><link rel="stylesheet" href="../app.css"></head><body><script src="a.js"></script></body>';

test('ui-doc: one document, its stylesheets, fonts and script inlined, named by its sha256', () => {
  const font = crypto.randomBytes(64);
  const web = webTree({ 'relay-ui/index.html': TPL, 'relay-ui/a.js': 'x = "</script>";',
    'fonts/f.css': '@font-face{src:url(./f.woff2) format("woff2")} .a{background:url("data:image/png;base64,AA==")}',
    'fonts/f.woff2': font, 'app.css': 'b { color: red } /* </style> */' });
  try {
    const d = uiDoc(web);
    const t = d.bytes.toString();
    assert.match(d.hash, HASH_RE);
    assert.equal(d.hash, crypto.createHash('sha256').update(d.bytes).digest('hex'));
    assert.equal(d.size, d.bytes.length);
    assert.doesNotMatch(t, /<link|<script src/, 'nothing is left to fetch');
    assert.ok(t.includes(`url(data:font/woff2;base64,${font.toString('base64')})`), 'the font is in the document');
    assert.ok(t.includes('url("data:image/png;base64,AA==")'), 'a data: URL is left as it was');
    assert.ok(t.includes('b { color: red }'));
    assert.equal((t.match(/<\/style>/g) || []).length, 2, 'a stylesheet cannot end its own element early');
    assert.equal((t.match(/<\/script>/g) || []).length, 1, 'nor can a script');
    // A changed font is a new document, with a new name.
    fs.writeFileSync(path.join(web, 'fonts/f.woff2'), crypto.randomBytes(65));
    assert.notEqual(uiDoc(web).hash, d.hash);
  } finally { fs.rmSync(web, { recursive: true, force: true }); }
});

test('ui-doc: nothing outside web/ is read into a document, and a missing file is named', () => {
  const out = webTree({ 'relay-ui/index.html': TPL.replace('../app.css', '../../secret.css'), 'relay-ui/a.js': '', 'fonts/f.css': '', 'app.css': '' });
  const font = webTree({ 'relay-ui/index.html': TPL, 'relay-ui/a.js': '', 'fonts/f.css': '@font-face{src:url(../../../k.woff2)}', 'app.css': '' });
  const kind = webTree({ 'relay-ui/index.html': TPL, 'relay-ui/a.js': '', 'fonts/f.css': '.a{background:url(x.html)}', 'fonts/x.html': 'x', 'app.css': '' });
  const gone = webTree({ 'relay-ui/index.html': TPL, 'relay-ui/a.js': '', 'fonts/f.css': '' });
  try {
    assert.throws(() => uiDoc(out), (e) => e instanceof UiDocError && /outside web/.test(e.message));
    assert.throws(() => uiDoc(font), (e) => e instanceof UiDocError && /outside web/.test(e.message));
    assert.throws(() => uiDoc(kind), (e) => e instanceof UiDocError && /not a font or an image/.test(e.message));
    assert.throws(() => uiDoc(gone), (e) => e instanceof UiDocError && /app\.css is missing/.test(e.message));
  } finally { for (const d of [out, font, kind, gone]) fs.rmSync(d, { recursive: true, force: true }); }
});

// ── the build: what the page may reach ──────────────────────────────────────────────────────
const { checkOrigins, policy, siteProblems } = await import('../../scripts/build-relay.mjs');

test('build: the relay origins are wss:// origins and nothing else', () => {
  const ok = (input, o = {}) => { const r = checkOrigins(input, o); assert.deepEqual(r.problems, [], input); return r.origins; };
  const refused = (input, o = {}) => assert.ok(checkOrigins(input, o).problems.length > 0, `refused: ${JSON.stringify(input)}`);
  assert.deepEqual(ok('wss://relay.example'), ['wss://relay.example']);
  assert.deepEqual(ok(' wss://relay.example  wss://b.relay.example:8443 '), ['wss://relay.example', 'wss://b.relay.example:8443']);
  for (const bad of ['', 'relay.example', 'ws://relay.example', 'https://relay.example', 'wss://relay.example/relay', 'wss://relay.example?x',
                     'wss://*.example', 'wss://user@relay.example', "wss://relay.example 'unsafe-inline'"]) refused(bad);
  // Plain ws:// is for a test on this machine, and only when asked for.
  refused('ws://127.0.0.1:8080');
  assert.deepEqual(ok('ws://127.0.0.1:8080 ws://localhost:9', { loopback: true }), ['ws://127.0.0.1:8080', 'ws://localhost:9']);
  refused('ws://relay.example', { loopback: true });
});

test('build: the policy runs no inline script and reaches only the relays it names', () => {
  const p = policy(['wss://relay.example'], ['sha256-abc=']);
  const d = Object.fromEntries(p.split(';').map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['script-src'], ["'self'"]);
  assert.deepEqual(d['connect-src'], ['wss://relay.example']);
  assert.deepEqual(d['style-src'], ["'self'", "'sha256-abc='"]);
  assert.deepEqual(d['frame-src'], ["'self'"]);
  assert.deepEqual(d['object-src'], ["'none'"]);
  assert.deepEqual(d['base-uri'], ["'none'"]);
  assert.ok(!/unsafe/.test(p), 'nothing unsafe');
});

test('build: a site missing its parts is refused, by name', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  try {
    const problems = siteProblems(out).join('\n');
    for (const part of ['index.html', 'app.js', 'frame.html', 'sw.js', 'CNAME']) assert.match(problems, new RegExp(part.replace('.', '\\.')));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('build: a manifest with a start_url is refused, and the source has none', () => {
  // Measured on iOS 26.5: Add to Home Screen takes the manifest's start_url over the tab's
  // address, and the address is how the first machine's link reaches the installed app.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  try {
    fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify({ name: 'ghostfleet', start_url: './' }));
    assert.match(siteProblems(out).join('\n'), /start_url/);
    fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify({ name: 'ghostfleet' }));
    assert.doesNotMatch(siteProblems(out).join('\n'), /start_url/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'relay', 'public', 'manifest.webmanifest'), 'utf8'));
  assert.ok(!('start_url' in src), 'web/relay/public/manifest.webmanifest has no start_url');
});

// ── the link: taken out of the address, marked when the page loaded with it ────────────────
// link.js reads the address when it is imported, as the page does on load; the globals it reads
// are set first, to a page opened from a QR.
test('link: the one the page loaded with is taken out of the address and marked as the launch', async () => {
  const code = 'ABCDEFGHIJKLMNOPQRSTUVWXYA';                  // 26 of base32; the last one's spare bits zero
  const hash = `#pair=${code}&v=1&r=relay.example%2Frelay&m=${'a'.repeat(22)}&k=${'B'.repeat(43)}&n=acme-api`;
  const replaced = [];
  const saved = { location: globalThis.location, history: globalThis.history, addEventListener: globalThis.addEventListener };
  globalThis.location = { hash, pathname: '/', search: '' };
  globalThis.history = { state: null, replaceState: (_s, _t, url) => { replaced.push(url); globalThis.location.hash = ''; } };
  globalThis.addEventListener = () => {};
  try {
    const { takeLink, linkHash, fromText, parse } = await import('../../web/relay/src/link.js');
    const L = takeLink();
    assert.equal(L.code, code);
    assert.equal(L.launch, true, 'the link the page loaded with is the launch link');
    assert.deepEqual(replaced, ['/'], 'and it left the address at once');
    assert.equal(takeLink(), null, 'taken once');
    // The landing gives the same link back to the address; it parses to the same parts.
    const again = parse(linkHash(L));
    for (const k of ['code', 'relay', 'machine', 'pin', 'name']) assert.equal(again[k], L[k], k);
    // Pasted: the whole address or its fragment, never a launch; anything else is no link.
    const pasted = fromText(`  https://connect.example/${linkHash(L)}\n`);
    assert.equal(pasted.code, code);
    assert.equal(pasted.launch, false);
    assert.equal(fromText(linkHash(L)).machine, L.machine);
    assert.equal(fromText('a note about something else'), null);
    assert.equal(fromText('https://connect.example/#pair=SHORT&v=1').bad, true);
  } finally { Object.assign(globalThis, saved); }
});

// ── the pilot relay's host is a build input, never a file ───────────────────────────────────
test('the bootstrap names no relay of its own: the origins come from the build', () => {
  const src = path.join(ROOT, 'web', 'relay');
  const all = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.join(d, e.name)); };
  walk(src);
  for (const f of all.filter((x) => /\.(js|html|css|webmanifest)$/.test(x))) {
    const t = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(t, /wss:\/\/(?!relay\.example)[a-z0-9.-]+/i, path.relative(ROOT, f));
  }
  assert.match(fs.readFileSync(path.join(src, 'index.html'), 'utf8'), /content="__RELAY_CSP__"/);
});
