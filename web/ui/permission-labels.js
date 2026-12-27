// web/ui/permission-labels.js — which plain sentence stands for each of Claude's permission options.
//
// Claude's dialog words its choices for a developer ("accept edits", "(shift+tab)"). The card on
// the phone says what pressing the button does, in the person's own words; the NUMBER the button
// sends is the option's own and is never touched here, so a tap answers the same dialog line it
// always did. An option this list does not know keeps the label Claude gave it, whole, because a
// guess at what an unseen button does is worse than a developer's word.
//
// A YES THAT DOES MORE SAYS SO. "Yes" was once the word for every label that begins with it, so
// "Yes, and switch to auto mode" was drawn as a second plain "Yes": two buttons that read the same,
// and one of them stopped the questions for the rest of the session. The short words are for the
// label that is only that, give or take the key that presses it, in brackets. Any other bracket is
// part of what is asked: "Yes (for every project)" is not a plain yes.
//
// `key` is a words-table key; `kind` is the button's tint, which an unknown yes or no has too.
const HINT = String.raw`(?:\s*\((?:(?:shift|ctrl|alt|opt|cmd)\+)*(?:tab|esc|enter|space|\w)\))?$`;
const KNOWN = [
  [new RegExp('^yes' + HINT, 'i'), 'sess.opt.yes'],
  // "Yes, and don't ask again for <command> commands in <dir>": a rule for one kind of command.
  [/^yes,? and don.?t ask again for \S/i, 'sess.opt.yesAlways'],
  // "Yes, allow all edits during this session (shift+tab)" and "Yes, and switch to accept edits …":
  // both turn file changes on for the rest of the chat.
  [/^yes,? (allow all edits|and (switch to )?(auto-?)?accept edits|and auto-?accept)/i, 'sess.opt.yesEdits'],
  // Claude's checker decides from then on, in this session and not in the next: 2.1.354 writes it in no
  // settings file. Matched to its end, so one that comes to say more ("… for every project") is shown whole.
  [new RegExp('^yes,? and switch to auto mode(?: · auto mode handles these prompts for you)?' + HINT, 'i'), 'sess.opt.yesAuto'],
  // The bare one, and the one that names the agent it would tell.
  [new RegExp(String.raw`^no(?:,? and tell \w+ what to do differently)?` + HINT, 'i'), 'sess.opt.no'],
];
export function permissionOption(label) {
  const l = String(label || '').trim();
  const known = KNOWN.find(([re]) => re.test(l));
  return { key: known ? known[1] : null, kind: /^yes\b/i.test(l) ? 'yes' : /^no\b/i.test(l) ? 'no' : '' };
}

// The buttons of one question: [{n, text, kind}], `say` being the page's words (i18n t). NO TWO READ THE
// SAME: options that would are each shown as Claude wrote them, since the difference between them is
// the one thing a person choosing has to see, and it is what our words left out.
export function permissionOptions(options, say) {
  const all = (options || []).map(o => {
    const { key, kind } = permissionOption(o.label), label = String(o.label || '');
    return { n: o.n, kind, label, text: key ? say(key) : label };
  });
  return all.map(({ label, ...o }) => ({ ...o, text: all.filter(x => x.text === o.text).length > 1 ? label : o.text }));
}

// ── WHAT WILL HAPPEN, over the card ──────────────────────────────────────────────────────────
// Claude's title is a tool's name, "Bash command" or "Tool use", in English on every phone. Ours says what a yes
// sets going. Known by the whole title and nothing less, each one off a real pane (test/fixtures); one that is not
// here stays as the agent wrote it. "Bash command · unsandboxed" is one of its own, since that is the news in it.
const TITLES = {
  'Bash command': 'command', 'Bash command · unsandboxed': 'open',
  'Create file': 'create', 'Overwrite file': 'replace', 'Edit file': 'edit', 'Edit notebook': 'edit', 'Read file': 'read',
  Fetch: 'page', 'Tool use': 'tool', 'Run a dynamic workflow': 'agents', 'Enter plan mode': 'plan', 'Ready to code?': 'build',
  // codex and cursor, opencode, agy
  'shell command': 'command', 'Shell command': 'command', command: 'command',
};
export function permissionTitle(prompt, say) {
  const tool = String(prompt?.tool || '').trim(), { about = '', command = '' } = prompt?.parts || {};
  if (prompt?.signin) return say('sess.title.signin');
  const skill = /^Use skill "(.+)"\?$/.exec(tool);
  if (skill) return say('sess.title.skill', { name: skill[1] });
  // One title for many tools. What Claude writes over the box tells a connected app's, and its own search is by name.
  if (tool === 'Tool use' && / \(MCP\)$/.test(about)) return say('sess.title.app');
  if (tool === 'Tool use' && /^Web Search\("/.test(command)) return say('sess.title.search');
  const key = Object.hasOwn(TITLES, tool) ? TITLES[tool] : tool ? null : 'tool';
  return key ? say(`sess.title.${key}`) : tool;
}
