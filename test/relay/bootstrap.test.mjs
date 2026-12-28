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
const { FAIL, W, ago, TABLES, setLanguage, language } = await import('../../web/relay/src/words.js');
const { LIMITS } = await import('../../web/relay/src/loader.js');

// ── §11, word for word, in both languages ───────────────────────────────────────────────────
// The table is parsed out of docs/relay.md, so a change to either side is a red row here: the
// words are the design (words.js says why), and a paraphrase on the phone is a second design.
// Three columns: the row's name (English, the key), what the phone says in English, in Spanish.
function table() {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'relay.md'), 'utf8');
  const at = doc.indexOf('## 11. Failure modes, in the words the person sees');
  assert.ok(at >= 0, 'relay.md has §11');
  const rows = new Map();
  for (const line of doc.slice(at).split('\n').slice(0, 40)) {
    const m = line.match(/^\| (.+?) \| (.+) \| (.+) \|$/);
    if (m && !/^-+$/.test(m[1]) && m[1] !== 'what happened') rows.set(m[1], { en: m[2], es: m[3] });
    if (line.startsWith('The relay\'s own answers')) break;
  }
  return rows;
}
// What the phone draws, written back as the table writes it: the bold sentence, then the rest.
const md = (f) => `**${f.title}** ${f.text}`;
const threeHoursAgo = new Date(Date.now() - 3 * 3600e3).toISOString();
const SAYS = {
  en: { then: 'Then the stored answer:', or: 'Or', never: 'Never twice.', today: ', as today.', addr: 'The address, then' },
  es: { then: 'Luego la respuesta guardada:', or: 'O bien:', never: 'Nunca dos veces.', today: ', como siempre.', addr: 'La dirección, y luego' },
};

for (const lang of ['en', 'es']) {
  test(`§11 (${lang}): every phone row the bootstrap says is the table's, word for word`, () => {
    setLanguage(lang);
    try {
      const rows = table();
      const x = SAYS[lang];
      const said = {
        'the machine is not connected to the relay': md(FAIL.offline('vm', threeHoursAgo)),
        'the relay cannot be reached': md(FAIL.relay_down('vm')),
        'the machine that answered does not hold the pinned key': md(FAIL.wrong_key('vm')),
        'the machine does not know this phone': md(FAIL.forgotten('vm')),
        'the QR\'s code was used or has expired': md(FAIL.code_spent('vm')),
        'the passkey step was left until the QR\'s five minutes were over': md(FAIL.pair_timeout('vm')),
        'the relay refused because of a limit': md(FAIL.busy('vm')),
        'the machine used up its monthly transfer': md(FAIL.allowance('vm')),
        'the app\'s storage on this phone was cleared': md(FAIL.none('vm')),
        'the machine\'s ghostfleet is too old for this app': md(FAIL.too_old('vm')),
        [`vm's page has been handed over for ${LIMITS.late / 1000} seconds and has not said a word`]: W.late('vm'),
        '15 minutes without a request': `${W.unlock('Face ID')}${x.today.replace(/^, /, ', ')}`,
        // The bridge's rows (2c): the page asks on the frame's behalf, and these are its sheets.
        'the connection dropped after a change was sent and before its answer came':
          `${md(FAIL.checking('vm'))} ${x.then} ${md(FAIL.ran_once('vm'))} ${x.or} ${md(FAIL.not_run('vm'))} ${x.never}`,
        'the same, but the machine cannot tell: it started again, or no longer holds that far back': md(FAIL.unsure('vm')),
        'a machine\'s page opened a ninth stream': md(FAIL.streams('vm')),
        'a stream sent 1 MB more than the page read': md(FAIL.slow('vm')),
        'a destructive verb, when the tap on vm\'s page does not carry over to the bootstrap': `${W.confirmWhy('vm', 'Face ID')} **${W.confirm('Face ID')}**`,
        'vm\'s page asked to open a link': `**${W.openLink.title}** ${W.openLink.why('vm')} ${x.addr} ${W.openLink.go}${lang === 'es' ? ' o ' : ' or '}${W.cancel}.`,
      };
      for (const [row, words] of Object.entries(said)) {
        assert.ok(rows.has(row), `§11 still has the row "${row}"`);
        assert.equal(words, rows.get(row)[lang], `${lang}: ${row}`);
      }
      // Every phone row is the bootstrap's now: a row added to §11 is a red here until it is said.
      const left = [...rows.keys()].filter((r) => !(r in said));
      assert.deepEqual(left, []);
    } finally { setLanguage(null); }
  });
}

