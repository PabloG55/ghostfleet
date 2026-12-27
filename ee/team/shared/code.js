// shared/code.js — what a code to come in with looks like (server/codes.mjs says what it opens):
// the page tells a person which letter is wrong without asking the server, and the server reads
// what was typed by the same rule. Nothing here is a secret; it is printed on the page.
//
// 22 letters and digits that cannot be taken for one another: no 0/O, 1/I/L, 2/Z, 5/S, 8/B or U
// beside V, and no vowels, so none spells a word by accident.
export const LETTERS = 'CDFGHJKMNPQRTVWXY34679';
export const CODE_LENGTH = 10;

// Capitals, with the hyphen and the spaces a person or a keyboard put in taken out.
export const bare = (s) => String(s ?? '').slice(0, 64).toUpperCase().replace(/[\s\-‐-―._]/g, '');
export const grouped = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;
// The first character no code ever has, or ''.
export const oddOne = (s) => [...bare(s)].find(c => !LETTERS.includes(c)) || '';
// What was typed, as a code; '' when it cannot be one.
export function typedCode(s) {
  const c = bare(s);
  return c.length === CODE_LENGTH && !oddOne(c) ? c : '';
}
