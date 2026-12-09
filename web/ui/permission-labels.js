// web/ui/permission-labels.js — which plain sentence stands for each of Claude's permission options.
//
// Claude's dialog words its choices for a developer ("accept edits", "(shift+tab)"). The card on
// the phone says what pressing the button does, in the person's own words; the NUMBER the button
// sends is the option's own and is never touched here, so a tap answers the same dialog line it
// always did. An option this list does not know keeps the label Claude gave it, whole, because a
// guess at what an unseen button does is worse than a developer's word.
//
// `key` is a words-table key; `kind` is the button's tint.
export function permissionOption(label) {
  const l = String(label || '');
  // "Yes, and don't ask again for <command> commands in <dir>": a rule for one kind of command.
  if (/^yes,? and don.?t ask again/i.test(l)) return { key: 'sess.opt.yesAlways', kind: 'yes' };
  // "Yes, allow all edits during this session (shift+tab)" and "Yes, and switch to accept edits …":
  // both turn file changes on for the rest of the chat.
  if (/^yes,? (allow all edits|and (switch to )?(auto-?)?accept edits|and auto-?accept)/i.test(l)) return { key: 'sess.opt.yesEdits', kind: 'yes' };
  if (/^yes/i.test(l)) return { key: 'sess.opt.yes', kind: 'yes' };
  if (/^no/i.test(l)) return { key: 'sess.opt.no', kind: 'no' };
  return { key: null, kind: '' };
}
