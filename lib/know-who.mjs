// WHO KNOWS WHAT, and the look before a lead asks the owner (docs/MEMORY.md, "Who knows what").
//
// THE FAILURE this exists for: a lead told the owner, for days, that something was waiting on him
// that another project of his had already recorded as done, and asked him for something another
// project already knew he had. The memory held both. Nothing looked, because the recall answers the
// owner's words, and the owner was not the one asking: the lead was, in its last message.
//
// So the lead's own asks are searched, before they reach him:
//   detectAsks   the lines of a message that ask the owner something or say something waits on
//                him: a question, or a line under or holding "pending on you", "de tu lado"...
//   who          for each, what the memory holds: the rows the recall would show (one scan for
//                every ask, lib/know-recall.mjs `search`), the rows it may not show counted by
//                project, and the projects whose line on the map names the thing
//   lookFirst    the Stop and AskUserQuestion check: once per turn, once per question, and only
//                for evidence it has not already shown. A failure says nothing; it never blocks.
//
// NO MODEL CALL, and no new store: the map is what each project already said about itself
// (`describe`, `knows`), read through the same lens as every row, and the evidence is the log.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as K from './know.mjs';
import { search, picker, reader as eventReader, withheldBy, terms, quoter, normalized, occurs } from './know-recall.mjs';

