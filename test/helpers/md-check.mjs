#!/usr/bin/env node
// test/helpers/md-check.mjs — the markdown a bubble renders, and the text it must not lose.
//
//     node test/helpers/md-check.mjs         # one "name <US> want <US> got" row per check
//
// "the messages are not in nice .md format, they have the ****" — turn() set the bubble
// with textContent, so every assistant turn on the phone was its own source. web/md.js is
// the renderer; parse() is pure and returns blocks, which is what lets this file test it
// in node with no DOM at all, the same split grid.js has.
//
// THE SURVIVAL SECTION IS FIRST, AND THAT IS THE POINT. A renderer is trivially "correct"
// about markup: `return ''` has no asterisks in it, and so does a parser that drops every
// run it does not understand. Every case here therefore asserts the WORDS are still there
// before it asserts the marks are gone, and the words chosen are the ones this app's
// messages are actually made of — identifiers, counts, PR numbers. It is the same trap the
// speech filter has, and it caught a vacuous row here yesterday.
//
// The third section is the one that is easy not to think of: the things that LOOK like
// markup and must be left alone. `DATABASE_URL` is not italic, `2*3*4` is not emphasis,
// and nothing inside a code span or a fence is anything but text.

import fs from 'node:fs';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const md = await import(new URL('../../web/md.js', import.meta.url).href);
const text = (src) => md.plain(md.parse(src));
const kinds = (src) => md.parse(src).map(b => b.t + (b.t === 'list' && b.ordered ? ':ol' : '')).join(',');

// A real assistant turn, with every part of the subset in it at once.
const TURN = [
  '## What changed',
  '',
  'Rebased onto **main** and pushed. The helper only retried on `5xx`; the spec wants',
  '429 with `Retry-After` honoured too. See [the design](https://x.test/docs/mobile.md).',
  '',
  '- **bold** item, and `fleet_send` with DATABASE_URL kept whole',
  '- a *stressed* word, and 2*3*4 which is not emphasis',
  '',
  '1. first',
  '2. second',
  '',
  '```bash',
  "git log --oneline -5 | grep -E 'a long pattern' --color=never",
  '```',
  '',
  'Suite green: 1885 passed / 0 failed.',
].join('\n');

// ── 1. the text survives ──────────────────────────────────────────────────
{
  const out = text(TURN);
  for (const w of ['What changed', 'Rebased onto', 'main', '5xx', 'Retry-After', 'the design',
                   'bold item', 'fleet_send', 'DATABASE_URL', 'stressed', '2*3*4',
                   'first', 'second', 'git log --oneline -5', '--color=never', '1885 passed', '0 failed']) {
    is(`the turn keeps "${w}"`, true, out.includes(w));
  }
  // ...and keeps them in order, so a renderer that emitted the right words in the wrong
  // places would not pass either.
  is('...in the order they were written', true,
     out.indexOf('What changed') < out.indexOf('Rebased') && out.indexOf('first') < out.indexOf('1885 passed'));
}

