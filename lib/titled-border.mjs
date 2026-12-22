// lib/titled-border.mjs — the input box's TITLED top border, rewritten to a plain rule.
// lib/titled-border.awk is the same rule for the shell readers, and says why it is shaped so.
export const TITLED = /^(?:─+| [^ ]).* ─[ \t]*$/;
const BOX = /^[❯!]/;
export function plainBorders(lines) {
  return lines.map((l, i) => (TITLED.test(l) && BOX.test(lines[i + 1] ?? '') ? '──────────' : l));
}
