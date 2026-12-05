// web/ui/marks.js — where an attached file stands in a message.
//
// The files of a message used to go after its words, as a list of paths, so "this one" and "the
// other one" had no place to point at. Attaching now puts a short marker, "[Image 1]", into the
// box where the caret is, and the message that leaves has that file's path in the marker's place:
// "[Image 1: /…/a1b2.jpg]". The number and the word are kept inside the reference so the chat can
// draw the person's own bubble back as the marker, never as a path.
//
// Framework-free, like drafts.js and outbox.js.
import { t } from './i18n.js';

// Every language's words, not only this one's: a message sent in one is read back in another.
const WORD = '(?:Image|Imagen|File|Archivo)';
const REF = new RegExp(`\\[(${WORD}) (\\d+): ([^\\]\\n]+)\\]`, 'g');
const MARK = new RegExp(`\\[${WORD} (\\d+)\\] ?`, 'g');
// The block earlier builds put under the words. Conversations still hold them.
const OLD = /\n*(?:Attached files? \(open (?:them|it) from (?:these paths|this path)\)|Archivos? adjuntos? \((?:ábrelos desde estas rutas|ábrelo desde esta ruta)\)):\n((?:- [^\n]+(?:\n|$))+)/;

export const markFor = (n, image) => `[${t(image ? 'sess.markImage' : 'sess.markFile', { num: n })}]`;
export const numberOf = (mark) => Number(/(\d+)\]$/.exec(mark || '')?.[1] || 0);

// The next number: past every file in the box and every marker still in its words, so a number is
// never given twice while a draft lives. Nothing is renumbered: that would rewrite typed words.
export function nextNumber(text, files) {
  const used = [...String(text).matchAll(MARK)].map(m => Number(m[1])).concat(files.map(f => numberOf(f.mark)));
  return Math.max(0, ...used) + 1;
}

// `mark` over the selection, spaced off the words around it. `caret` is just after it.
export function insertMark(text, start, end, mark) {
  const a = text.slice(0, start), z = text.slice(end);
  const left = a && !/\s$/.test(a) ? ' ' : '', right = /^\s/.test(z) ? '' : ' ';
  return { text: a + left + mark + right + z, caret: a.length + left.length + mark.length + 1 };
}

// Out of the words, with one of the spaces that came with it. `at` is where it stood.
export function removeMark(text, mark) {
  const i = mark ? text.indexOf(mark) : -1;
  if (i < 0) return { text, at: -1, len: 0 };
  const after = text[i + mark.length] === ' ' ? 1 : 0;
  const before = !after && text[i - 1] === ' ' ? 1 : 0;
  return { text: text.slice(0, i - before) + text.slice(i + mark.length + after), at: i - before, len: mark.length + after + before };
}

// A draft whose files a reload dropped has markers that stand for nothing.
export const stripMarks = (text) => String(text).replace(MARK, '').replace(/ +$/, '');

// The message as it leaves. Each file's path goes where its marker is; one whose marker the person
// deleted still goes, at the end; a file that did not upload takes its marker with it.
export function compose(text, files) {
  let out = String(text);
  const rest = [];
  const spots = [];
  for (const f of files) {
    const i = f.mark ? out.indexOf(f.mark) : -1;
    if (f.state !== 'ok') { if (i >= 0) out = removeMark(out, f.mark).text; continue; }
    const ref = `${f.mark.slice(0, -1)}: ${f.path}]`;
    if (i < 0) rest.push(ref);
    else spots.push([f.mark, ref]);
  }
  // After the removals, so no position is stale. A function, so a `$` in a path stays a `$`.
  for (const [mark, ref] of spots) out = out.replace(mark, () => ref);
  return [out.trim(), ...rest].filter(Boolean).join(' ');
}

// What the person's own bubble shows: the markers, never a path.
export function shownText(text) {
  const s = String(text || '').replace(REF, (_, w, n) => `[${w} ${n}]`);
  return s.replace(OLD, (_, list) => {
    const n = list.trim().split('\n').length;
    return ' ' + Array.from({ length: n }, (_x, i) => markFor(i + 1, true)).join(' ');
  }).trim();
}
export const refsIn = (text) => [...String(text || '').matchAll(REF)].map(m => ({ num: Number(m[2]), path: m[3] }));

// THE PICTURE BEHIND A PATH, for as long as this page lives. The server keeps the file for the
// agent and serves none of it back, so the only copy this device can draw is the one it picked.
const previews = new Map();
const KEEP = 40;
export function keepPreview(path, url) {
  previews.set(path, url);
  while (previews.size > KEEP) {
    const [old, u] = previews.entries().next().value;
    previews.delete(old); URL.revokeObjectURL(u);
  }
}
export const previewOf = (path) => previews.get(path) || null;