// ── 2. the markup is gone ─────────────────────────────────────────────────
{
  const out = text(TURN);
  is('no bold marks are left', '', (out.match(/\*\*/g) || []).join(''));
  is('no backticks are left', '', (out.match(/`/g) || []).join(''));
  is('no heading marks are left', '', (out.match(/^#{1,6}\s/gm) || []).join(''));
  is('no bullet marks are left', '', (out.match(/^[-*+]\s/gm) || []).join(''));
  is('no numbered-list marks are left', '', (out.match(/^\d+[.)]\s/gm) || []).join(''));
  is('no link brackets are left', '', (out.match(/\]\(https/g) || []).join(''));
  is('the URL itself is not read out as text', false, out.includes('x.test/docs'));
}

// ── 3. the blocks are the blocks ──────────────────────────────────────────
is('the turn parses into its blocks', 'heading,para,list,list:ol,code,para', kinds(TURN));
is('a bare line is one paragraph', 'para', kinds('just a sentence.'));
// NULL-SAFE, all through this section. A parser that returned nothing would throw here,
// the helper would die, and every survival row above it would be lost with it — a crash
// prints no rows at all, which is why run.sh puts a floor under the count. The floor
// catches it either way; being null-safe makes it say WHICH promise broke.
is('a heading knows its level', 3, (md.parse('### three')[0] || {}).level);
is('a fence keeps its language', 'bash', (md.parse('```bash\nx\n```')[0] || {}).lang);
is('an unterminated fence still ends', 'code', kinds('```\nnever closed'));
is('a list gathers its items', 3, ((md.parse('- a\n- b\n- c')[0] || {}).items || []).length);
is('...and an ordered one is ordered', true, (md.parse('1. a\n2. b')[0] || {}).ordered);
is('...and a bulleted one is not', false, (md.parse('- a\n- b')[0] || {}).ordered);
// Soft line breaks inside a paragraph are kept: an agent lays its turn out in lines and
// the bubble has always been pre-wrap, so joining them would reflow somebody's work.
is('a paragraph keeps its own line breaks', 'one\ntwo', text('one\ntwo'));

// ── 4. what only LOOKS like markup ────────────────────────────────────────
// The whole reason `_` is not emphasis here, and the reason `*` needs a word boundary.
for (const [what, src, keep] of [
  ['an env var',        'Set DATABASE_URL before you run it.',        'DATABASE_URL'],
  ['a snake_case name', 'fleet_send takes a prompt.',                 'fleet_send'],
  ['a key prefix',      'It holds sk_live_ and sk_test_ keys.',       'sk_live_ and sk_test_'],
  ['a wire field',      'The cursor is next_before.',                 'next_before'],
  ['arithmetic',        'That is 2*3*4 in total.',                    '2*3*4'],
  ['a glob',            'find . -name a*b*c -print',                  'a*b*c'],
  ['intraword stars',   'PR**#1171** was the one.',                   'PR**#1171**'],
  ['unpaired stars',    'trailing ** stars **',                       '** stars **'],
]) is(`${what} is left alone ("${keep}")`, true, text(src).includes(keep));
// Nothing inside code is markup, at either scale.
is('a code span keeps its own asterisks', 'a *span* here', text('a `*span*` here'));
is('a fence keeps its markdown as text', '**not bold**', text('```\n**not bold**\n```'));
is('...and a fence is one block, not its lines', 'code', kinds('```\n- not a bullet\n# not a heading\n```'));

// ── 5. a link is the one attribute this renderer writes ───────────────────
// So it is the one place a transcript could reach something other than text.
is('https is a link', 'https://x.test/a', md.safeHref('https://x.test/a'));
is('http is a link', 'http://x.test/a', md.safeHref('http://x.test/a'));
is('javascript: is not', null, md.safeHref('javascript:alert(1)'));
is('data: is not', null, md.safeHref('data:text/html,<script>x</script>'));
is('a relative path is not', null, md.safeHref('/local/path'));
is('a protocol-relative one is not', null, md.safeHref('//evil.test/x'));
is('an empty one is not', null, md.safeHref(''));
// ...and a link this file refuses is still something somebody wrote, so it stays as words
// rather than vanishing — the survival rule, applied to the case where rendering is denied.
is('a refused link survives as its own text', true,
   text('[bad](javascript:alert(1)) here').includes('[bad](javascript:alert(1))'));
is('...and a good one becomes a link node', 'link',
   (md.inline('[x](https://x.test/a)')[0] || {}).t);
is('...carrying the href it was given', 'https://x.test/a',
   (md.inline('[x](https://x.test/a)')[0] || {}).href);

// ── 6. inline shapes ──────────────────────────────────────────────────────
const tags = (s) => md.inline(s).map(n => n.t).join(',');
is('bold is bold', 'bold', tags('**x**'));
is('italic is italic', 'em', tags('*x*'));
is('code is code', 'code', tags('`x`'));
is('...and bold wins over italic on **', 'bold', tags('**x**'));
is('a run of prose is one text node', 'text', tags('just words'));
is('mixed inline keeps its order', 'text,bold,text,code,text', tags('a **b** c `d` e'));
is('empty in, nothing out', 0, md.inline('').length);
is('null in, nothing out', 0, md.parse(null).length);

// ── 6. tables: the real shape, every word, and nothing that only looks like one ──
// A table used to be shown as its own source — a wall of pipes that wrapped mid-row. The
// survival rows come first again: a parser that dropped every row would have no pipes in
// its output either.
{
  const T = [
    'Results:',
    '',
    '| Case | Status | Retry-After | Why |',
    '|:--|--:|:-:|---|',
    '| `429-date` | 429 | `Wed, 21 Oct 2026` | see [spec](https://docs.acme-api.test/retry) |',
    '| `4xx-no-retry` | 404 | — | **fail at once** |',
    '| short row | 200 |',
    '',
    'after the table',
  ].join('\n');
  const b = md.parse(T);
  const tb = b.find(x => x.t === 'table') || { head: [], rows: [], align: [] };
  for (const w of ['Case', 'Retry-After', '429-date', 'Wed, 21 Oct 2026', 'spec', 'fail at once', '4xx-no-retry', 'short row', 'after the table']) {
    is(`a table keeps "${w}"`, true, text(T).includes(w));
  }
  is('a table is one block between its paragraphs', 'para,table,para', kinds(T));
  is('...with its header row', 4, tb.head.length);
  is('...and every body row', 3, tb.rows.length);
  is('...each padded to the header\'s width', '4,4,4', tb.rows.map(r => r.length).join(','));
  is('...with the alignment the delimiter row asked for', 'left,right,center,', tb.align.join(','));
  is('a cell is inline markdown: code stays code', 'code', ((tb.rows[0] || [])[0] || [{}])[0].t);
  is('...a link stays a link', true, ((tb.rows[0] || [])[3] || []).some(k => k.t === 'link'));
  is('...and bold stays bold', 'bold', ((tb.rows[1] || [])[3] || [{}])[0].t);
  is('no pipe survives into the words', false, /\|/.test(text(T).replace(/\t/g, '')));
  // THINGS THAT LOOK LIKE A TABLE AND ARE NOT. A pipe in a sentence is a shell pipeline,
  // and it is the delimiter row that makes a table — without one, the pipe is the point.
  is('a pipeline in a sentence is not a table', 'para', kinds('run ps aux | grep node | head'));
  is('...and keeps its pipes', 'run ps aux | grep node | head', text('run ps aux | grep node | head'));
  is('a header with no delimiter row is not a table', 'para', kinds('| a | b |\n| c | d |'));
  is('a delimiter row of the wrong width is not a table', 'para', kinds('| a | b |\n|---|---|---|'));
  is('a pipe inside a code span does not split the cell', '`a | b`,c', md.cells('| `a | b` | c |').join(','));
  is('...nor an escaped one', 'a | b,c', md.cells('| a \\| b | c |').join(','));
  is('outer pipes are optional', 'a,b', md.cells('a | b').join(','));
  is('a fenced table is code, not a table', 'code', kinds('```\n| a | b |\n|---|---|\n```'));
  is('a paragraph stops where a table starts', 'para,table', kinds('intro line\n| a | b |\n|---|---|\n| 1 | 2 |'));
  // The width rule md.js and the stylesheet share: three columns or fewer fit, more scroll.
  is('a narrow table is fitted, a wide one scrolls', '3', String(md.FIT_COLS));
}

// ── 7. the renderer and the read-aloud stay independent ───────────────────
// They are complementary — rendered for the eye, stripped for the ear — and neither may be
// built on the other's output. If speakable() (web/ui/speakable.js) ever spoke md.js's plain
// text it would inherit its decisions, and a rendering fix would silently change what the
// assistant SAYS.
const read = (rel) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
// COMMENTS STRIPPED FIRST. This file's subject explains at length why it does not use
// innerHTML, so a naive grep for the word finds the explanation and calls the code guilty
// — pwa-check has the mirror of this scar, where an assertion matched api.js's comment
// about not storing the token and passed while proving nothing. Only real code counts.
const code = (src) => src.replace(/^\s*\/\/.*$/gm, '');
const MD_SRC = code(read('web/md.js'));
const SPEAK_SRC = read('web/ui/speakable.js');
const UI_SRC = code(read('web/ui/ui.jsx'));
const SESSION_SRC = code(read('web/ui/session.jsx'));
is('md.js imports nothing at all', '', (MD_SRC.match(/^import .*/gm) || []).join(';'));
is('...and never assigns innerHTML', '', (MD_SRC.match(/innerHTML/g) || []).join(''));
is('...and reaches the document only through create* calls that cannot carry markup', '',
   (MD_SRC.match(/doc\.[a-zA-Z]+/g) || [])
     .filter(c => !/createTextNode|createElement|createDocumentFragment/.test(c)).join(','));
// The read-aloud filter is markdown-aware too, and it must go on doing its own stripping
// from the SOURCE. One built on the other's output would mean a rendering change silently
// altering what the assistant says out loud.
const SPEAKABLE = (SPEAK_SRC.match(/export function speakable[\s\S]*?\n\}/) || [''])[0];
is('speakable() exists to be checked', true, SPEAKABLE.length > 100);
is('...and imports nothing, the renderer least of all', '', (code(SPEAK_SRC).match(/^import .*/gm) || []).join(';'));
is('...and does not call the renderer', '', (SPEAKABLE.match(/\bmd\.[a-z]+/gi) || []).join(','));
is('...and still names fenced code itself', true, /```\[\\s\\S\]\*\?```/.test(SPEAKABLE) && /code: 'Code omitted\.'/.test(SPEAK_SRC));
// A bubble is md.js's NODES, appended — never a string of markup. Both apps draw a message
// through web/ui's <Markdown>, so that one component is the whole of the rule.
const MARKDOWN = (UI_SRC.match(/export function Markdown\([\s\S]*?\n\}/) || [''])[0];
is('web/ui renders a message through md.js', true, /import \{ render as renderMd \} from '\.\.\/md\.js'/.test(UI_SRC) && /renderMd\(/.test(MARKDOWN));
is('...appending its nodes, never markup', '', (MARKDOWN.match(/innerHTML|dangerouslySetInnerHTML/g) || []).join(','));
is('...and the session screen draws its bubbles with it', true, /<Markdown text=\{m\.text\} \/>/.test(SESSION_SRC));
const GHOSTS_SRC = code(read('web/ui/ghosts.jsx'));
is('...and so does the ghosts screen', true,
   /import \{[^}]*\bMarkdown\b[^}]*\} from '\.\/ui\.jsx'/.test(GHOSTS_SRC) && /<Markdown text=\{text\} \/>/.test(GHOSTS_SRC));

// ── 8. the link a ghost hands its owner, as the node it becomes ───────────
// A ghost links the record or the conversation it found (lib/ghosts-model.mjs, How you talk), so
// the anchor md.js builds is now something the owner is MEANT to tap: it has to open beside the
// app, a new tab on a desk and the browser on an installed phone, and never navigate the app away
// from itself, and the page it opens gets neither the app as its opener nor its address. The
// scheme rows above test safeHref alone; these test the node, which is what a tap reaches.
{
  const el = (tag) => ({ tag, attrs: {}, kids: [], className: '',
    setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(n) { this.kids.push(n); return n; } });
  const doc = { createElement: el, createDocumentFragment: () => el('#frag'), createTextNode: (text) => ({ tag: '#text', text }) };
  const all = (n, out = []) => { out.push(n); for (const k of n.kids || []) all(k, out); return out; };
  const words = (n) => n.tag === '#text' ? n.text : (n.kids || []).map(words).join('');
  const anchors = (src) => all(md.toDom(md.parse(src), doc)).filter(n => n.tag === 'a');
  const [a] = anchors('Two messages need you: [the email from the venue](https://mail.example.com/thread/42).');
  is('a ghost\'s link to what it found is one anchor', 1, anchors('see [the email from the venue](https://mail.example.com/thread/42)').length);
  is('...to the address it was given, under its plain words', ['https://mail.example.com/thread/42', 'the email from the venue'],
     [a?.attrs.href, a ? words(a) : null]);
  is('...opening outside the app, in a new tab or the browser', '_blank', a?.attrs.target);
  is('...with no opener and no referrer for the page it opens', 'noopener noreferrer', a?.attrs.rel);
  const bad = anchors('[x](javascript:alert(1)) [y](data:text/html,hi) [z](file:///etc/hosts)');
  is('[x](javascript:…), data: and file: are not anchors', 0, bad.length);
  const kept = words(md.toDom(md.parse('[x](javascript:alert(1)) here'), doc));
  is('...and stay as the words somebody wrote', true, kept.includes('[x](javascript:alert(1))'));
}

console.log(rows.join('\n'));
