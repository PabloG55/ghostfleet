#!/usr/bin/env node
// test/helpers/speech-check.mjs — which voice reads which sentence (lib/speech.mjs).
//
//     node test/helpers/speech-check.mjs     # one "name <US> want <US> got" row per check
//
// The Mac's voice is chosen PER SENTENCE because the owner writes English and Spanish in
// one message. So the table is in both directions: Spanish is detected AND English stays
// English — a detector that answered 'es' for everything would pass every Spanish row —
// and the ambiguous fragment keeps the language it was already in rather than flipping.
// Nothing here needs Kokoro: status() is checked against a directory that is missing and
// one whose files are sparse at the pinned sizes, and the plan is pure.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-check-'));
process.env.CLAUDE_FLEET_KOKORO_DIR = path.join(tmp, 'nowhere');
process.env.CLAUDE_FLEET_SPEECH_CACHE = path.join(tmp, 'cache');
delete process.env.CLAUDE_FLEET_KOKORO;
const S = await import(new URL('../../lib/speech.mjs', import.meta.url).href);

// ── 1. language, sentence by sentence ─────────────────────────────────────
for (const [what, text, want] of [
  ['plain English',            'The suite is green on both legs.',           'en'],
  ['plain Spanish',            'Listo, ya está desplegado en el servidor.',  'es'],
  ['Spanish with no accents',  'Tengo que revisar el PR antes de la demo',   'es'],
  ['a Spanish question',       '¿Quieres que lo mergee?',                    'es'],
  ['English with a code word', 'I pushed feat/retry-backoff and opened #42.', 'en'],
  ['English naming a Spanish word', 'The branch is called listo-final and it is merged.', 'en'],
]) is(`${what} reads as ${want}`, want, S.langOf(text));
is('a fragment with no vote keeps the language before it', 'es', S.langOf('OK.', 'es'));
is('...in either direction', 'en', S.langOf('acme-api #42.', 'en'));

// ── 2. the plan: sentences, and the voice each gets ───────────────────────
const mixed = 'The deploy finished. Ya está en staging. Next I will open the PR.';
const plan = S.plan(mixed);
is('a mixed message splits into its sentences', 3, plan.length);
is('...and each sentence gets its own voice', 'af_heart,ef_dora,af_heart', plan.map(p => p.voice).join(','));
is('...with the matching espeak language', 'en-us,es,en-us', plan.map(p => p.code).join(','));
is('an all-Spanish message is all ef_dora', 'ef_dora,ef_dora', S.plan('Listo. Ya está hecho y desplegado.').map(p => p.voice).join(','));
is('an all-English message is all af_heart', 'af_heart,af_heart', S.plan('Done. It is merged now.').map(p => p.voice).join(','));
is('a line break ends a sentence', 2, S.sentences('first item\nsecond item').length);
is('an abbreviation does not', 1, S.sentences('Use a flag, e.g. --dry-run, first.').length);
is('a decimal does not', 1, S.sentences('Version 1.2 shipped today.').length);
is('punctuation alone is not a sentence', 0, S.sentences(' … . ').length);
const long = S.sentences('word, '.repeat(120) + 'end.');
is('a very long sentence is cut at a comma', true, long.length > 1 && long.every(x => x.length <= 260));
is('...and nothing is lost in the cut', 'word, '.repeat(120) + 'end.', long.join(' '));
// The cache key is everything that changes the audio, and only that.
is('same words, same voice: same id', S.idFor('Hola.', S.VOICES.es), S.idFor('Hola.', S.VOICES.es));
is('same words, other voice: other id', false, S.idFor('Hola.', S.VOICES.es) === S.idFor('Hola.', { voice: 'em_alex', lang: 'es' }));
is('same words, other language: other id', false, S.idFor('Hola.', S.VOICES.es) === S.idFor('Hola.', { voice: 'ef_dora', lang: 'en-us' }));
is('an id is what the route accepts', true, S.validId(plan[0].id));
is('...and a path is not', false, S.validId('../../etc/passwd'));