test('words: a phone set to es-* is spoken to in Spanish, every other in English (the client\'s own rule)', () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [tag, want] of [['es', 'es'], ['es-MX', 'es'], ['es_EC', 'es'], ['en-US', 'en'], ['pt-BR', 'en'], ['', 'en'], ['esperanto', 'en']]) {
      Object.defineProperty(globalThis, 'navigator', { value: { language: tag, userAgent: '' }, configurable: true });
      assert.equal(language(), want, tag);
    }
  } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; }
});

// ── what the person must never read ─────────────────────────────────────────────────────────
// The audit's list of words that belong to the person who runs the machine, not the one who owns
// it (a command, a port, a protocol, the thing in the middle). Every string the page can say, in
// both languages, is walked: a new line that names one is red here before a phone shows it.
const NEVER = [/terminal/i, /command/i, /\bport\b/i, /localhost/i, /\bsession/i, /worktree/i, /tmux/i, /socket/i, /token/i,
  /fleet profile/i, /\bhost\b/i, /\bserver/i, /daemon/i, /\bWSL\b/, /ubuntu/i, /linux/i, /\broot\b/i, /node\.?js/i, /https/i,
  /tailnet/i, /\bserve\b/i, /funnel/i, /\benrol/i, /redirect url/i, /\brelay/i, /quota/i, /\b[57][hd]\b/, /hibernat/i,
  /fleet-serve/i, /passkey/i, /llave de acceso/i, /\bstream/i, /\bmachine/i, /servidor/i, /comando/i, /puerto/i, /sesión/i, /\bm[áa]quina/i];
function strings(node, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (typeof node === 'function') {
    const probes = [['vm', threeHoursAgo], ['vm', 'Face ID'], ['vm', 'acme.example'], ['vm']];
    for (const a of probes) { try { strings(node(...a), out); } catch { /* wrong arity for this probe */ } }
  } else if (node && typeof node === 'object') for (const v of Object.values(node)) strings(v, out);
  return out;
}
for (const lang of ['en', 'es']) {
  test(`words (${lang}): no line names a command, a port or a technical word`, () => {
    setLanguage(lang);
    try {
      const all = strings({ F: TABLES[lang].FAIL, W: TABLES[lang].W });
      assert.ok(all.length > 80, `walked the page's words (${all.length})`);
      const hits = [];
      for (const s of all) for (const re of NEVER) if (re.test(s)) hits.push(`${re}: ${s}`);
      assert.deepEqual(hits, []);
    } finally { setLanguage(null); }
  });
}

test('§11: "last connected" counts as the table does, in both languages', () => {
  assert.equal(ago(new Date(Date.now() - 20e3).toISOString()), 'a moment ago');
  assert.equal(ago(new Date(Date.now() - 60e3).toISOString()), '1 minute ago');
  assert.equal(ago(threeHoursAgo), '3 hours ago');
  assert.equal(ago(new Date(Date.now() - 50 * 3600e3).toISOString()), '2 days ago');
  // No time from the relay: the sentence says what it was told and nothing it was not.
  assert.equal(md(FAIL.offline('vm', null)), '**vm isn\'t answering.** It may be asleep, off or offline.');
  setLanguage('es');
  try {
    assert.equal(ago(new Date(Date.now() - 20e3).toISOString()), 'hace un momento');
    assert.equal(ago(new Date(Date.now() - 60e3).toISOString()), 'hace 1 minuto');
    assert.equal(ago(threeHoursAgo), 'hace 3 horas');
    assert.equal(ago(new Date(Date.now() - 50 * 3600e3).toISOString()), 'hace 2 días');
    assert.equal(md(FAIL.offline('vm', null)), '**vm no responde.** Puede estar dormida, apagada o sin internet.');
  } finally { setLanguage(null); }
});

// ── the loader, against a machine that cannot send its document ─────────────────────────────
// globalThis.crypto is node's WebCrypto, which is all uiDocument needs before it reaches storage.
const { uiDocument, docBytes, PART, DOC_MAX } = await import('../../web/relay/src/loader.js');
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

// The document crosses in parts (relay.md §10: the relay closes a phone's stream with more than a
// megabyte queued for it, and the whole client is two). `serve` answers ranges the way fleet-serve's
// route does; `bend` changes one answer, so each refusal below is one wrong part and nothing else.
const ranged = (doc, bend = (a) => a) => ({
  asked: [],
  async request(method, p, { headers = {} } = {}) {
    this.asked.push(headers.range);
    const m = /^bytes=(\d+)-(\d+)$/.exec(headers.range || '');
    const a = Number(m[1]), b = Math.min(Number(m[2]), doc.length - 1);
    return bend({ status: 206, headers: { 'content-range': `bytes ${a}-${b}/${doc.length}` }, bytes: doc.subarray(a, b + 1), json: () => null }, a);
  },
});

