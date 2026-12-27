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
  // The one that names nothing: the tool is said over it. Every other "don't ask again for …" is in WITH, or is shown
  // whole: "for this kind of action" once stood for all of them, and left out which.
  [/^yes, and don[’']t ask again for this tool in this project$/i, 'sess.opt.yesAlways'],
  // "Yes, allow all edits during this session (shift+tab)" and "Yes, and switch to accept edits …": for the rest of
  // the chat files are changed unasked, and deleted: an `rm` in the project ran right after it. Read to its end: one of
  // them goes on to say "; Yes, and always allow access to <folder>", and the button left that out (WITH, below).
  [new RegExp(String.raw`^yes,? (?:allow all edits(?: during this session)?|and (?:switch to )?(?:auto-?)?accept(?: edits)?(?: \(auto-approve file edits and common file commands\))?(?: for this session)?)` + HINT, 'i'), 'sess.opt.yesEdits'],
  // Claude's checker decides from then on, in this session and not in the next: 2.1.354 writes it in no
  // settings file. Matched to its end, so one that comes to say more ("… for every project") is shown whole.
  [new RegExp('^yes,? and switch to auto mode(?: · auto mode handles these prompts for you)?' + HINT, 'i'), 'sess.opt.yesAuto'],
  // The bare one, and the one that names the agent it would tell.
  [new RegExp(String.raw`^no(?:,? and tell \w+ what to do differently)?` + HINT, 'i'), 'sess.opt.no'],
];
// AND THE ANSWERS OF ONE QUESTION ONLY, by its title and to the letter: "Yes, run it" puts agents to work under this
// title and could be anything under another. Each says what was seen to follow when it was pressed in 2.1.354.
const ASKED = {
  'Run a dynamic workflow': {
    'Yes, run it': 'sess.opt.agents',
    // The same question again, with the script in place of its summary, and the other way round.
    'View raw script': 'sess.opt.script', 'View workflow summary': 'sess.opt.summary',
  },
  'Enter plan mode': { 'Yes, and switch to plan mode (research and propose changes without making them) for this session': 'sess.opt.planFirst' },
  'Ready to code?': {
    'Yes, and use auto mode': 'sess.opt.yesAuto', 'Yes, manually approve edits': 'sess.opt.yesAsk',
    'Tell Claude what to change': 'sess.opt.planChange',          // turns the plan down, so it wears the tint of a No
  },
};
// AN ANSWER ABOUT ONE FOLDER, ONE SITE OR ONE KIND OF COMMAND NAMES IT, and that is the part to read. Our words say what follows,
// and the folder or the pattern stands after them as Claude wrote it (`what`, which the page draws as code). To the
// letter as well. What followed, pressed in 2.1.354:
//   use        a command there was asked about again all the same, and nothing was saved. So: may use, no more
//   read       the next look into that folder was not asked about, a write was. Saved nowhere either
//   for        the same command with other words behind it was not asked about, nor another page of the site, nor an
//              app's tool for ninety pieces after a yes to two. Saved with the project, which is the folder it names
//   starting   codex's, not pressed: the words are its own, and they promise no place and no end
//   editsIn    two new files, one of them in the folder it names, and an `rm` there: none was asked about
const WITH = [
  [/^Yes, and always allow access to (.+) from this project$/, 'sess.opt.yesUse'],
  [/^Yes, allow reading from (.+) from this project$/, 'sess.opt.yesRead'],
  [/^Yes, allow reading from (.+) during this session$/, 'sess.opt.yesReadChat'],
  [/^Yes, and don[’']t ask again for: (.+)$/, 'sess.opt.yesFor'],
  [/^Yes, and don[’']t ask again for (\S.*) commands in [/~].*$/, 'sess.opt.yesFor'],
  [/^Yes, and don[’']t ask again for ([\w-]+(?:\.[\w-]+)+)$/, 'sess.opt.yesFor'],
  [/^Yes, and don[’']t ask again for commands that start with `(.+)`(?: \(p\))?$/, 'sess.opt.yesStarting'],
  [/^Yes, and switch to accept edits \(auto-approve file edits and common file commands\) for this session; Yes, and always allow access to (.+) for this session(?: \(shift\+tab\))?$/, 'sess.opt.yesEditsIn'],
];
export function permissionOption(label, tool = '') {
  const l = String(label || '').trim();
  for (const [re, key] of WITH) { const m = re.exec(l); if (m) return { key, kind: 'yes', what: m[1] }; }
  const own = Object.hasOwn(ASKED, tool) && Object.hasOwn(ASKED[tool], l) ? ASKED[tool][l] : null;
  const key = own || KNOWN.find(([re]) => re.test(l))?.[1] || null;
  return { key, kind: /^yes\b/i.test(l) ? 'yes' : /^no\b/i.test(l) || key === 'sess.opt.planChange' ? 'no' : '' };
}

// The buttons of one question: [{n, text, kind}], `say` being the page's words (i18n t) and `tool` its title. One that names
// a folder or a pattern has it in its `text`, and apart as well: {said, what}, for a page that draws it as code. NO TWO READ THE
// SAME: options that would are each shown as Claude wrote them, since the difference between them is
// the one thing a person choosing has to see, and it is what our words left out.
export function permissionOptions(options, say, tool = '') {
  const all = (options || []).map(o => {
    const { key, kind, what } = permissionOption(o.label, tool), label = String(o.label || '');
    return { n: o.n, kind, label, text: !key ? label : what ? `${say(key)} ${what}` : say(key), ...(what ? { said: say(key), what } : {}) };
  });
  return all.map(({ label, ...o }) => (all.filter(x => x.text === o.text).length > 1 ? { n: o.n, kind: o.kind, text: label } : o));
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

// ── WHAT A YES LEAVES BEHIND, under the answers ──────────────────────────────────────────────
// The Yes to a workflow is written into the person's settings (skipWorkflowUsageWarning), also from a session that asks
// about everything. From then on one in auto mode does not put this question to them: its own check decides.
export function permissionNote(prompt, say) {
  return prompt?.tool === 'Run a dynamic workflow' ? say('sess.agentsSaved') : '';
}
