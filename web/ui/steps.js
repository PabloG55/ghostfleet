// web/ui/steps.js — what a turn did, step by step, in words. Framework-free, so a Node test reads
// the same function the chat draws with.
//
// The server (bin/fleet-read --json) hands the chat each turn's calls: `{ tool, arg }`, where
// `tool` is the tool's name and `arg` is the call as Claude Code heads it in the pane — the
// command's first line, the file's path, the search's words, the page's address. The chat draws
// them in two voices:
//
//   - A WORKER'S OR A LEAD'S chat is read by the person who runs the fleet, and gets the real
//     thing, as the pane would show it: `Bash(pnpm test --filter acme-api)`, `Read(src/routes.ts)`.
//   - A GHOST'S chat is read by somebody who never asked how it works, and gets plain words from
//     the i18n files: "Reading a file", "Searching: weather this Saturday", "Opening example.com".
//     ITS WORDS ARE BUILT FROM THREE THINGS ONLY: the kind of tool, a web search's own words, and
//     the host of a page it opened, plus a connector's name, which is in the tool's NAME and never
//     in its input. `arg` is never put into a ghost's line in any other case, so a command, a path
//     or whatever else a tool was given cannot reach it — not by a kind somebody forgot to word,
//     which falls to "Working", and not by a tool somebody adds later.
import { t } from './i18n.js';

// A label is one line and at most this long; the chat clips it again with an ellipsis to fit.
export const LABEL_MAX = 80;
const clip = (s, n = LABEL_MAX) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
};

const KINDS = {
  read: ['Read', 'NotebookRead'],
  write: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'],
  find: ['Glob', 'Grep', 'LS'],
  search: ['WebSearch'],
  open: ['WebFetch'],
  run: ['Bash', 'BashOutput', 'KillShell', 'KillBash', 'PowerShell'],
  agent: ['Task', 'Agent'],
  plan: ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'ExitPlanMode', 'EnterPlanMode'],
  skill: ['Skill'],
  ask: ['AskUserQuestion'],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([k, names]) => names.map(n => [n, k])));

// An MCP tool is `mcp__<server>__<tool>`. A claude.ai connector's server is `claude_ai_<Name>`, a
// plugin's `plugin_<plugin>_<server>`; what is left is the connector's own name.
const MCP = /^mcp__(.+?)__(.+)$/;
export function appOf(tool) {
  const m = MCP.exec(String(tool || ''));
  if (!m) return '';
  return m[1].replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '').replace(/_/g, ' ').trim();
}

export function kindOf(tool) {
  if (MCP.test(String(tool || ''))) return 'app';
  return KIND_OF.get(String(tool || '')) || 'other';
}

// A page's host, and nothing else of its address: no path, no query, no port, no login.
export function hostOf(url) {
  try {
    const u = new URL(String(url || '').replace(/…$/, ''));
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : '';
  } catch { return ''; }
}

// A GHOST'S LINE. The only inputs that can reach the words are named here, one per kind.
export function plainStep(step) {
  const kind = kindOf(step?.tool);
  if (kind === 'search') {
    const q = clip(step.arg, 60);
    return q ? t('step.search', { q }) : t('step.searchWeb');
  }
  if (kind === 'open') {
    const host = hostOf(step.arg);
    return host ? t('step.open', { host }) : t('step.openPage');
  }
  if (kind === 'app') {
    const app = clip(appOf(step.tool), 40);
    return app ? t('step.app', { app }) : t('step.other');
  }
  return t(`step.${kind}`);
}

// A WORKER'S OR A LEAD'S LINE: the call as the pane heads it, `Tool(arg)`, an MCP tool as
// `server · tool(arg)`.
export function realStep(step) {
  const tool = String(step?.tool || 'tool');
  const m = MCP.exec(tool);
  const name = m ? `${m[1]} · ${m[2]}` : tool;
  const arg = clip(step?.arg);
  return clip(arg ? `${name}(${arg})` : name);
}

export const stepLabel = (step, plain) => clip(plain ? plainStep(step) : realStep(step));

// What the live row says: the step the turn is on and its number, or that it is thinking.
// `live` is the page's (fleet-read `live`); a turn that is not open has no step to show, and
// neither has one whose prompt is not in the transcript yet (`fresh`).
export function liveLine(live, plain, fresh = false) {
  if (fresh || !live || !live.open || !(live.n > 0) || !live.step) return { label: t('step.thinking'), n: 0 };
  return { label: stepLabel(live.step, plain), n: live.n };
}