export const MAX_ASKS = 10;
// Ten words of each ask: ten asks of ten words is what one scan reads well inside the hook's second
// on a log of 34k events (docs/MEMORY.md has the numbers). The LONGEST ten, in the order said: how
// often the log says a word is only known after the scan, and length is the cheapest guess at it.
// Measured on a real list item, its first ten words were the setting (where, for whom, which
// screen) and the two that named the thing came eleventh and fourteenth.
const ASK_TERMS = 10;
// A NAME: an all-caps word of two to six letters as the ask wrote it (a standard, a team, a tool).
// It, and a proper name (below), go in first: short, so length alone would drop them, and the word
// most likely to be the whole of what a record in another language shares with the ask. Measured:
// a vendor's name, in an ask of nineteen words, was the one that reached the map, and it came 14th
// by length.
const NAMES = /(?<![\p{L}\p{N}])[A-Z][A-Z0-9]{1,5}(?![\p{L}\p{N}])/gu;
// Not inside quotation marks: a quoted name is an example or a label the ask mentions ("a line
// like 'X done'"), and on real messages it was the example, not the subject, that matched.
const namesOf = (s) => new Set((String(s).replace(/"[^"]{0,200}"|“[^”]{0,200}”|«[^»]{0,200}»/g, ' ').match(NAMES) || []).map(w => w.toLowerCase()));
// A PROPER NAME, as the ask wrote it: a capital inside a sentence, after a lower-case word, a
// digit or a comma (a product, a vendor, a place). What a word at the start of a sentence or an item
// looks like says nothing, since every one of them is capitalised.
const PROPER = /(?<=[\p{Ll}\p{N},;)]\s)\p{Lu}[\p{L}\p{N}]+/gu;
const propersOf = (s) => {
  const bare = String(s).replace(/"[^"]{0,200}"|“[^”]{0,200}”|«[^»]{0,200}»/g, ' ');
  return new Set([...namesOf(bare), ...(bare.match(PROPER) || []).flatMap(w => terms(w).map(x => x.t))]);
};
const longest = (T, q = '') => {
  if (T.length <= ASK_TERMS) return T;
  const N = propersOf(q);
  const keep = new Set([...T].sort((a, b) => (N.has(b.t) - N.has(a.t)) || (b.t.length - a.t.length)).slice(0, ASK_TERMS));
  return T.filter(x => keep.has(x));
};
export const REASON_CAP = 1500;
const ROWS = 3;
const ROWS_CAP = 900;
const ASK_TEXT = 160;

// ── the asks in a message ────────────────────────────────────────────────────
// Read FLAT, whitespace folded to one space, because that is the only form the log keeps a lead's
// last message in (turn.end `said`): a detector that leaned on line breaks would be measured on
// one text and run on another. So a message is cut where markdown and prose cut it with the line
// breaks gone: before a list marker, and at a sentence end.
const flat = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// What a question mark or a phrase inside does not make an ask: code, a link, a quotation.
const bareOf = (s) => s.replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/"[^"]{0,200}"|“[^”]{0,200}”|«[^»]{0,200}»/g, ' ');
const plain = (s) => s.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '').replace(/\*\*|__|`|^#+\s*/g, '').trim();
// Owner-directed: what waits on HIM, not what is pending in general (a PR pending its checks).
// English and Spanish, matched against the folded text (no accents, lower case).
const PENDING = new RegExp([
  String.raw`\b(?:pending|waiting|waits|blocked|stuck)\s+(?:on|for)\s+(?:you|your)\b`,
  String.raw`\bneeds?\s+(?:you|your)\b`, String.raw`\bi\s+need\s+(?:you|your)\b`,
  String.raw`\byour\s+(?:call|decision|go|go-ahead|ok|okay|approval|answer|input|sign-?off|choice|turn|side)\b`,
  String.raw`\bup\s+to\s+you\b`, String.raw`\bonly\s+you\s+can\b`, String.raw`\bfor\s+you\s+to\b`,
  String.raw`\byou(?:'ll|\s+will)?\s+(?:need|have)\s+to\b`, String.raw`\bon\s+your\s+(?:side|end)\b`,
  String.raw`\bopen\s+(?:asks?|questions?)\b`, String.raw`\buntil\s+you\s+(?:say|tell|decide|confirm|answer|reply|give)\b`,
  String.raw`\bneed-you\b`,
  String.raw`\bpendientes?\s+(?:de\s+tu\s+(?:lado|parte)|tuyos?|de\s+ti|para\s+ti|contigo)\b`,
  String.raw`\bde\s+tu\s+(?:lado|parte)\b`, String.raw`\bnecesito\s+(?:que|tu|de\s+ti)\b`, String.raw`\bte\s+necesito\b`,
  String.raw`\bnecesitas\b`, String.raw`\bte\s+tocan?\b`, String.raw`\btienes\s+que\b`, String.raw`\btendrias\s+que\b`,
  String.raw`\bfaltan?\s+(?:tu|tus)\b`, String.raw`\bdependen?\s+de\s+ti\b`,
  String.raw`\bespera(?:ndo|n)?\s+(?:tu|tus|que\s+me|a\s+que\s+me)\b`,
  String.raw`\bhasta\s+que\s+me\s+(?:digas|des|confirmes|avises|respondas)\b`,
  String.raw`\bluz\s+verde\b`, String.raw`\bvisto\s+bueno\b`, String.raw`\btu\s+(?:ok|go|decision|respuesta|aprobacion|confirmacion)\b`,
  String.raw`\bsolo\s+tu\s+puedes\b`, String.raw`\bcuando\s+puedas\b`,
].join('|'));
// A heading that opens a list of what waits on the owner, with no "you" in it: the WHOLE heading.
// "Pendiente de ver:" is the lead's own list, measured on real messages; "Pendiente:" is the owner's.
const PENDING_HEAD = /^(?:pending|pendientes?|open asks?|asks?|waiting on (?:you|the owner)|needs? you|for you|para ti|lo tuyo)\s*:?$/;
// "Nothing needs you", "no necesito nada de ti": the phrase, said in the negative. And said of
// what he will be handed later ("lo que vas a recibir: … las decisiones que te tocan"), which
// describes a report, measured on a real message, and asks him nothing yet.
const NEG = /\b(?:no|not|nothing|none|nobody|nada|ningun|ninguna|ninguno|nadie|vas a recibir|te va a llegar|you(?:'ll| will) (?:get|receive))\b/;
// The FORM of an ask, not its subject: taken out of the words the memory is searched for, or
// "espera tu aprobación" finds every row where somebody waited for an approval.
const ASK_FORM = new RegExp(String.raw`(?:${PENDING.source})|\b(?:aprobacion|confirmacion|respuesta|decision|decisiones|approval|answer|go-ahead|sign-?off|quedo\s+atento|me\s+avisas|avisame|dime|let\s+me\s+know|tell\s+me)\b`, 'g');
// The ask with its form blanked out, character for character, so the words around keep their accents.
export function topicOf(s) {
  const chars = [...String(s ?? '')];
  let f = '';
  const at = [];
  chars.forEach((c, i) => { const x = fold(c); for (let k = 0; k < x.length; k++) at.push(i); f += x; });
  const cut = new Uint8Array(chars.length);
  for (const m of f.matchAll(ASK_FORM)) for (let k = m.index; k < m.index + m[0].length; k++) cut[at[k]] = 1;
  return chars.map((c, i) => (cut[i] ? ' ' : c)).join('').replace(/\s+/g, ' ').trim();
}

// ── a task is not a question ────────────────────────────────────────────────
// An ask can tell the owner to DO something that only he can do: test the installer on his PC,
// create the signing certificates, scan the QR, add the secret. The memory cannot do it for him,
// and a project's line on the map that names the same thing says only that the project holds
// something on the subject. Measured live: a status reply listing twelve asks was stopped on two
// of them, both actions for the owner, through one word each ("Windows") on a line about the
// owner's devices; the look found nothing that changed either. But a recorded row CAN bear on a
// task: in the replay that this check was built on, two of the three messages behind its first miss
// stopped on a task-shaped item ("sign X, and do Y before Z") whose Y another project had recorded
// as done the day before, in rows only its lead may read, and those stops were the whole point.
// Dropping tasks loses both. So a task keeps its rows and loses the map, unless it states or doubts
// a fact (below), which is a question the map may answer.
//   The verb starts the ask (after a "subject:" for the forms no other reading shares), followed by
// what an object or a place starts with. Spanish says the same thing three ways: an infinitive
// ("Probar el instalador…"), the imperative ("Abre la app…"), which for most verbs is spelled as
// the third person ("sigue en hold" reads both ways, so only verbs that rarely open a status line
// are listed, and never after a "subject:"), and an obligation ("tienes que…").
const OBJ_EN = 'the|a|an|your|my|our|it|them|this|that|these|those|each|every|both|all|one|two|some|any|on|in|to|off|up|out|away|with|from|into|again|yourself|him|her';
const OBJ_ES = 'el|la|los|las|un|una|unos|unas|en|tu|tus|al|del|de|con|que|lo|le|les|mi|mis|su|sus|esto|eso|ese|esa|este|esta|esos|esas|estos|estas|ambos|todo|todos|todas|cada|otra|otro|por|desde|mismo';
const DO_EN = 'test|try|create|add|scan|install|reinstall|uninstall|open|reopen|sign|enroll|run|set|turn|tap|press|click|upload|download|paste|copy|buy|pay|register|rotate|renew|log|update|enable|disable|restart|reboot|swipe|delete|remove|invite|accept|connect|pair|generate|configure|put|send|email|text|book|schedule|submit|fill|plug|unplug|charge|make|get|grab|move|rename|reset|activate|link|unlink|share|post|print|attach|replace|order|cancel|contact|message|forward|clear|wipe|apply|redeem|claim|file|bring|take|visit|join|save|export|import|record|write|drag|drop|type|enter';
const DO_ES = 'prueba|crea|abre|instala|firma|escanea|agrega|anade|sube|descarga|ejecuta|presiona|pulsa|aprieta|inicia|borra|elimina|activa|desactiva|conecta|empareja|configura|pon|haz|compra|paga|registra|renueva|llama|manda|mandame|envia|enviame|escribe|llena|rellena|copia|pega|reinicia|acepta|invita|genera|enchufa|desenchufa|reemplaza|cancela|contacta|reenvia|reclama|visita|unete|exporta|importa|graba|agenda|reserva|desliza|cierrala|abrela|instalala|pruebalo|pruebala';
// The infinitive with a clitic or two after it (hacerlo, mandarselo), and never a word the list
// below says is a noun or an adjective that ends the same way.
const INF = String.raw`[a-zñ]{2,}(?:ar|er|ir)(?:(?:me|te|se|lo|la|le|los|las|les|nos)){0,2}`;
const NOT_INF = /^(?:lugar|hogar|mar|bar|par|dolar|altar|azucar|militar|familiar|particular|similar|popular|regular|celular|titular|escolar|solar|polar|auxiliar|mujer|ayer|alquiler|taller|cancer|laser|poster|primer|placer|poder|deber|ser|server|docker|router|user|player|manager|builder|folder|trigger|timer|tracker|helper|viewer|reader|writer|worker|owner|container|provider|render|filter|buffer|layer|cluster|launcher|finder|sticker|computer|error|other|after|never|over|under|order|power|number|member|super|answer|matter|letter|chapter|paper|water|later|banner|header|footer|marker|hover|star|car)$/;
const TASK_LEAD = new RegExp(String.raw`^(?:[^:]{1,60}:\s+)?(?:(?:${DO_EN})\s+(?:${OBJ_EN})\b|(${INF})\s+(?:${OBJ_ES})\b)|^(?:${DO_ES})\s+(?:${OBJ_ES})\b`);
const OBLIGE = new RegExp(String.raw`\b(?:you(?:'ll|\s+will)?\s+(?:need|have)\s+to|you\s+(?:must|should)|only\s+you\s+can|tienes\s+que|tendrias\s+que|necesitas|te\s+toca|debes|solo\s+tu\s+puedes)\s+(?:(?:lo|la|los|las|le|les|se|me|te|also|still|first|then|tambien|primero)\s+)?(\w+)`);
// What only he can DECIDE is not a task: his yes, his pick, his answer. The memory may hold that he
// already gave it, which is how this check began.
const DECIDES = /\b(?:decide|decidir|decidas|decides|choose|pick|elegir|elige|elijas|escoger|approve|aprobar|aprueba|apruebes|confirm|confirmar|confirma|confirmes|answer|reply|responder|responde|respondas|contestar|contesta|tell|decir|dime|digas|say|ok|okay|go-ahead|sign-?off|visto bueno|luz verde|listo|merge|mergear|call|choice|decision|decisiones|respuesta|aprobacion|confirmacion|permiso|permission|yes|si o no|orden)\b/;
// A FACT the ask states or doubts, which the memory may hold the other side of: "since you don't
// have one", "if you haven't already", "ya que no tienes cuenta", "si aún no existe".
const PREMISE = /\b(?:since|because|given\s+that|unless|if\s+(?:you|there|it|we|not)|you\s+(?:don't|do\s+not|haven't|have\s+not|never|no\s+longer|already)|there\s+(?:is|are)\s+no|not\s+yet|ya\s+que|porque|puesto\s+que|dado\s+que|como\s+no|a\s+menos\s+que|salvo\s+que|si\s+(?:no|ya|aun|todavia)|no\s+(?:tienes|tenes|has|hay|existe|existen)|aun\s+no|todavia\s+no|ya\s+(?:tienes|no))\b/;
// Whether an ask tells the owner to do something, and states no fact: then it is held to a higher
// bar (who, below). A question is never one.
export function taskOf(s) {
  const b = fold(bareOf(String(s ?? ''))).replace(/^[^\p{L}\p{N}]+/u, '');
  if (/[?¿]/.test(b) || DECIDES.test(b) || PREMISE.test(b)) return false;
  const m = TASK_LEAD.exec(b);
  if (m) return !(m[1] && NOT_INF.test(m[1]));
  const o = OBLIGE.exec(b);
  return !!o && !DECIDES.test(o[1]);
}

// A message as ITEMS: a list item with its sentences, or one sentence of prose. Each sentence is
// read on its own for a marker, so "no" in one does not cancel "until you tell me" in the next.
const SENT = /(?<=[.?!:](?:\*\*)?)\s+(?=[\p{Lu}¿¡*`#\d"(“])/u;
const MARK = /^(?:[-*•]|\d{1,2}[.)])\s+/;
function items(text) {
  const s = flat(text);
  if (!s) return [];
  const out = [];
  const sentence = (raw) => {
    const body = plain(raw), bare = fold(bareOf(raw));
    const head = /^\*\*[^*]+\*\*:?$/.test(raw.trim()) || /^#+\s/.test(raw.trim()) || /:$/.test(body);
    const marker = (PENDING.test(bare) && !NEG.test(bare)) || (head && PENDING_HEAD.test(fold(plain(bareOf(raw)))));
    return { raw, body, head, marker, question: /[?¿]/.test(bare) };
  };
  for (const seg of ` ${s}`.split(/\s(?=(?:[-*•]|\d{1,2}[.)])\s+\S)/)) {
    const t = seg.trim();
    if (!t) continue;
    const m = MARK.exec(t);
    const parts = (m ? t.slice(m[0].length) : t).split(SENT).map(sentence).filter(x => x.body);
    if (!m) { for (const x of parts) out.push({ list: false, head: x.head, mark: '', S: [x] }); continue; }
    // A bold heading after a list item's sentences starts the next section: the flattening glued
    // it on. It and what follows it are prose again.
    const cut = parts.findIndex((x, i) => i > 0 && /^\*\*/.test(x.raw.trim()) && x.head);
    const own = cut < 0 ? parts : parts.slice(0, cut);
    if (own.length) out.push({ list: true, head: false, mark: m[0].trim(), S: own });
    if (cut >= 0) for (const x of parts.slice(cut)) out.push({ list: false, head: x.head, mark: '', S: [x] });
  }
  return out;
}

// A list nested under a question is its OPTIONS, in a text with no indentation left: a prose
// question followed by a list, or a list item followed by items of another kind or numbered again
// from below its own number. The options run until the question's own list goes on.
const numOf = (mark) => { const m = /^(\d{1,2})[.)]$/.exec(mark || ''); return m ? Number(m[1]) : 0; };
const kindOf = (mark) => (numOf(mark) ? '#' : mark || '');
const nestedUnder = (q, o) => !q.list || kindOf(o.mark) !== kindOf(q.mark) || (numOf(q.mark) > 0 && numOf(o.mark) <= numOf(q.mark));
const goesOn = (q, o) => q.list && kindOf(o.mark) === kindOf(q.mark) && (!numOf(q.mark) || numOf(o.mark) === numOf(q.mark) + 1);
const OPTIONS_CAP = 400;

// The asks, in the order the message makes them, at most MAX_ASKS. Each { text, why }: why is
// 'question' or 'pending'.
//   A question is an ask, with its options when it lists them. So is a line that says something
//   waits on the owner; and when that line introduces a list (it is a heading, ends in a colon, or
//   a list follows it), every item of the list, through a sub-heading right below it, until the
//   prose or the section moves on.
//   Measured on a real message: a prose line ("lo que sí tienes que ver: abajo la pregunta…") that
//   opened a scope carried it through the next section's heading into a list of status lines, and
//   ten of those filled the asks before the real question at the end was reached. And an option
//   under a question ("2. the consolidator proposes and waits for your approval") is a choice he
//   is offered, not a second ask.
export function detectAsks(text, { max = MAX_ASKS } = {}) {
  const I = items(text);
  const asks = [], seen = new Set();
  const addText = (t, why) => {
    const key = fold(normalized(t));
    if (seen.has(key) || terms(topicOf(t)).length < 2) return;
    seen.add(key);
    asks.push({ text: t, why, ...(taskOf(t) ? { task: true } : {}) });
  };
  const add = (it, why, from = 0) => addText(it.S.slice(from).map(x => x.body).join(' '), why);
  let scope = false, listed = false;
  let run = [];                                   // the kinds of the list items since the last prose
  for (let i = 0; i < I.length; i++) {
    const it = I[i], next = I[i + 1];
    const question = it.S.some(x => x.question);
    const mk = it.S.find(x => x.marker);
    const outer = run.slice();
    run = it.list ? [...run, kindOf(it.mark)] : [];
    // A kind an outer list already used, after a question of another kind, is that list going on.
    const resumes = it.list && next && kindOf(next.mark) !== kindOf(it.mark) && outer.includes(kindOf(next.mark));
    if (question && next && next.list && !next.S.some(x => x.question) && nestedUnder(it, next) && !resumes) {
      let t = it.S.map(x => x.body).join(' '), j = i + 1;
      for (; j < I.length; j++) {
        const o = I[j];
        if (!o.list || o.S.some(x => x.question) || kindOf(o.mark) !== kindOf(next.mark) || goesOn(it, o)) break;
        if (t.length < OPTIONS_CAP) t = `${t} ${o.S.map(x => x.body).join(' ')}`.slice(0, OPTIONS_CAP);
        run.push(kindOf(o.mark));
      }
      addText(t, 'question');
      if (it.list && scope) listed = true;
      if (!it.list) scope = false;
      i = j - 1;
      continue;
    }
    // An intro: the marker line ends in a colon or is a heading, or says only that what follows
    // waits on him ("lo que queda depende de ti."), and what it introduces follows.
    const announces = !!mk && mk === it.S[it.S.length - 1] && terms(topicOf(mk.body)).length < 2;
    const intro = !!mk && (mk.head || mk === it.S[it.S.length - 1] && /:$/.test(mk.body) || announces) && !!next && (next.list || next.head);
    if (it.list) {
      if (scope) { add(it, question ? 'question' : 'pending'); listed = true; }
      // A question past an item's first sentence is prose the flattening glued on: the ask starts
      // there, with the "subject:" right before it when there is one.
      else if (question) { const q = it.S.findIndex(x => x.question); add(it, 'question', q > 0 && /:$/.test(it.S[q - 1].body) ? q - 1 : q); }
      // The flattening glues the prose after a list's last item onto it: a marker past the item's
      // first sentence asks from there on, not about the item it was glued to.
      else if (mk && !intro) add(it, 'pending', Math.max(0, it.S.indexOf(mk)));
      if (intro) { scope = true; listed = false; }
      continue;
    }
    if (mk) {
      scope = intro; listed = false;
      if (!intro) add(it, question ? 'question' : 'pending');
      continue;
    }
    if (scope) {
      if (it.head && !listed) continue;            // a sub-heading right under the marker
      scope = false;
    }
    if (question) add(it, 'question');
  }
  return asks.slice(0, max);
}

// ── who knows ────────────────────────────────────────────────────────────────
const clip = (s, n) => { const t = flat(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// A double-quoted shell word: what the reason prints is a command to run as it stands.
const shq = (s) => `"${String(s).replace(/[\\"$`]/g, (c) => `\\${c}`)}"`;
export const askCommand = (sock, question) => `fleet-send -s ${sock} --reply-to me --why ${shq('look-first: a question about to go to the owner')} master ${shq(clip(question, ASK_TEXT))}`;
// The asker's own project says what it decided; what it only said (its own last words, its
// prompts, its ledger lines) is the echo of the very ask being checked, and is no evidence.
const OWN_EVIDENCE = new Set(['decision', 'rule', 'fact', 'purpose']);
// EVIDENCE is what a project RECORDED (a decision, a rule, an outcome in its ledger, what it is),
// never what it SAID in passing (a turn's last words, a prompt, a brief). Measured on 400 of a lead's
// final messages: of eleven turns the check stopped, the three that rested on another project's last
// words were stopped over nothing it held, a phrase two long messages happened to share, and taking
// those rows out cost no stop that showed something; a recall shows them beside an answer, where a
// weak row costs a line, and here a row stops a turn.
const RECORDED = new Set(['decision', 'rule', 'fact', 'purpose', 'request.state', 'project.about']);
// A word on a project's `knows` line is worth its match when it is not the log's own vocabulary.
const COMMON_SHARE = 50;
// BY MEANING (lib/know-warm.mjs): a recorded row, or a project's line on the map, is evidence when
// its meaning scores at least LOOK_MEANT against the ask, and its numbers agree with the ask's: a
// row that carries numbers carries every one the ask names. That holds for a row the scan found by
// a word too weak to count as well, which its meaning may still make evidence. Measured on a lead's
// last 400 final messages, replayed on a copy of a real log cut at each one (docs/MEMORY.md, "Warm
// model"): words alone stopped 8 turns, as before. Meaning without the number rule, from 0.55,
// stopped 13 more and from 0.6 nine more, every one false: the same topic, not the answer. A wait
// on the owner's yes for build N met the records of builds N-1 and N-2 (to 0.63), a question on one
// PR met the records of the two before it, one port met another. An embedding barely tells apart
// two texts that differ only in a number, which is why a number is never a word of evidence either
// (below). With the rule and this floor it stopped 7 more: five were one question asked again for
// seven hours after the memory recorded it done (what this check is for), one named four things of
// which the memory held the owner's terms for one, and one was a status line meeting a worker's
// purpose that said the same. The answer of the kind this is for, an English decision
// recording what a Spanish question asked, scored 0.698. It carries no number while the question
// carried a price, and a row with no number says nothing about which one.
export const LOOK_MEANT = 0.65;
const numsOf = (s) => new Set((String(s || '').match(/\d{2,}/g) || []).map(x => x.replace(/^0+(?=\d)/, '')));
// A HINT, not evidence: the nearest lines on the map by meaning, for `fleet-know who` by hand. A
// map line counts as evidence only at the bar a row needs (above), and a map line is a list of
// topics, whose meaning against a question stays low even when one topic is the answer: on a real
// log with two lines on the map, the line that held the answer scored 0.41 to 0.54 against four
// phrasings of the question, and the other line 0.32 to 0.40. That is too few lines, and too close
// (0.406 against 0.395 across phrasings), to set a bar that stops a turn, so a person reads the two
// nearest and picks.
export const MAP_NEAR = 0.35;
const HINTS = 2;

// For each question: the rows, the withheld counts and the map lines that bear on it, by project.
// Returns { asks: [{ text, found, rows, withheld, map, projects }], found, ms }.
//   `warm` is lib/know-warm.mjs's client, or null: by words alone, as before it existed.
//   `hints`: also the nearest lines on the map by meaning (MAP_NEAR), never counted as found.
//   `tasks`: per question, whether it is a task for the owner (taskOf): its rows count, the map
//   does not. `fleet-know who` and AskUserQuestion pass none, as a question keeps the whole bar.
export function who({ questions, tasks = [], fleetDir, sock = '', session = '', agent = 'claude', now = Date.now(), env = process.env, reader, rows = ROWS, warm = null, meant: meantAt = LOOK_MEANT, hints = false } = {}) {
  const t0 = Date.now();
  fleetDir = fleetDir || K.fleetDirOf(env);
  const R = reader || K.readerOf(env, { sock, agent: agent || 'claude', fleetDir });
  const v = K.localView(fleetDir, env, R);
  const map = K.mapOf(v);
  const ownName = R.project, ownProfile = R.profile;
  const isOwn = (e) => (sock && e.sock ? e.sock === sock : !!ownName && e.name === ownName && e.profile === ownProfile && e.local);
  // Where to ask: the fleet socket of every project this reader may name, by profile and name.
  const sockOf = new Map();
  for (const p of K.projectsIn(v)) if (v.g.nodes[p.id] && K.lensOf(v).local(p.machine)) sockOf.set(`${p.profile}\0${p.name}`, K.attr(v.g.nodes[p.id], 'sock') || '');
  const Q = questions.map((q, i) => ({ q: flat(q), task: !!tasks[i] })).filter(x => x.q);
  const qs = Q.map(x => x.q);
  const S = qs.length ? search({ prompts: qs.map(topicOf), fleetDir, sock, session, agent, now, env, reader: R, select: longest, solo: namesOf, warm }) : null;
  const io = eventReader();
  const asks = [];
  try {
      qs.forEach((q, i) => {
      const r0 = S.rank(i);
      // Found by meaning alone, it is evidence on the same kinds a word row is, from its own bar.
      // A word row keeps its rules, and may count by its meaning as well (below).
      const qn = numsOf(q);
      const agrees = (t) => { if (!qn.size) return true; const rn = numsOf(t); return !rn.size || [...qn].every(n => rn.has(n)); };
      const meantRow = (c) => (c.own ? OWN_EVIDENCE : RECORDED).has(c.kind) && c.cos >= meantAt && agrees(c.text);
      const r = r0.meant ? { scored: [...r0.scored, ...r0.meant.scored.filter(meantRow)], held: [...r0.held, ...r0.meant.held.filter(meantRow)] } : r0;
      // What the ask means, whenever the warm process answered: also when nothing matched by words
      // and no row came close, which is when a map line is all there is to go on.
      const near = S.warm === 'answered' ? S.meantOf(i) : null;
      const { N, terms: T } = S.info(i);
      // The recall's rare bound (2√N, floor 8) is right for choosing rows to show beside an answer,
      // where a weak row costs a line; here a row stops a turn, and on a real log that bound let
      // three of the commonest Spanish verbs count as rare.
      // A RECORDED row is evidence on two words of the question that the log rarely says, one of
      // them very rarely: in at most √N lines each, one in at most ∛N (8 at least). Measured on the
      // lead's real messages, before only recorded rows counted: two words in √N lines met by chance
      // in other projects' long last words ("pantalla" and "inicio", "dejé" and "tocar"), and so did
      // two with one very rare. A number is never one: PR and ledger numbers repeat across projects
      // with nothing in common.
      // ...or one NAME the ask wrote in capitals that the log says very rarely: a private record
      // written in another language shares nothing else with the ask, and a name in 18 lines of 34k
      // is the same thing whatever the words around it.
      const cut = Math.sqrt(N), very = Math.max(8, Math.cbrt(N));
      const specific = T.map(x => !x.num && x.df > 0 && x.df <= cut && !x.common);
      const names = namesOf(q);
      const named = T.map((x, j) => specific[j] && x.df <= very && names.has(x.t));
      const strong = (c) => {
        const w = (c.mt || []).filter(j => specific[j]);
        const v = w.filter(j => T[j].df <= very).length;
        return w.some(j => named[j]) || (w.length >= 2 && v >= 1);
      };
      // A row the scan found by its words and whose words are too weak to be evidence may still be
      // evidence by its meaning: the scan reaches it first, so it is judged both ways here.
      const byWords = (c) => !c.meaning && (c.own ? OWN_EVIDENCE : RECORDED).has(c.kind) && strong(c);
      const byMeaning = (c) => c.cos !== undefined && meantRow(c);
      const keep = (c) => byWords(c) || byMeaning(c);
      const P = picker({ rows, cap: ROWS_CAP, head: '', quoted: quoter(normalized(q)), at: io.at, keep });
      let shown = [];
      const withheld = {};
      if (!r.why) {
        shown = P.pick(r.scored, true).out;
        // What this reader may not read is counted when it would have been evidence, wherever it
        // ranks: a question that names two things gets its rows from the one the memory says most
        // about, and the private record of the other is the one that was missed.
        for (const c of r.held) if (keep(c)) withheld[c.project] = (withheld[c.project] || 0) + 1;
      }
      // The map: a project's `knows` line is its lead saying what it holds, so the words of the
      // question on it that the log does not say all the time (in at most one line in fifty) are a
      // match: two of them, or one the ask wrote as a name. Its `about` line says what it IS, and
      // needs what a recorded row would. ONE plain word was measured on a real log, with a knows
      // line of the kind a lead writes (a platform, what it takes to ship there, two product
      // names): it bridged the record nothing else could reach, and two ordinary words of the same
      // line matched five asks about something else. Frequency cannot tell them apart (all four
      // words sat in 260 to 330 lines of 33k); how the ask wrote them can: the two product names
      // with a capital inside a sentence, the two ordinary words in lower case.
      const rarely = T.filter((x, j) => specific[j] || (!x.num && x.df === 0));
      const telling = T.filter(x => !x.num && !x.common && (x.df === 0 || x.df * COMMON_SHARE <= N));
      const proper = propersOf(q);
      const hits = [];
      // A task (taskOf) is held to its rows: a line on the map says what a project holds on a
      // subject, never that the thing was done or need not be.
      for (const e of Q[i].task ? [] : map) {
        if (isOwn(e)) continue;
        const on = (line, set) => (line ? set.filter(x => occurs(line.text.toLowerCase(), x)).map(x => x.t) : []);
        const k = on(e.knows, telling), a = on(e.about, rarely);
        // By meaning: the line's own event is among what the ask means, at the bar a row needs.
        const close = (line) => !!(near && line && line.id && near.get(line.id) >= meantAt && agrees(line.text));
        const byKnows = k.length >= 2 || k.some(t => proper.has(t)) || close(e.knows);
        const byAbout = (a.length >= 2 && T.some(x => a.includes(x.t) && (x.df === 0 || x.df <= very))) || close(e.about);
        if (!byKnows && !byAbout) continue;
        const line = byKnows ? e.knows : e.about;
        if (line.seen === 'withhold') { withheld[e.name] = Math.max(withheld[e.name] || 0, 1); continue; }
        const words = byKnows ? k : a;
        hits.push({ name: e.name, profile: e.profile, machine: e.machine, local: e.local, sock: e.sock, line: line.text, priv: line.seen === 'mark', on: byKnows ? 'knows' : 'about', words, ...(close(line) && words.length < 2 ? { meaning: near.get(line.id) } : {}) });
      }
      const found = shown.length + Object.keys(withheld).length + hits.length > 0;
      // The hint: every other project's map lines this reader may read, scored in one round trip
      // (a line is rarely among the ask's best rows), the best line a project, the nearest HINTS.
      let hint = [];
      if (hints && near) {
        const cand = [];
        for (const e of map) {
          if (isOwn(e) || hits.some(h => h.name === e.name && h.profile === e.profile && h.machine === e.machine)) continue;
          for (const [on, line] of [['knows', e.knows], ['about', e.about]]) if (line && line.id && line.seen !== 'withhold') cand.push({ id: line.id, e, on, line });
        }
        S.score(i, cand);
        const best = new Map();
        for (const c of cand) {
          if (!(c.cos >= MAP_NEAR)) continue;
          const k = `${c.e.profile}\0${c.e.name}\0${c.e.machine || ''}`;
          if (!best.has(k) || best.get(k).cos < c.cos) best.set(k, c);
        }
        hint = [...best.values()].sort((a, b) => b.cos - a.cos).slice(0, HINTS)
          .map(c => ({ name: c.e.name, profile: c.e.profile, machine: c.e.machine, local: c.e.local, sock: c.e.sock, line: c.line.text, priv: c.line.seen === 'mark', on: c.on, meaning: c.cos }));
      }
      asks.push({
        text: q, found, why: r.why || '',
        rows: shown.map(x => ({ id: x.e.id, line: x.line, project: x.c.project, profile: x.c.profile, machine: x.c.machine || '', own: x.c.own, priv: !!x.c.priv, ...(!byWords(x.c) ? { meaning: x.c.cos } : {}) })),
        withheld, map: hits, hints: hint,
        sockOf: (profile, name) => sockOf.get(`${profile}\0${name}`) || '',
        profile: ownProfile,
      });
    });
  } finally { io.close(); if (S) S.close(); }
  return { asks, found: asks.some(a => a.found), ms: Date.now() - t0, warm: S ? S.warm : 'off' };
}

// What one ask's evidence says, as lines: the rows, then whom to ask. A project is named once.
function evidenceLines(a) {
  const L = [];
  const asked = new Set();
  const ask = (name, profile, machine) => {
    const k = `${profile}\0${name}`;
    if (asked.has(k)) return '';
    asked.add(k);
    const s = !machine ? a.sockOf(profile, name) : '';
    return s ? `ask its lead: ${askCommand(s, a.text)}` : machine ? `ask its lead on ${machine}` : 'ask its lead';
  };
  for (const r of a.rows) L.push(r.line);
  let priv = a.rows.some(r => r.priv);
  for (const [p, n] of Object.entries(a.withheld)) {
    const [line] = K.withheldLines({ [p]: n });
    L.push(`- ${line.replace(/ — ask its lead$/, '')} — ${ask(p, a.profile, '')}`);
  }
  for (const m of a.map) {
    L.push(`- ${m.name}${m.machine && !m.local ? `@${m.machine}` : ''} ${m.on === 'knows' ? 'knows' : 'is'}: ${clip(m.line, 120)}${m.priv ? ' [private]' : ''} — ${ask(m.name, m.profile, m.local ? '' : m.machine)}`);
    if (m.priv) priv = true;
  }
  for (const r of a.rows) if (!r.own) { const s = ask(r.project, r.profile, r.machine); if (s) L.push(`  (${r.project}: ${s})`); }
  return { lines: L, priv };
}

// The text a lead is handed: what the memory has, for each ask it found something for, cut by
// whole lines under REASON_CAP. `channel` is 'stop' or 'ask', for the last line.
export function reasonText(res, { channel = 'stop', cap = REASON_CAP } = {}) {
  const head = `[fleet] LOOK FIRST — this was about to go to the owner, and the fleet's memory may already answer it. Memory is a record, not proof of current state: read what it holds, ask the project that knows, then answer from that or ask him.`;
  const tail = channel === 'ask'
    ? 'If this does not answer it, ask the question again and it goes through; keep it for the owner, and say what memory held.'
    : 'If this does not answer it, keep the question for the owner, and say what memory held. This check stops a turn once.';
  const L = [head];
  let used = head.length + 1 + tail.length, more = 0, anyPriv = false;
  for (const a of res.asks.filter(x => x.found)) {
    const { lines, priv } = evidenceLines(a);
    const block = [`ASK: ${clip(a.text, 120)}`, ...lines];
    const cost = block.reduce((n, l) => n + 1 + l.length, 0) + (priv && !anyPriv ? 1 + K.PRIV_NOTE.length : 0);
    if (used + cost > cap) {
      // The first ask is always told, cut to what fits; the rest are counted.
      if (L.length === 1) {
        for (const l of block) { if (used + 1 + l.length > cap) break; L.push(l); used += 1 + l.length; }
        if (priv && !anyPriv && used + 1 + K.PRIV_NOTE.length <= cap) { L.push(K.PRIV_NOTE); used += 1 + K.PRIV_NOTE.length; anyPriv = true; }
      } else more++;
      continue;
    }
    L.push(...block); used += cost;
    if (priv && !anyPriv) { L.push(K.PRIV_NOTE); anyPriv = true; }
  }
  if (more) L.push(`+${more} more ask${more === 1 ? '' : 's'}: fleet_know who:"<the ask>"`);
  L.push(tail);
  return L.join('\n');
}

// `fleet-know who` and fleet_know who: the same evidence, for anyone, one question.
export function whoText(res) {
  const a = res.asks[0];
  if (!a) return 'no words to search';
  const H = (a.hints || []).length ? ['nearest on the map by meaning (a hint, not evidence):',
    ...a.hints.map(m => `- ${m.name}${m.machine && !m.local ? `@${m.machine}` : ''} ${m.on === 'knows' ? 'knows' : 'is'}: ${clip(m.line, 120)}${m.priv ? ' [private]' : ''} (${m.meaning})`)] : [];
  const priv = a.rows.some(r => r.priv) || a.map.some(m => m.priv) || (a.hints || []).some(m => m.priv);
  if (!a.found) return [`nothing in the memory bears on it${a.why ? ` (${a.why})` : ''} — no project's rows, and no project's line on the map`, ...H, ...(priv ? [K.PRIV_NOTE] : [])].join('\n');
  return [`what the memory holds on: ${clip(a.text, 120)}`, ...evidenceLines(a).lines, ...H, ...(priv ? [K.PRIV_NOTE] : [])].join('\n');
}

// ── once, and only once ──────────────────────────────────────────────────────
// A lead that has looked and still needs the owner must get through: the Stop is blocked once per
// turn (Claude Code marks the continuation's own Stop with stop_hook_active, and the hook passes
// it; this is the same rule kept on disk, for a client that does not), a question is denied once,
// and evidence already shown this half day is not shown again under a new wording.
const KEEP_MS = 12 * 3600e3;
const stateFile = (fleetDir, session) => path.join(fleetDir, 'lookfirst', `${String(session).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
const readState = (f) => { try { const s = JSON.parse(fs.readFileSync(f, 'utf8')); return s && typeof s === 'object' ? s : {}; } catch { return {}; } };
const dig = (s) => crypto.createHash('sha256').update(fold(normalized(s))).digest('hex').slice(0, 12);
const evidenceKeys = (a) => [...a.rows.map(r => `r:${r.id}`), ...Object.keys(a.withheld).map(p => `w:${p}`), ...a.map.map(m => `m:${m.profile}/${m.name}`)];

// mode 'stop': `text` is the lead's last message, `turn` its prompt id. mode 'ask': `questions`
// are an AskUserQuestion's. Returns { block, reason, why, asks, ms }; never throws.
export function lookFirst({ mode = 'stop', text = '', questions = [], turn = '', fleetDir, sock = '', session = '', agent = 'claude', now = Date.now(), env = process.env, warm = null } = {}) {
  const t0 = Date.now();
  try {
    fleetDir = fleetDir || K.fleetDirOf(env);
    if (!session) return { block: false, why: 'no session' };
    const f = stateFile(fleetDir, session);
    const st = readState(f);
    const fresh = (m) => Object.fromEntries(Object.entries(m || {}).filter(([, t]) => typeof t === 'number' && now - t < KEEP_MS));
    st.turns = fresh(st.turns); st.asks = fresh(st.asks); st.ev = fresh(st.ev);
    const turnKey = turn || dig(text);
    if (mode === 'stop' && st.turns[turnKey]) return { block: false, why: 'this turn was stopped once already' };
    const asks = mode === 'ask' ? questions.map(q => ({ text: flat(q), why: 'question' })).filter(a => terms(a.text).length) : detectAsks(text);
    if (!asks.length) return { block: false, why: 'nothing asks the owner', asks: [] };
    const fresh2 = asks.filter(a => !st.asks[dig(a.text)]);
    if (!fresh2.length) return { block: false, why: 'every ask was looked at already', asks };
    const res = who({ questions: fresh2.map(a => a.text), tasks: fresh2.map(a => !!a.task), fleetDir, sock, session, agent, now, env, warm });
    const told = res.asks.filter(a => a.found && evidenceKeys(a).some(k => !st.ev[k]));
    if (!told.length) return { block: false, why: res.found ? 'what the memory holds was shown already' : 'the memory holds nothing on it', asks, ms: Date.now() - t0, warm: res.warm };
    const reason = reasonText({ asks: told }, { channel: mode });
    if (mode === 'stop') st.turns[turnKey] = now;
    for (const a of fresh2) st.asks[dig(a.text)] = now;
    for (const a of told) for (const k of evidenceKeys(a)) st.ev[k] = now;
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(st)); fs.renameSync(`${f}.tmp`, f); } catch { return { block: false, why: 'could not keep the once-only state, so it does not block' }; }
    return { block: true, reason, asks, found: told.length, ms: Date.now() - t0, warm: res.warm };
  } catch (e) {
    return { block: false, why: `failed: ${e && e.message ? e.message : e}` };
  }
}