test('the loader: the document is asked for in parts no larger than PART, in order, and put back together', async () => {
  const doc = crypto.randomBytes(PART * 2 + 1234);
  const t = ranged(doc);
  assert.ok(Buffer.from(await docBytes(t, 'h')).equals(doc));
  assert.deepEqual(t.asked, [`bytes=0-${PART - 1}`, `bytes=${PART}-${2 * PART - 1}`, `bytes=${2 * PART}-${3 * PART - 1}`]);
  // A document of exactly one part is one request, not one and an empty second.
  const one = ranged(doc.subarray(0, PART));
  assert.equal((await docBytes(one, 'h')).length, PART);
  assert.equal(one.asked.length, 1);
});

test('the loader: a machine from before parts sends its document whole, and that is taken as it is', async () => {
  const doc = Buffer.from('<!doctype html><title>small</title>');
  const t = ranged(doc, (r) => ({ ...r, status: 200, headers: {}, bytes: doc }));
  assert.ok(Buffer.from(await docBytes(t, 'h')).equals(doc));
  assert.equal(t.asked.length, 1);
});

test('the loader: a part that is not the one asked for is refused, and nothing after it is asked', async () => {
  const doc = crypto.randomBytes(PART + 10);
  const bends = {
    'a later offset': (r, a) => (a ? { ...r, headers: { 'content-range': `bytes ${a + 1}-${doc.length - 1}/${doc.length}` }, bytes: doc.subarray(a + 1) } : r),
    'fewer bytes than its range': (r, a) => (a ? { ...r, bytes: r.bytes.subarray(1) } : r),
    'no range at all': (r, a) => (a ? { ...r, headers: {} } : r),
    'the whole document after the first part': (r, a) => (a ? { ...r, status: 200, headers: {}, bytes: doc } : r),
    // Every part right but the size, so the cap is the only thing that can refuse it.
    'a size past DOC_MAX': (r, a) => { const b = Math.min(a + PART - 1, DOC_MAX); return { ...r, headers: { 'content-range': `bytes ${a}-${b}/${DOC_MAX + 1}` }, bytes: Buffer.alloc(b - a + 1) }; },
    'a size that changes partway': (r, a) => (a ? r : { ...r, headers: { 'content-range': `bytes 0-${PART - 1}/${doc.length + 10}` } }),
    'a range past its own size': (r, a) => (a ? r : { ...r, headers: { 'content-range': `bytes 0-${PART - 1}/${PART - 1}` } }),
  };
  for (const [what, bend] of Object.entries(bends)) {
    const t = ranged(doc, bend);
    await assert.rejects(docBytes(t, 'h'), (e) => e.code === 'ui_failed', what);
    assert.ok(t.asked.length <= 2, what);
  }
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
// A shell shaped like web/index.html: the installed app's icon and manifest, two stylesheets (one
// with a font beside it), and one module, whose graph reaches a dynamic import in a subfolder.
const SHELL = '<!doctype html><html><head><link rel="icon" href="icon.png">\n<link rel="manifest" href="app.webmanifest">\n' +
  '<link rel="stylesheet" href="fonts/f.css"><link rel="stylesheet" href="app.css"></head>' +
  '<body><div id="app"></div><script type="module" src="phone.js"></script></body></html>';
const CLIENT = {
  'index.html': SHELL,
  'phone.js': 'import { x } from "./api.js";\nconst late = () => import("./ui/late.js");\nexport { x, late };',
  'api.js': 'export const x = "</script><script>alert(1)</script>";',
  'ui/late.js': 'import "../api.js";\nexport default 1;',
  'app.css': 'b { color: red } /* </style> */',
};
const imported = (t) => JSON.parse(t.match(/<script type="importmap">([^<]*)<\/script>/)[1]).imports;
const moduleText = (url) => Buffer.from(url.replace(/^data:text\/javascript;base64,/, ''), 'base64').toString('utf8');

test('ui-doc: the phone client as one document: stylesheets and fonts inlined, its modules as an import map, named by its sha256', () => {
  const font = crypto.randomBytes(64);
  const web = webTree({ ...CLIENT, 'fonts/f.css': '@font-face{src:url(./f.woff2) format("woff2")} .a{background:url("data:image/png;base64,AA==")}',
    'fonts/f.woff2': font });
  try {
    const d = uiDoc(web);
    const t = d.bytes.toString();
    assert.match(d.hash, HASH_RE);
    assert.equal(d.hash, crypto.createHash('sha256').update(d.bytes).digest('hex'));
    assert.equal(d.size, d.bytes.length);
    assert.doesNotMatch(t, /<link|<script[^>]*\bsrc=/, 'nothing is left to fetch');
    assert.doesNotMatch(t, /icon\.png|webmanifest/, "the installed app's icon and manifest are the bootstrap's, and are dropped");
    assert.ok(t.includes(`url(data:font/woff2;base64,${font.toString('base64')})`), 'the font is in the document');
    assert.ok(t.includes('url("data:image/png;base64,AA==")'), 'a data: URL is left as it was');
    assert.ok(t.includes('b { color: red }'));
    assert.equal((t.match(/<\/style>/g) || []).length, 2, 'a stylesheet cannot end its own element early');
    assert.equal((t.match(/<\/script>/g) || []).length, 2, 'the import map and the one module that starts it; a module\'s own text cannot end either');
    assert.match(t, /<script type="module">import "gf\/phone\.js";<\/script>/);
    // Every module the client reaches, by a bare name, and each relative specifier renamed to one.
    const map = imported(t);
    assert.deepEqual(Object.keys(map).sort(), ['gf/api.js', 'gf/phone.js', 'gf/ui/late.js']);
    assert.deepEqual([...d.modules].sort(), Object.keys(map).sort());
    assert.match(moduleText(map['gf/phone.js']), /from "gf\/api\.js"/);
    assert.match(moduleText(map['gf/phone.js']), /import\("gf\/ui\/late\.js"\)/);
    assert.match(moduleText(map['gf/ui/late.js']), /^import "gf\/api\.js";/);
    assert.equal(moduleText(map['gf/api.js']), CLIENT['api.js'], "a module's bytes are the ones the client ships, less its specifiers");
    // A changed font, or a changed module, is a new document with a new name.
    fs.writeFileSync(path.join(web, 'fonts/f.woff2'), crypto.randomBytes(65));
    const d2 = uiDoc(web);
    assert.notEqual(d2.hash, d.hash);
    fs.writeFileSync(path.join(web, 'ui/late.js'), 'import "../api.js";\nexport default 2;');
    assert.notEqual(uiDoc(web).hash, d2.hash);
  } finally { fs.rmSync(web, { recursive: true, force: true }); }
});

test('ui-doc: nothing outside web/ is read into a document, nothing is left to fetch, and a missing file is named', () => {
  const css = { 'fonts/f.css': '' };
  const cases = [
    ['a stylesheet outside web/', { ...CLIENT, ...css, 'index.html': SHELL.replace('href="app.css"', 'href="../secret.css"') }, /outside web/],
    ['a font outside web/', { ...CLIENT, 'fonts/f.css': '@font-face{src:url(../../../k.woff2)}' }, /outside web/],
    ['a stylesheet naming a page', { ...CLIENT, 'fonts/f.css': '.a{background:url(x.html)}', 'fonts/x.html': 'x' }, /not a font or an image/],
    ['a missing stylesheet', { ...CLIENT, ...css, 'app.css': undefined }, /app\.css is missing/],
    ['an import outside web/', { ...CLIENT, ...css, 'ui/late.js': 'import "../../../etc/x.js";' }, /outside web/],
    ['a module not built', { ...CLIENT, ...css, 'api.js': undefined }, /api\.js is missing — is the phone client built/],
    ['the shell naming something else to fetch', { ...CLIENT, ...css, 'index.html': SHELL.replace('<div id="app">', '<img src="logo.png"><div id="app">') }, /still names something to fetch/],
    ['a shell with no module', { ...CLIENT, ...css, 'index.html': SHELL.replace(/<script[^]*<\/script>/, '') }, /names no module to run/],
  ];
  for (const [what, files, why] of cases) {
    const web = webTree(Object.fromEntries(Object.entries(files).filter(([, v]) => v !== undefined)));
    try { assert.throws(() => uiDoc(web), (e) => e instanceof UiDocError && why.test(e.message), what); }
    finally { fs.rmSync(web, { recursive: true, force: true }); }
  }
});

test('ui-doc: the client this checkout ships composes, and every module it names is a file under web/', (t) => {
  const web = path.join(ROOT, 'web');
  if (!fs.existsSync(path.join(web, 'phone.js'))) return t.skip('web/phone.js is not built (node scripts/build-client.mjs)');
  const d = uiDoc(web);
  assert.match(d.hash, HASH_RE);
  assert.ok(d.modules.includes('gf/phone.js') && d.modules.includes('gf/api.js'), d.modules.join(' '));
  for (const m of d.modules) assert.ok(fs.existsSync(path.join(web, m.slice(3))), m);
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

// ── the ping: one timer a session, and what it takes for silence ────────────────────────────
// The page's own Tunnel on a socket and a clock of this file's: a beat happens when the test says.
// What the machine does with a ping is link.test.mjs's and serve.test.mjs's; what the person sees
// is relay-boot-check's.
const { Tunnel, PING_EVERY } = await import('../../lib/relay/tunnel.mjs');
const R = await import('../../lib/relay/records.mjs');
async function bench(f) {
  const was = { set: globalThis.setInterval, clear: globalThis.clearInterval, doc: Object.getOwnPropertyDescriptor(globalThis, 'document') };
  const timers = new Map();
  let id = 0;
  globalThis.setInterval = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
  globalThis.clearInterval = (x) => { timers.delete(x); };
  const page = { visibilityState: 'visible' };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const plain = { seal: async (u) => u, open: async (u) => u };
  const open = (rest = {}) => {
    const ws = Object.assign(new EventTarget(), { bufferedAmount: 0, sent: [], send(u) { const h = R.decodeRecord(u).header; if (h.n !== R.TOOK) this.sent.push(h); }, close() {} });
    const tun = new Tunnel(ws, plain, rest, { machine: 'm' });
    const says = async (h) => { ws.dispatchEvent(Object.assign(new Event('message'), { data: R.encodeRecord(h) })); await settle(); };
    return { ws, tun, says, pings: () => ws.sent.filter((h) => h.t === 'ping').length };
  };
  const beat = async (n = 1) => { for (let i = 0; i < n; i++) { for (const t of [...timers.values()]) t.fn(); await settle(); } };
  try { await f({ open, beat, timers, page, settle }); }
  finally {
    globalThis.setInterval = was.set; globalThis.clearInterval = was.clear;
    if (was.doc) Object.defineProperty(globalThis, 'document', was.doc); else delete globalThis.document;
  }
}

test('the ping: one timer a session, every 15 seconds, and it goes when the session does', () => bench(async ({ open, beat, timers, settle }) => {
  const a = open();
  assert.deepEqual([...timers.values()].map((t) => t.ms), [15000]);
  assert.equal(PING_EVERY, 15000, 'relay.md §5.4\'s number');
  for (let i = 1; i <= 6; i++) { await beat(); assert.equal(a.pings(), i); await a.says({ t: 'pong', n: a.ws.sent.at(-1).n }); }
  assert.equal(a.tun.closed, null, 'answered, it goes on');
  assert.equal(a.tun.inbox.length, 0, 'an answer to the timer is kept for nobody');
  a.tun.close();
  assert.equal(timers.size, 0);
  // Ended by what was already waiting, before anyone held the tunnel.
  const b = open({ backlog: [{ m: 'text', bin: false }] });
  assert.equal(b.tun.closed.code, 'protocol');
  const c = open({ closed: { code: 1006 } });
  await settle();
  assert.equal(c.tun.closed.code, 'closed');
  assert.equal(timers.size, 0, 'none left behind');
}));

test('the ping: three with nothing heard since end the session as a close, and anything heard starts the count again', () => bench(async ({ open, beat, timers }) => {
  const a = open();
  await beat(3);
  assert.equal(a.tun.closed, null);
  await a.says({ t: 'data', id: 'r1', end: false });              // not a pong: a record of any kind is the machine
  await beat(3);
  assert.equal(a.tun.closed, null, 'counted from the last thing heard');
  await beat();
  assert.deepEqual(a.tun.closed, { code: 'closed', reason: 'silent' }, 'the machine\'s own silence is `closed` too: nothing new to say on screen');
  assert.equal(a.pings(), 6);
  assert.equal(timers.size, 0);
}));

test('the ping: a photo still going out is not silence; one that stopped moving is', () => bench(async ({ open, beat }) => {
  const a = open();
  for (let left = 8e6; left > 0; left -= 1e6) { a.ws.bufferedAmount = left; await beat(); }
  assert.equal(a.tun.closed, null, 'eight beats with nothing heard, and bytes leaving at each');
  const b = open();
  b.ws.bufferedAmount = 8e6;
  await beat(4);
  assert.equal(b.tun.closed?.code, 'closed');
}));

test('the ping: a page behind another sends none, and the time it spends there is not counted', () => bench(async ({ open, beat, page }) => {
  const a = open();
  await beat(2);
  page.visibilityState = 'hidden';
  await beat(10);
  assert.equal(a.pings(), 2);
  assert.equal(a.tun.closed, null);
  page.visibilityState = 'visible';
  await beat(3);
  assert.equal(a.pings(), 5, 'in front again, it goes on');
  assert.equal(a.tun.closed, null, 'and has its three again');
}));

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
