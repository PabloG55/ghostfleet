// lib/mode-keys.mjs: would these keys change what a session may do WITHOUT asking?
//
// fleet-answer refuses an agent's yes to a permission dialog. Two keys do more than any yes, and
// no dialog has to be open for them:
//   Shift+Tab  goes to the next permission mode, from the idle prompt: one press and file edits are
//              no longer asked about.
//   ctrl+x     opens a chord, and after the sandbox has stopped a command Claude 2.1.354 offers one:
//              "Allow shop.example in the sandbox? ctrl+x y always · ctrl+x o this session".
// A permission mode is the owner's setting and no tool call, so "agents can approve tool calls" does
// not cover these (bin/fleet-answer).
//
// WHAT IS LOOKED AT IS WHAT THE PANE WOULD GET, not how it was written. tmux takes many spellings of one
// key (measured on 3.7b: BTab, btab, S-BTab; C-x, c-x, C-X, ^X, C-S-x, S-C-x, M-C-x, 0x18), sends a name it
// does not know as text, and passes the bytes of a text on as they are. So every key is turned into
// its bytes, all of them are put in a row, since "Escape", "[" and "Z" one after the other are Shift+Tab as
// well, and the row is searched. With tmux's extended-keys on, S-Tab and C-x arrive as CSI u or as
// CSI 27, which can be typed as a text too.
import { isMain } from './is-main.mjs';

const ESC = '\x1b', SHIFT_TAB = `${ESC}[Z`, CTRL_X = '\x18';
// tmux's own reading of a key's name (key-string.c): "^" or any of C-, M- and S-, in any order and case,
// before a name or one character; "0x" and a number in hex is that character. Alt is an Escape in front of
// the key: M-[ and then Z are Shift+Tab.
function bytesOf(key) {
  let k = String(key ?? ''), ctrl = false, shift = false, alt = '';
  if (/^0x[0-9a-f]+$/i.test(k)) { const n = parseInt(k.slice(2), 16); return n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
  if (/^\^./su.test(k)) { ctrl = true; k = k.slice(1); }
  for (let m; (m = /^([cms])-(?=.)/i.exec(k)); k = k.slice(2)) { if (/c/i.test(m[1])) ctrl = true; else if (/s/i.test(m[1])) shift = true; else alt = ESC; }
  if (/^btab$/i.test(k) || (shift && /^tab$/i.test(k))) return alt + SHIFT_TAB;
  if (/^escape$/i.test(k) || (ctrl && /^[[3]$/.test(k))) return alt + ESC;   // C-3 is the old way to an Escape
  if (ctrl && /^x$/i.test(k)) return alt + CTRL_X;
  return alt + (ctrl ? '' : k);
}
// The modifiers of an extended key are a sum and one: 1 shift, 2 alt, 4 ctrl, and the locks above them.
const has = (mod, bit) => ((Number(mod) - 1) & bit) !== 0;
const named = (code, mod) => (Number(code) === 9 && has(mod, 1) ? 'Shift+Tab' : [88, 120].includes(Number(code)) && has(mod, 4) ? 'ctrl+x' : null);

// 'Shift+Tab', 'ctrl+x', or null. {text, keys} as fleet-answer takes them.
export function modeKey({ text = '', keys = [] } = {}) {
  const sent = keys.length ? keys.map(bytesOf).join('') : String(text);
  // Numbers before the Z change nothing for the program that reads it.
  if (/(?:\x1b\[|\x9b)[\d;:]*Z/.test(sent)) return 'Shift+Tab';
  if (sent.includes(CTRL_X)) return 'ctrl+x';
  for (const m of sent.matchAll(/(?:\x1b\[|\x9b)(\d+)(?::\d*)*;(\d+)(?::\d+)?(?:;[\d:]*)?u/g)) { const n = named(m[1], m[2]); if (n) return n; }
  for (const m of sent.matchAll(/(?:\x1b\[|\x9b)27;(\d+);(\d+)~/g)) { const n = named(m[2], m[1]); if (n) return n; }
  return null;
}

// Exit 21 and the key's name when one is there, 20 when none is. Anything else is "could not tell": node ends
// with 1 on its own when a file is missing, and read as "none" that switched the refusal off.
if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2), keys = []; let text = '';
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--key') keys.push(argv[++i] ?? ''); else if (argv[i] === '--text') text = argv[++i] ?? ''; }
  const k = modeKey({ text, keys });
  if (k) process.stdout.write(`${k}\n`);
  process.exit(k ? 21 : 20);
}
