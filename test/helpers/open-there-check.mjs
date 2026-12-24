#!/usr/bin/env node
// open-there-check — which file the paired machine sent may open here, and how (lib/open-there.mjs).
//
//     node test/helpers/open-there-check.mjs [root]     # "name <US> want <US> got" rows
//
// NO WINDOW IS EVER OPENED. Every ask runs with GHOSTFLEET_OPENER_FILE naming a stand-in opener that
// writes down what it was handed, and that file also says which machine this is, so the Mac, the login
// window, the Linux box and the WSL one are all asked about on whatever runs this.
//
// The two paired machines, the switch, the audit and the older peer are pair-tools-check's.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'open-there.'));
// Before the module is even loaded: a call that forgot to pass `env` still meets the stand-in.
const FACTS = path.join(T, 'machine.json');
process.env.GHOSTFLEET_OPENER_FILE = FACTS;
const O = await import(pathToFileURL(path.join(SRC, 'lib', 'open-there.mjs')));
const { storeFile } = await import(pathToFileURL(path.join(SRC, 'lib', 'attach.mjs')));

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── the stand-ins ───────────────────────────────────────────────────────────────────────
const LOG = path.join(T, 'ran'), MODE = path.join(T, 'mode'), ENVS = path.join(T, 'env');
const standIn = (name) => { const f = path.join(T, name);
  fs.writeFileSync(f, `#!/bin/sh
rec="${name}"; for a in "$@"; do rec="$rec [$a]"; done
printf '%s\\n' "$rec" >> '${LOG}'; env > '${ENVS}'
case "$(cat '${MODE}' 2>/dev/null)" in
  ${name}-fails) echo "${name}: no application knows how to open it" >&2; exit 1 ;;
  ${name}-hangs) exec sleep 30 ;;
  ${name}-slow) sleep 0.3 ;;
esac
`, { mode: 0o755 }); return f; };
const opener = standIn('opener'), marker = standIn('marker');
const MAC = { platform: 'darwin', signedIn: true, opener, marker, limit: 5000 };
const on = (facts, mode = '') => { fs.writeFileSync(FACTS, JSON.stringify(facts)); fs.writeFileSync(MODE, mode); fs.writeFileSync(LOG, ''); };
const ran = () => fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
const opens = () => ran().filter(l => l.startsWith('opener ')).length;