// ── 3. optional: installed, missing, broken, or switched off ──────────────
// The model files are made at their PINNED sizes, sparse (truncate allocates nothing), so
// "installed" here is the real size rule and not an empty-file shortcut. Each state says
// the one command that fixes it — the phone shows `why` in a toast, and a toast that only
// says "no" is how nobody found out Kokoro existed.
const FIX = 'fleet-jarvis voice --kokoro --install';
is('no Kokoro dir: not ready', false, S.status().ready);
is('...and is "missing", not "broken"', 'missing', S.status().state);
is('...and it says where it looked, and the fix', true, /nowhere/.test(S.status().why) && S.status().why.includes(FIX));
const full = path.join(tmp, 'kokoro');
const P = S.pins();
const make = () => {
  fs.mkdirSync(path.join(full, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(full, 'kokoro-v1.0.onnx'), ''); fs.truncateSync(path.join(full, 'kokoro-v1.0.onnx'), P.model.size);
  fs.writeFileSync(path.join(full, 'voices-v1.0.bin'), ''); fs.truncateSync(path.join(full, 'voices-v1.0.bin'), P.voices.size);
  fs.writeFileSync(path.join(full, 'venv', 'bin', 'python'), '');
};
make();
process.env.CLAUDE_FLEET_KOKORO_DIR = full;
is('all three present at the pinned sizes: ready', true, S.status().ready);
is('...and "installed"', 'installed', S.status().state);
fs.rmSync(path.join(full, 'voices-v1.0.bin'));
is('one missing: not ready', false, S.status().ready);
is('...and "broken", since the rest is there', 'broken', S.status().state);
is('...and it names the one', true, /voices-v1\.0\.bin/.test(S.status().why) && !/kokoro-v1\.0\.onnx/.test(S.status().why));
// A download cut short under the final name is the failure a size catches, and the one a
// bare existence test (what this file checked before) called ready.
make(); fs.truncateSync(path.join(full, 'kokoro-v1.0.onnx'), 4096);
is('a short model: not ready', false, S.status().ready);
is('...broken, naming the model and the fix', true, S.status().state === 'broken' && /kokoro-v1\.0\.onnx/.test(S.status().why) && S.status().why.includes(FIX));
make();
process.env.CLAUDE_FLEET_KOKORO = 'off';
is('CLAUDE_FLEET_KOKORO=off wins over a complete install', false, S.status().ready);
is('...and is "off"', 'off', S.status().state);
delete process.env.CLAUDE_FLEET_KOKORO;
// An id nobody planned cannot make the daemon synthesise anything.
is('audio for an unplanned id is refused', null, S.audio('0'.repeat(32)));

// ── 4. a long reply is planned in chunks, and the next chunk must not cancel this one ──
// The phone plans chunk n+1 while chunk n plays. A plain plan supersedes the advance work of
// the last one (a tap on another message); a plan marked `append` is the same reply going on,
// so chunk n's unplayed sentences have to stay queued. The worker here never says ready, so
// the queue holds still while it is read; it exits a moment later and fails what is left.
const stub = path.join(tmp, 'never-ready.sh');
fs.writeFileSync(stub, '#!/bin/sh\nsleep 0.3\n'); fs.chmodSync(stub, 0o755);
process.env.CLAUDE_FLEET_KOKORO_PYTHON = stub;
const queued = () => (S.queuedIds ? S.queuedIds() : ['(no queuedIds)']).join(',');
const chunkA = S.plan('The first chunk has two sentences. This is the second of them.');
const chunkB = S.plan('And here the reply goes on. It ends here.');
S.prefetch(chunkA, null);
is('a plan queues its sentences', chunkA.map(x => x.id).join(','), queued());
S.prefetch(chunkB, null, { append: true });
is('...and the next chunk, appended, keeps them ahead of its own',
   chunkA.concat(chunkB).map(x => x.id).join(','), queued());
const other = S.plan('A different message entirely.');
S.prefetch(other, null);
is('a plan that is not appended supersedes what was queued', other.map(x => x.id).join(','), queued());

// ── 5. a reply is ONE plan, by id, and a stop names it ─────────────────────
// The phone plans every chunk of a reply at the first tap, each continuation naming the first
// chunk's plan. A continuation still on its way when another reply was tapped (or the reply was
// stopped) must not queue the dead reply behind the live one; and a stop that crosses the next
// reply's plan on the way must not cancel that one.
const ids = (p) => p.map(x => x.id).join(',');
// Asked of a speech.mjs from before plans had ids, these say what is missing, not crash.
const N = Object.fromEntries(['cancel', 'behindMs', 'workerThreads'].map(f => [f, typeof S[f] === 'function' ? S[f] : () => `no ${f}() in lib/speech.mjs`]));
const pA = S.prefetch(chunkA, null);
is('a plan has an id', true, /^[0-9a-f]{12}$/.test(String(pA)));
const pA2 = S.prefetch(chunkB, null, { append: true, plan: pA });
is('...a continuation naming it is appended to it', ids(chunkA.concat(chunkB)), queued());
is('...and answers the same plan', pA, pA2);
const replyB = S.plan('Another reply, tapped while the first was still being planned.');
const pB = S.prefetch(replyB, null);
const late = S.plan('The rest of the first reply, arriving late.');
is('a continuation of a plan another reply replaced answers no plan', '', S.prefetch(late, null, { append: true, plan: pA }));
is('...and queues nothing ahead of, or behind, the live reply', ids(replyB), queued());
is('a stop naming the replaced plan cancels nothing', false, N.cancel(pA));
is('...and the live reply keeps its queue', ids(replyB), queued());
is('a stop naming the live plan cancels it', true, N.cancel(pB));
is('...and nothing is left to make', '', queued());
is('...and a continuation of it after the stop is not made ahead', '', (S.prefetch(late, null, { append: true, plan: pB }), queued()));
const fetched = S.audio(late[0].id);
if (fetched) fetched.catch(() => {});     // the stub worker exits without making it
is('...but its sentences can still be fetched by id', true, !!fetched);
await new Promise(r => setTimeout(r, 800));
delete process.env.CLAUDE_FLEET_KOKORO_PYTHON;


// ── 6. when the first sentence may start: never before the rest can keep up ──
// behindMs answers how far synthesis would fall behind a playback that started now, in ms; the
// first sentence is held until it is 0 or less. Asked here about machines of known speed, with
// sentences of known length: `rtf` seconds to make a second of audio, `cps` characters a second.
const item = (n, i) => ({ id: `s${i}`, text: 'x'.repeat(n) });
const planOf = (lens, extra = 0) => { const items = lens.map(item); const chars = items.reduce((a, x) => a + x.text.length + 1, 0); return { items, chars, total: chars + extra }; };
const none = () => false;
const even = planOf([100, 100, 100, 100, 100, 100]);                 // six 10 s sentences at cps 10
is('a machine four times faster than the reply: no wait', true, N.behindMs(even, { rtf: 0.25, cps: 10 }, 0, none, null) <= 0);
// at rtf 1.5 (×1.15 margin = 1.725): the last sentence is the worst, 5 × 17.25 s to make against 50 s played
is('a machine slower than the reply: the wait that keeps the last sentence ahead', 36250, Math.round(N.behindMs(even, { rtf: 1.5, cps: 10 }, 0, none, null)));
is('...and none once every sentence is made (a reply played again)', true, N.behindMs(even, { rtf: 1.5, cps: 10 }, 0, () => true, null) <= 0);
// "Done." then a long sentence: half a second of audio cannot cover 10 s of it made at 0.5.
const shortFirst = planOf([5, 100]);
is('a short first sentence before a long one waits even on a fast machine', 5250, Math.round(N.behindMs(shortFirst, { rtf: 0.5, cps: 10 }, 0, none, null)));
is('...for the part of the one being made that is not done yet', 3250, Math.round(N.behindMs(shortFirst, { rtf: 0.5, cps: 10 }, 2000, none, { id: 's1', started: 0 })));
is('chunks not planned yet count against the start', true, N.behindMs(planOf([100, 100], 600), { rtf: 1.2, cps: 10 }, 0, none, null) > N.behindMs(planOf([100, 100]), { rtf: 1.2, cps: 10 }, 0, none, null));
is('a machine never measured does not hold', 0, N.behindMs(even, { rtf: 0, cps: 0 }, 0, none, null));

// ── 7. the worker's threads ────────────────────────────────────────────────
const cores = (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 4;
delete process.env.CLAUDE_FLEET_KOKORO_THREADS;
is('the worker gets half the cores, between 2 and 8', Math.max(2, Math.min(8, Math.floor(cores / 2))), N.workerThreads());
process.env.CLAUDE_FLEET_KOKORO_THREADS = '3';
is('...unless CLAUDE_FLEET_KOKORO_THREADS says', 3, N.workerThreads());
delete process.env.CLAUDE_FLEET_KOKORO_THREADS;

fs.rmSync(tmp, { recursive: true, force: true });
console.log(rows.join('\n'));
