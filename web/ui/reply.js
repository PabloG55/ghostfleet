// web/ui/reply.js — a reply to one message of the chat, in words the agent reads.
//
// The owner picks a message (swiped on a phone, its Reply button at a desk; session.jsx Chat) and
// what they type next is about THAT message. Claude Code has no reply-to: a prompt is text and
// nothing else. So the message that leaves carries the one it answers in front of it, in plain
// words in the owner's language, and the chat reads the same words back to draw the reply as one.
//
// THE FORMAT, exactly, and nothing looser is read back:
//
//     Replying to your message: "<quote>"
//     <blank line>
//     <what the owner typed>
//
// "your message" is the agent's (the assistant's turn), "my message" the owner's own; in Spanish
// «Respondiendo a tu mensaje: "…"» and «Respondiendo a mi mensaje: "…"». <quote> is ONE line: the
// original as the reader saw it (markdown's marks gone, a file's marker and never its path), its
// whitespace run together, cut at a word boundary past QUOTE_MAX characters with "…". The body is
// what the owner typed, as it would have gone without the reply.
//
// Why this shape:
//   - IT READS AS A PERSON WOULD WRITE IT. The agent needs no instructions to understand it, and the
//     quote is short enough not to crowd out what was asked.
//   - IT PARSES BACK. The lead is one of four fixed phrases (both languages: a reply sent in one is
//     read back in the other), the quote fills the rest of that line between its first and last
//     straight double quote (so quotes INSIDE it are kept), and a blank line separates it from the
//     body. One line, because a quote is never allowed a newline: there is nothing to escape.
//   - A MESSAGE THAT ONLY LOOKS LIKE A QUOTE IS NOT ONE. Typed text starting with `"`, `>`, `«` or a
//     markdown blockquote has no lead phrase, so it is the owner's own words and stays so. Text
//     typed to match the whole shape, phrase, quote, blank line and body, is a reply in so many
//     words, and is drawn as one; its card simply finds no original to go to.
//
// These phrases are a wire format, not interface copy: they live here and not in words/*.js, so a
// change of wording there can never stop old replies from being read.
//
// Framework-free, like marks.js and outbox.js, so Node can test it.
import { lang } from './i18n.js';
import { parse as parseMd, plain as plainMd } from '../md.js';
import { shownText } from './marks.js';

export const QUOTE_MAX = 300;

export const LEADS = {
  en: { ai: 'Replying to your message', me: 'Replying to my message' },
  es: { ai: 'Respondiendo a tu mensaje', me: 'Respondiendo a mi mensaje' },
};
const WHO = new Map(Object.values(LEADS).flatMap(l => Object.entries(l).map(([who, phrase]) => [phrase, who])));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The lead, `: "`, the quote to the LAST `"` of the line, a blank line (a stray \r or trailing space
// on the empty line is let through), and a body that is not empty.
const FORMAT = new RegExp(`^(${[...WHO.keys()].map(esc).join('|')}): "(.*)"[ \\t]*\\r?\\n[ \\t]*\\r?\\n([\\s\\S]*\\S[\\s\\S]*)$`);

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Long text, cut at the last word boundary that leaves it at most `max` characters with its "…".
// Text with no boundary in the last 40% (one long path or URL) is cut where it reaches `max` rather
// than losing most of it; never inside a surrogate pair. A quote already cut comes back unchanged.
export function cutQuote(text, max = QUOTE_MAX) {
  const s = oneLine(text);
  if (s.length <= max) return s;
  let end = max - 1;
  const sp = s.lastIndexOf(' ', end);
  if (sp >= Math.round(max * 0.6)) end = sp;
  else if (/[\uDC00-\uDFFF]/.test(s[end] || '')) end--;
  return `${s.slice(0, end).replace(/[\s,;:.…-]+$/, '')}…`;
}

// What the reader saw of a message, as plain words: the agent's markdown without its marks, the
// owner's words with a file's marker for its path and without a reply's own quote (a reply to a
// reply quotes what was SAID, never the quote in front of it).
export function plainOf(m) {
  const text = String(m?.text ?? m?.message ?? '');
  if (m?.role === 'user' || m?.mine) return shownText(parseReply(text)?.body ?? text);
  try { return plainMd(parseMd(text)); } catch { return text; }
}

// The message being replied to, as the composer holds it: who said it ('ai' or 'me'), the quote
// that will go to the agent, and the row it is in (`k`, the chat's data-k), to go back to.
export function replyTo(m, k = null) {
  return { who: m.role === 'user' || m.mine ? 'me' : 'ai', quote: cutQuote(plainOf(m)), k };
}

// The message that leaves: the reply's lead and quote, a blank line, then the body. The lead is
// in the language the owner is using now.
export function withReply(reply, body) {
  const b = String(body || '').trim();
  if (!reply || !b) return b;
  const l = LEADS[lang()] || LEADS.en;
  return `${l[reply.who === 'me' ? 'me' : 'ai']}: "${cutQuote(reply.quote)}"\n\n${b}`;
}

// A message read back: { who, quote, body } when it is a reply in the format above, else null.
export function parseReply(text) {
  const m = FORMAT.exec(String(text || ''));
  if (!m) return null;
  const quote = m[2].trim();
  if (!quote) return null;
  return { who: WHO.get(m[1]), quote, body: m[3].replace(/^\s+/, '') };
}

// Does the quote stand for this text? The quote is the text's own start (its plain words, run
// together), whole or cut with "…" at its end. Used to find the original among the messages loaded.
export function quotes(quote, text) {
  const q = oneLine(quote);
  if (!q) return false;
  const full = oneLine(text);
  if (q.endsWith('…')) {
    const head = q.slice(0, -1).trimEnd();
    return head.length > 0 && full.startsWith(head);
  }
  return full === q;
}