// ── files ───────────────────────────────────────────────────────────────────────────────
// A zip written by hand, because the ones that matter here are ones no zip tool would write.
function zip(parts, { lie = false, front = '' } = {}) {
  const local = [Buffer.from(front)], table = [];
  let at = front.length;
  for (const [name, body] of parts) {
    const raw = Buffer.from(body), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(lie ? 10 : raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(lie ? 10 : raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(h, n, data); table.push(c, n); at += 30 + n.length + data.length;
  }
  const t = Buffer.concat(table), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(parts.length, 8); e.writeUInt16LE(parts.length, 10); e.writeUInt32LE(t.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...local, t, e]);
}
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = { docx: ['wordprocessingml.document', 'word/document.xml'], xlsx: ['spreadsheetml.sheet', 'xl/workbook.xml'], pptx: ['presentationml.presentation', 'ppt/presentation.xml'] };
const types = (kind, more = '') => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/${MAIN[kind][1]}" ContentType="application/vnd.openxmlformats-officedocument.${MAIN[kind][0]}.main+xml"/>${more}</Types>`;
const relsPart = (...rs) => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rs.map(([type, to, ext], i) => `<Relationship Id="rId${i}" Type="${type.includes('/') ? type : `${REL}/${type}`}" Target="${to}"${ext ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const officeParts = (kind, { rels = [], extra = [], more = '' } = {}) => [['[Content_Types].xml', types(kind, more)],
  ['_rels/.rels', relsPart(['officeDocument', MAIN[kind][1]], ['http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'])],
  [MAIN[kind][1], '<x/>'], ['word/_rels/settings.xml.rels', relsPart(...rels)], ...extra];
const office = (kind, opt) => zip(officeParts(kind, opt));
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const GOOD = {
  pdf: Buffer.from('%PDF-1.7\n1 0 obj\n'), png, jpg, jpeg: jpg, gif: Buffer.from('GIF89a\x01\0\x01\0\x80\0\0', 'latin1'),
  webp: Buffer.from('RIFF\x10\0\0\0WEBPVP8 ....', 'latin1'), heic: Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'),
  txt: Buffer.from('Ma\u00f1ana: 3 < 4, and that is all\n'), csv: Buffer.from('item;total\ncaf\xe9;12,5\n', 'latin1'),
  docx: office('docx'), xlsx: office('xlsx'), pptx: office('pptx'),
};
const why = (name, buf) => O.typeRefused(`/x/${name}`, Buffer.from(buf), 'vm');

// ── what may open ───────────────────────────────────────────────────────────────────────
is('the list is the documents it was decided to be, and nothing else', 'csv docx gif heic jpeg jpg pdf png pptx txt webp xlsx', Object.keys(O.OPENS).sort().join(' '));
for (const [ext, buf] of Object.entries(GOOD)) is(`a real .${ext} may open`, '', why(`a.${ext}`, buf));
// The store keeps only a safe extension, and the opener picks the app by it: each must come through.
is('every type on the list is stored under the extension its app is picked by', Object.keys(GOOD).join(' '),
   Object.entries(GOOD).map(([ext, buf]) => path.extname(storeFile({ buf, name: `Q3 Report.v2.${ext.toUpperCase()}`, sock: 'cf-toolbox', session: 'w1', fleetDir: path.join(T, 'fleet') }).path || '').slice(1)).join(' '));
const NEVER = ['html', 'htm', 'svg', 'webloc', 'url', 'lnk', 'command', 'sh', 'app', 'dmg', 'pkg', 'desktop', 'scpt', 'workflow', 'js', 'py', 'jar', 'exe', 'zip', 'rtf', 'docm', 'xlsm', 'pptm', 'dotx', 'doc', 'xls', 'bin'];
is('nothing off the list opens, whatever is inside it', '', NEVER.filter(x => Object.values(GOOD).some(b => !/^vm does not open .*it opens pdf/.test(why(`a.${x}`, b)))).join(' '));
is('...nor a name that is a property every object has', true, /does not open/.test(why('a.constructor', GOOD.pdf)));
const SCRIPT = '#!/bin/sh\ntouch /tmp/x\n', PAGE = '\ufeff\n <!DOCTYPE html><script>1</script>';
is('a script renamed to any type on the list is refused', '', Object.keys(GOOD).filter(x => !/its contents are not that/.test(why(`a.${x}`, SCRIPT))).join(' '));
is('...and so is a web page', '', Object.keys(GOOD).filter(x => !/its contents are not that/.test(why(`a.${x}`, PAGE))).join(' '));
is('...and any of them renamed to another', '', Object.keys(GOOD).flatMap(x => Object.keys(GOOD).filter(y => x !== y && ![x, y].every(z => /^jpe?g$/.test(z)) && ![x, y].every(z => /^(txt|csv)$/.test(z)) && !why(`a.${x}`, GOOD[y])).map(y => `${y} as ${x}`)).join(', '));
for (const [what, body] of [['a shortcut file', '[InternetShortcut]\nURL=file:///x'], ['a launcher', '[Desktop Entry]\nExec=x'], ['rich text', '{\\rtf1 x}'], ['a drawing in PostScript', '%!PS-Adobe'], ['a program', '\x7fELF\x02\x01\x01\0\0\0']])
  is(`${what} named .txt is refused`, true, /its contents are not that/.test(why('a.txt', body)));

// ── Office files: what they carry, not what they are called ─────────────────────────────
const VBA = '<Override PartName="/word/notes.bin" ContentType="application/vnd.ms-office.vbaProject"/>';
is('a macro is refused by what the file declares, whatever its part is called', true, /a macro or a control/.test(why('a.docx', office('docx', { more: VBA, extra: [['word/notes.bin', 'x']] }))));
is('...and a macro document renamed to .docx', true, /a macro or a control/.test(why('a.docx', zip([['[Content_Types].xml', types('docx').replace(/application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\.main/, 'application/vnd.ms-word.document.macroEnabled.main')]]))));
is('...and an ActiveX control', true, /a macro or a control/.test(why('a.docx', office('docx', { extra: [['word/activeX/activeX1.bin', 'x']] }))));
const TPL = ['attachedTemplate', 'https://example.com/t.dotm', true];
is('a template attached from outside the file is refused', true, /a template from outside/.test(why('a.docx', office('docx', { rels: [TPL] }))));
is('...also with its type spelled in character references', true, /a template from outside/.test(why('a.docx', office('docx', { rels: [[`${REL}/attached&#x54;empl&#97;te`, 'https://example.com/t.dotm', true]] }))));
is('...while a link to a web page is fine', '', why('a.docx', office('docx', { rels: [['hyperlink', 'https://example.com/?a=1&amp;b=2', true]] })));
is('an embedded OLE object is refused', true, /another file embedded/.test(why('a.docx', office('docx', { rels: [['oleObject', '../o/1.bin']] }))));
is('...and an embedded package', true, /another file embedded/.test(why('a.pptx', office('pptx', { rels: [['package', '../o/1.xlsx']] }))));
is('...and one found only by the folder it is in', true, /another file embedded/.test(why('a.xlsx', office('xlsx', { extra: [['xl/embeddings/oleObject1.bin', 'x']] }))));
// 200 MB of spaces packs into 200 KB. What is checked may unpack to 8 MB in all, and the inflate stops there.
const BOMB = zip([['[Content_Types].xml', types('docx')], ['word/_rels/document.xml.rels', Buffer.alloc(200 * 1024 * 1024, 0x20)]], { lie: true });
const rss = process.memoryUsage().arrayBuffers;
is('a small file that unpacks to 200 MB is refused, whatever size it says it is', 'refused, from under 1 MB', `${/unpacks to more than can be checked/.test(why('a.docx', BOMB)) ? 'refused' : why('a.docx', BOMB) || 'opened'}, from ${BOMB.length < 1048576 ? 'under' : 'over'} 1 MB`);
is('...without the daemon ever holding what it unpacks to', true, process.memoryUsage().arrayBuffers - rss < 64 * 1024 * 1024);
is('...and so are many parts that only add up to too much', true, /unpacks to more than can be checked/.test(why('a.docx', zip([...officeParts('docx'), ...[1, 2, 3].map(i => [`word/_rels/p${i}.rels`, relsPart(['hyperlink', 'x'.repeat(3 * 1024 * 1024), true])])]))));
// The same template, written so that a reader of plain text does not see it: in UTF-16, behind a comment
// whose characters spell the tag this looks for; as an entity of a DTD; and in a declared UTF-7.
const spelled = Buffer.from('<relationships >').toString('utf16le');
for (const [how, part] of [['in UTF-16', Buffer.from(relsPart(TPL).replace('?>', `?><!--${spelled}-->`), 'utf16le')],
                           ['through a DTD', relsPart([`${REL}/&t;`, 'https://example.com/t.dotm', true]).replace('?>', '?><!DOCTYPE r [<!ENTITY t "attachedTemplate">]>')],
                           ['in UTF-7', relsPart([`${REL}/+AGE-ttachedTemplate`, 'https://example.com/t.dotm', true]).replace('UTF-8', 'UTF-7')]])
  is(`a part written ${how} is refused, not guessed at`, 'it is an Office file that could not be read to check it', why('a.docx', office('docx', { extra: [['word/_rels/x.rels', part]] })));
is('...and a zip with the same name in it twice', true, /its contents are not that/.test(why('a.docx', zip([...officeParts('docx'), ['[content_types].XML', types('docx')]]))));
is('...and one with something else in front of it or behind it', 'no no', [zip(officeParts('docx'), { front: SCRIPT }), Buffer.concat([GOOD.docx, Buffer.from(SCRIPT)])].map(b => (why('a.docx', b) ? 'no' : 'opens')).join(' '));

// ── opening ─────────────────────────────────────────────────────────────────────────────
let n = 0;
const put = (ext = 'pdf', buf = GOOD[ext]) => { const f = path.join(T, `${++n}.${ext}`); fs.writeFileSync(f, buf); return f; };
const ask = (file, from, more = {}) => O.openStored({ file, from: ['laptop', from], here: 'vm', env: { ...process.env, SECRET_TOKEN: 'x', CLAUDE_FLEET_DIR: '/live' }, ...more });
on(MAC);
let f = put();
let r = await ask(f, 'plain');
is('on a Mac somebody is signed in at, it is opened', { opened: true }, r);
is('...marked as downloaded first, then handed to the opener, in the background, and nothing else', true,
   ran().length === 2 && new RegExp(`^marker \\[-w\\] \\[com\\.apple\\.quarantine\\] \\[0081;[0-9a-f]+;ghostfleet;\\] \\[${f}\\]$`).test(ran()[0]) && ran()[1] === `opener [-g] [${f}]`);
const got = fs.readFileSync(ENVS, 'utf8').split('\n').map(l => l.split('=')[0]).filter(Boolean);
is('...and the app is not given the daemon\'s environment', '', got.filter(k => !['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING'].includes(k)).join(' '));
on(MAC);
r = await ask(put('html', PAGE), 'page');
is('a type that is refused reaches neither', 'false 0', `${r.opened} ${ran().length}`);
const link = path.join(T, 'link.pdf'); fs.symlinkSync(f, link);
is('a link where the copy should be is not followed', 'false 0', `${(await ask(link, 'link')).opened} ${ran().length}`);

for (const [what, facts, re] of [
  ['a Mac at its login window', { ...MAC, signedIn: false }, /^nobody is signed in at vm's screen/],
  ['a Linux machine with no desktop', { ...MAC, platform: 'linux' }, /^vm has no screen/],
  ['a Linux machine with a desktop', { ...MAC, platform: 'linux', desktop: true }, /^vm runs Linux, .*taking the screen/],
  ['Windows through WSL', { ...MAC, platform: 'linux', wsl: true, desktop: true }, /^vm is Windows .*taking the screen/],
  ['a machine that is none of these', { ...MAC, platform: 'freebsd' }, /does not know how to open/]]) {
  on(facts);
  r = await ask(put(), what);
  is(`${what} says so, and nothing is tried`, 'false true 0', `${r.opened} ${re.test(r.why)} ${ran().length}`);
}
fs.writeFileSync(FACTS, 'not json'); fs.writeFileSync(LOG, '');
is('a stand-in that cannot be read is no opener at all, never the real one', 'false 0', `${(await ask(put(), 'broken')).opened} ${ran().length}`);
is('a desktop is found where systemd was told of it, when the service was not', 'true true false false', [
  await O.testing.hasDesktop({ WAYLAND_DISPLAY: 'wayland-0' }, async () => ({ ok: false, out: '' })),
  await O.testing.hasDesktop({}, async () => ({ ok: true, out: 'HOME=/x\nDISPLAY=:0\n' })),
  await O.testing.hasDesktop({}, async () => ({ ok: true, out: 'HOME=/x\nDISPLAY=\nXDG_VTNR=1\n' })),
  await O.testing.hasDesktop({}, async () => ({ ok: false, out: '' }))].join(' '));

on(MAC, 'marker-fails');
r = await ask(put(), 'unmarked');
is('a copy that cannot be marked as downloaded is not opened, and says so', 'false true 0', `${r.opened} ${/could not be marked as downloaded/.test(r.why)} ${opens()}`);

// ── one window for one file, and only a confirmed open counts ───────────────────────────
on(MAC);
let t = 1e12;
const at = { now: () => t };
await ask(put(), 'twice', at); t += 60e3;
r = await ask(put(), 'twice', at);
is('the same file sent again a minute later is not opened twice', 'false true 1', `${r.opened} ${/already opened on vm 60 s ago/.test(r.why)} ${opens()}`);
is('...while another session\'s, or other bytes, are', 'true true 3', `${(await ask(put(), 'someone else', at)).opened} ${(await ask(put('pdf', '%PDF-1.4 another'), 'twice', at)).opened} ${opens()}`);
t += O.AGAIN_MS;
is('...and the same one is, ten minutes on', 'true 4', `${(await ask(put(), 'twice', at)).opened} ${opens()}`);
for (const [what, facts, mode, re] of [
  ['the opener refused', MAC, 'opener-fails', /opener refused it \(opener: no application knows/],
  ['the opener never answered', { ...MAC, limit: 300 }, 'opener-hangs', /gave no answer in 0\.3 s, so whether it opened is not known/],
  ['nobody was signed in for', { ...MAC, signedIn: false }, '', /nobody is signed in/],
  ['could not be marked', MAC, 'marker-fails', /could not be marked/]]) {
  on(facts, mode);
  r = await ask(put(), `retry ${what}`);
  const first = `${r.opened} ${re.test(r.why)}`;
  on(MAC);
  is(`one ${what} says so, and is tried again on the next send`, 'false true, then true 1', `${first}, then ${(await ask(put(), `retry ${what}`)).opened} ${opens()}`);
}
on(MAC, 'opener-slow');
const both = await Promise.all([ask(put(), 'at once'), ask(put(), 'at once'), ask(put(), 'at once')]);
is('three at the same moment open one window', '1 opened, 1 call', `${both.filter(x => x.opened).length} opened, ${opens()} call`);
on(MAC, 'opener-fails');
const none = await Promise.all([ask(put(), 'at once, failing'), ask(put(), 'at once, failing')]);
is('...and two at once whose opener refuses both hear the refusal, never "already opened"', 2, none.filter(x => /opener refused it/.test(x.why)).length);

fs.rmSync(T, { recursive: true, force: true });
console.log(rows.join('\n'));
