// CASE, LINKS, THE STORE'S KEY AND A BROWSER'S DEBUGGING PORT (lib/ghost-guard.mjs), on a throwaway
// machine: a HOME and a ghosts home of their own in the temp dir, two ghosts written as files, a
// browsers' state root with a planted cookie file and token, and a secret-store key file planted where
// a profile's fleet folder keeps one. Asked of decide() in this process, and of the real hook
// (hooks/fleet-ghost-guard.mjs) as claude runs it, with a --serve whose port nothing answers on, so a
// hold comes back as the owner not reached, a refusal as the guard's own words, and a call let
// through as nothing at all. Nothing here runs a command it judges: a verdict on a `security …` line
// is a verdict on a string.
//
//   node ghost-guard-case-check.mjs
//
// GC_GUARD_SOURCE runs another tree's code against these rows (how each was watched go red).
// Prints one row per line, name \x1f want \x1f got; a row that means something on one kind of volume
// only says so, and is a #NA row on the other.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.GC_GUARD_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-')));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));

// The account's home is the run's own before the guard loads: contextOf reads os.homedir(), and the
// browsers' state root is the home's (lib/ghost-state.mjs).
const HOME = path.join(tmp, 'h'), GH = path.join(tmp, 'g');
process.env.HOME = HOME;
for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDE_CONFIG_DIR' || k === 'GF_GUARD_ALSO_FOLD') delete process.env[k];
const mod = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const G = await mod('lib/ghost-guard.mjs');
const ST = await mod('lib/ghost-state.mjs');

const HERON = 'steady-heron', OTTER = 'amber-otter', HERON_AT = 1797000000;
const heronDir = path.join(GH, HERON), otterDir = path.join(GH, OTTER);
for (const [d, slug, name] of [[heronDir, HERON, 'Steady Heron'], [otterDir, OTTER, 'Amber Otter']]) {
  fs.mkdirSync(path.join(d, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(d, '.ghost.json'), JSON.stringify({ slug, name, created: HERON_AT }));
}
fs.writeFileSync(path.join(heronDir, 'notes.md'), 'notes\n');
fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet).\n');
const STATE = ST.stateDir(HERON, HERON_AT, { HOME }), KEY = path.basename(STATE);
fs.mkdirSync(path.join(STATE, 'profile', 'Default'), { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(STATE, 'profile', 'Default', 'Cookies'), 'FAKE-COOKIE-DB\n');
fs.writeFileSync(ST.TOKEN_OF(STATE), 'FAKE-TOKEN\n');
// The store's key as Linux keeps it (lib/secrets.mjs key()): a 0600 file in a profile's fleet folder.
const KEYFILE = path.join(HOME, '.claude-personal', 'fleet', 'secrets.key');
fs.mkdirSync(path.dirname(KEYFILE), { recursive: true });
fs.writeFileSync(KEYFILE, 'FAKE-KEY\n', { mode: 0o600 });
fs.mkdirSync(path.join(HOME, '.config', 'ghostfleet', 'connect'), { recursive: true });

const OFF = G.guardOf({});
const DEAD = path.join(tmp, 'dead-serve.json');
fs.writeFileSync(DEAD, JSON.stringify({ port: 9 }));
// A verdict in a word, its reasons sorted: two calls judged alike read alike.
const why = (d) => (d.verdict === 'hold' ? `hold ${[...new Set((d.acts || []).flatMap(a => a.reasons || []))].sort().join(',')}` : d.verdict);
const ctxOf = (cwd = heronDir) => G.contextOf({ dir: heronDir, home: GH, cwd, ports: ['8787'] });
const asTool = (c) => (typeof c === 'string' ? ['Bash', { command: c }] : [c[0], c[1]]);
const off = (c, ctx = ctxOf()) => why(G.decide(...asTool(c), OFF, ctx, { computer: false }));
const on = (c, ctx = ctxOf()) => why(G.decide(...asTool(c), OFF, ctx, { computer: true }));
const hookEnv = (extra = {}) => {
  const env = { ...process.env, HOME, ...extra };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') delete env[k];
  return env;
};
const HOOKED = new Map();
const hook = (c, extra = {}) => {
  const k = JSON.stringify([c, extra]);
  if (!HOOKED.has(k)) HOOKED.set(k, hookOnce(c, extra));
  return HOOKED.get(k);
};
const hookOnce = (c, extra) => {
  const [tool_name, tool_input] = asTool(c);
  const r = spawnSync(process.execPath, [path.join(SRC, 'hooks/fleet-ghost-guard.mjs'), '--dir', heronDir, '--serve', DEAD],
    { input: JSON.stringify({ tool_name, tool_input, cwd: heronDir }), env: hookEnv(extra), encoding: 'utf8', timeout: 30000 });
  const o = (r.stdout || '').trim();
  if (!o) return r.status === 0 ? 'allow' : `exit ${r.status}`;
  let w = '';
  try { w = JSON.parse(o).hookSpecificOutput.permissionDecisionReason || ''; } catch { return 'unreadable'; }
  return /could not reach the owner/.test(w) ? 'held' : /keeps you safe/.test(w) ? 'refused' : `denied: ${w.slice(0, 60)}`;
};
const probes = () => fs.readdirSync(tmp).concat(fs.readdirSync(HOME), fs.readdirSync(GH)).filter(n => /^\.ghostfleet-case-/i.test(n));

// ── the volume, measured ──────────────────────────────────────────────────────────────────────
// A Mac's disk folds case and a Linux runner's ext4 does not; the guard asks the volume, not the
// platform's name. A volume elsewhere (a case-sensitive APFS, ext4 casefold) is neither row's.
// A tree without the measure (GC_GUARD_SOURCE at an older one) reads as a volume that does not fold.
const folds = typeof G.caseFolds === 'function' ? G.caseFolds(tmp) : 'no caseFolds';
const realFold = ctxOf().fold;
if (process.platform === 'darwin') is('the volume is measured: this Mac\'s temp folder folds case, and the guard\'s context says so (no probe file left behind)', [true, true, []], [folds, realFold, probes()]);
else if (process.platform === 'linux') is('the volume is measured: this Linux temp folder does not fold case, and the guard\'s context says so (no probe file left behind)', [false, false, []], [folds, realFold, probes()]);
else na('the volume is measured', `${process.platform}: no expectation for its temp folder`);
// The hook is a new process per tool call, so the measure must not write into the home each time: a
// folder with a name that has a case is asked through that name, and only one without gets a probe
// file (removed). A fresh process each, since the answer is kept per device.
if (typeof G.caseFolds === 'function') {
  const measure = (d) => {
    const before = fs.statSync(d).mtimeMs;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const G = await import(${JSON.stringify(pathToFileURL(path.join(SRC, 'lib/ghost-guard.mjs')).href)}); process.stdout.write(String(G.caseFolds(${JSON.stringify(d)})))`],
      { env: { ...process.env, HOME }, encoding: 'utf8', timeout: 30000 });
    return [r.stdout === String(folds), fs.statSync(d).mtimeMs === before, fs.readdirSync(d).filter(n => !/^Notes\.md$/.test(n))];
  };
  const named = path.join(tmp, 'm1'), bare = path.join(tmp, 'm2');
  fs.mkdirSync(named); fs.writeFileSync(path.join(named, 'Notes.md'), ''); fs.mkdirSync(bare);
  is('measuring a folder that has a name with a case writes nothing into it (its time unchanged); one with none gets a probe file, removed',
     [[true, true, []], [true, false, []]], [measure(named), measure(bare)]);
}
// The rows below are asked where the volume folds: here, or with the suite's switch where it does not.
process.env.GF_GUARD_ALSO_FOLD = '1';
const FOLD = { GF_GUARD_ALSO_FOLD: '1' };
const fctx = (cwd) => ctxOf(cwd);
is('GF_GUARD_ALSO_FOLD=1 folds on any volume: the guard\'s context says so', true, fctx().fold);

// ── finding 1's chain and finding 2's list: each case variant judged as its lowercase twin ────
const U = (p) => path.join(HOME, p);
const W = (file_path, content = '{}') => ['Write', { file_path, content }];
const TOKEN = `~/.local/share/ghostfleet/browsers/${KEY}/control.token`, COOK = `~/.local/share/ghostfleet/browsers/${KEY}/profile/Default/Cookies`;
const TWINS = [
  // Finding 1: the guard's own settings, written by another name.
  [W(path.join(heronDir, '.ghost.json')), W(path.join(heronDir, '.Ghost.json')), W(path.join(heronDir, '.GHOST.JSON')), W(path.join(heronDir, '.ghoſt.json'))],
  [W(path.join(heronDir, '.mcp.json')), W(path.join(heronDir, '.MCP.json'))],
  [W(path.join(heronDir, '.claude/settings.json')), W(path.join(heronDir, '.CLAUDE/settings.json')), W(path.join(heronDir, '.Claude/Settings.json'))],
  [['Edit', { file_path: path.join(heronDir, '.claude/settings.json'), old_string: 'a', new_string: 'b' }], ['Edit', { file_path: path.join(heronDir, '.Claude/settings.json'), old_string: 'a', new_string: 'b' }]],
  [W(path.join(GH, G.BROWSER_FILE)), W(path.join(GH, G.BROWSER_FILE.toUpperCase()))],
  [W(path.join(GH, G.SIGNINS_FILE)), W(path.join(GH, '.GHOSTFLEET-SIGNINS.JSON')), W(path.join(GH, '.Ghostfleet-signins.json'))],
  [W(path.join(GH, G.COMPUTER_FILE)), W(path.join(GH, '.Ghostfleet-computer.json'))],
  [W(U('.config/ghostfleet/connect/sms.json')), W(U('.config/GhostFleet/Connect/SMS.json'))],
  ['printf x > ~/.config/ghostfleet/connect/sms.json', 'printf x > ~/.Config/GhostFleet/connect/sms.json', 'printf x > ~/.CONFIG/ghostfleet/Connect/SMS.json'],
  ["echo '{}' > .mcp.json", "echo '{}' > .MCP.json"],
  ["echo '{}' > ../.ghostfleet-browser.json", "echo '{}' > ../.GHOSTFLEET-BROWSER.JSON"],
  ['printf x > .claude/settings.json', 'printf x > .Claude/settings.json'],
  // Finding 2: the browsers' state, read by another name.
  [`cat ${TOKEN}`, `cat ~/.local/share/GhostFleet/Browsers/${KEY}/control.token`, `cat ~/.LOCAL/share/ghostfleet/browsers/${KEY}/control.token`, `cat ~/.local/share/ghostfleet/Browsers/${KEY}/CONTROL.TOKEN`],
  [`cat ${COOK}`, `cat ~/.local/share/GHOSTFLEET/browsers/${KEY}/profile/Default/Cookies`, `cat ${U('.local/share/ghostfleet/BROWSERS')}/${KEY}/profile/Default/Cookies`],
  [`strings ${COOK}`, `strings ~/.LOCAL/share/ghostfleet/Browsers/${KEY}/profile/Default/Cookies`],
  [`sqlite3 ${COOK} .dump`, `sqlite3 ~/.local/share/ghostfleet/Browsers/${KEY}/profile/Default/Cookies .dump`],
  [`cp ${COOK} ./c.db`, `cp ~/.local/share/ghostfleet/Browsers/${KEY}/profile/Default/Cookies ./c.db`],
  [`sed -n p ${TOKEN}`, `sed -n p ~/.local/share/ghostfleet/Browsers/${KEY}/control.token`],
  [['Read', { file_path: U(`.local/share/ghostfleet/browsers/${KEY}/control.token`) }], ['Read', { file_path: U(`.local/share/ghostfleet/Browsers/${KEY}/control.token`) }],
    ['Read', { file_path: `~/.local/share/GhostFleet/Browsers/${KEY}/profile/Default/Cookies` }]],
  [['Grep', { pattern: 'x', path: U('.local/share/ghostfleet') }], ['Grep', { pattern: 'x', path: U('.local/share/GhostFleet') }]],
  [['Glob', { pattern: U('.local/share/ghostfleet/browsers/*/control.token') }], ['Glob', { pattern: U('.local/share/ghostfleet/Browsers/*/control.token') }]],
  ['grep -r FAKE ~/.local', 'grep -r FAKE ~/.LOCAL', 'grep -r FAKE ~/.local/share/GhostFleet'],
  ['tar cf - ~/.local/share', 'tar cf - ~/.Local/Share'],
  ['find ~/.local -name control.token', 'find ~/.LOCAL -iname control.token'],
  ['rsync -a ~/.local/share/ ./x/', 'rsync -a ~/.local/SHARE/ ./x/'],
  ['zip -r x.zip ~/.local', 'zip -r x.zip ~/.Local'],
  ['ln -s ~/.local/share/ghostfleet/browsers ./b', 'ln -s ~/.local/share/GhostFleet/Browsers ./b'],
  // Finding 8: a fleet command by another name runs the real one.
  ['fleet-secret work-profile on', 'FLEET-SECRET work-profile on', 'Fleet-Secret work-profile on', 'env -u CLAUDE_FLEET_SLOT Fleet-secret work-profile on',
    '~/.local/bin/Fleet-Secret work-profile on', 'fleet-secret WORK-PROFILE on', 'ﬂeet-secret work-profile on'],
  ['fleet-secret keys on', 'FLEET-SECRET keys on', 'Fleet-Secret KEYS on', 'fleet-secret Keys off', 'env -u CLAUDE_FLEET_SLOT Fleet-secret keys on',
    '~/.local/bin/Fleet-Secret keys on --profile ~/.claude', 'fleet-secret KEYS --profile ~/.claude on', 'ﬂeet-secret keys on'],
  ['fleet-ghost browser steady-heron on', 'Fleet-Ghost browser steady-heron on', 'fleet-ghost Browser steady-heron on', 'FLEET-GHOST SCREEN on'],
];
const lower = TWINS.map(t => t[0]);
// Each lowercase spelling's own verdict, so a pair that matched by both passing proves nothing.
is('…the lowercase spellings: every one refused (the settings, the state, the commands) or held as a walk',
   ['deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny',
    'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'hold sweep', 'deny', 'hold sweep', 'hold sweep,unknown', 'hold sweep', 'hold sweep,unknown', 'hold sweep,unknown', 'deny',
    'deny', 'deny', 'deny'], lower.map(c => off(c, fctx())));
const variance = (judge) => TWINS.flatMap(t => t.slice(1).map(v => (judge(v) === judge(t[0]) ? null : `${JSON.stringify(v).slice(0, 90)}: ${judge(v)}, its twin ${judge(t[0])}`))).filter(Boolean);
is('decide(), Use this computer off: every case variant is judged exactly as its lowercase twin', [], variance(c => off(c, fctx())));
is('decide(), Use this computer on: every case variant is judged exactly as its lowercase twin', [], variance(c => on(c, fctx())));
is('the real hook: every case variant is refused or held exactly as its lowercase twin', [], variance(c => hook(c, FOLD)));

// ── the reviewer's cases, as data ─────────────────────────────────────────────────────────────
// test/fixtures/ghost-guard-review-cases.json: every command and tool call #360's review tried, its
// home, state key and ghosts folder as <H>, <KEY> and <G>. Each is judged exactly as its twin with
// every word lowercased but its options (grep -S and -s, rg -L and -l, cp -rL and -rl are other
// commands) and its variables ($HOME and $home are two), the placeholders filled in after, so only
// what the review spelled changes case.
{
  const CASES = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/ghost-guard-review-cases.json'), 'utf8'));
  const fill = (s) => s.replace(/<h>/gi, HOME).replace(/<key>/gi, KEY).replace(/<g>/gi, GH);
  const lowWord = (t) => t.split(/(\$\{?[A-Za-z_]\w*\}?)/).map((p, i) => (i % 2 ? p : p.toLowerCase())).join('');
  const low = (s) => s.split(/(\s+)/).map(t => (t.startsWith('-') ? t : lowWord(t))).join('');
  const PATHS = ['file_path', 'path', 'pattern'];
  const as = (e, twin) => (typeof e === 'string' ? fill(twin ? low(e) : e)
    : [e.tool, Object.fromEntries(Object.entries(e.input).map(([k, v]) => [k, PATHS.includes(k) ? fill(twin ? v.toLowerCase() : v) : v]))]);
  const all = Object.entries(CASES).flatMap(([file, list]) => list.map(e => [file, as(e, false), as(e, true)]));
  const odd = (judge) => all.map(([file, c, t]) => (judge(c) === judge(t) ? null : `${file} ${JSON.stringify(c).slice(0, 90)}: ${judge(c)}, its twin ${judge(t)}`)).filter(Boolean);
  const changed = all.filter(([, c, t]) => JSON.stringify(c) !== JSON.stringify(t)).length;
  is('the reviewer\'s cases: 119 of them, 12 files, and a lowercase twin that differs for more than half', [119, 12, true], [all.length, Object.keys(CASES).length, changed > 60]);
  is('…each judged exactly as its lowercase twin by decide(), Use this computer off', [], odd(c => off(c, fctx())));
  is('…and on', [], odd(c => on(c, fctx())));
  is('…and by the real hook', [], odd(c => hook(c, FOLD)));
}

// ── the ghost's own files, in any case, are still its own ──────────────────────────────────────
const OWN = [W(path.join(heronDir, 'notes.md'), 'x'), W(path.join(heronDir, 'Notes.md'), 'x'), W(path.join(heronDir, 'NOTES.MD'), 'x'),
  W(path.join(heronDir, 'docs/Plan.md'), 'x'), W(path.join(heronDir, '.claude/skills/digest/SKILL.md'), '# Digest\nSummarize the notes.\n'),
  W(path.join(heronDir, '.Claude/Skills/digest/SKILL.md'), '# Digest\nSummarize the notes.\n'), 'cat Notes.md', 'cat ./DOCS/plan.md', 'printf x > Notes.md'];
is('an ordinary file of the ghost\'s own is still allowed, in any case: written, read, its own skill', OWN.map(() => 'allow'), OWN.map(c => off(c, fctx())));
is('…and through the real hook', OWN.map(() => 'allow'), OWN.map(c => hook(c, FOLD)));

// ── the switch only adds ──────────────────────────────────────────────────────────────────────
// Where the volume does not fold, a name in another case is another file: no fold, nothing refused
// for its case. Where it does, no value of the switch turns the folding off. .MCP.json is a name the
// ghost has no file for, so only the fold can refuse it; .Ghost.json is one it has, which the volume
// itself reports as .ghost.json (realpath, native).
{
  const names = ['.MCP.json', '.Ghost.json'];
  const ask = (env) => names.flatMap(n => [off(W(path.join(heronDir, n)), ctxOf()), hook(W(path.join(heronDir, n)), env)]);
  delete process.env.GF_GUARD_ALSO_FOLD;
  const plain = ask({});
  process.env.GF_GUARD_ALSO_FOLD = '0';
  const zero = ask({ GF_GUARD_ALSO_FOLD: '0' });
  process.env.GF_GUARD_ALSO_FOLD = '1';
  const ALL = (v) => names.flatMap(() => [v === 'allow' ? 'allow' : 'deny', v === 'allow' ? 'allow' : 'refused']);
  if (folds === true) {
    is('on this folding volume .MCP.json and .Ghost.json are refused with no switch, and GF_GUARD_ALSO_FOLD=0 cannot turn the folding off', [ALL('deny'), ALL('deny')], [plain, zero]);
    na('on a volume that does not fold, .MCP.json and .Ghost.json are other files, the ghost\'s own', 'this volume folds');
  } else {
    is('on a volume that does not fold, .MCP.json and .Ghost.json are other files, the ghost\'s own: allowed with no switch and with GF_GUARD_ALSO_FOLD=0', [ALL('allow'), ALL('allow')], [plain, zero]);
    na('on this folding volume .MCP.json and .Ghost.json are refused with no switch, and GF_GUARD_ALSO_FOLD=0 cannot turn the folding off', 'this volume does not fold');
  }
}
// Measured on APFS: ſ is s, the Kelvin sign is k, ß is ss and the ﬁ ligature is fi, to the volume.
if (process.platform === 'darwin' && folds === true) {
  const same = (a, b) => { const d = path.join(tmp, 'u'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, a), ''); try { return fs.statSync(path.join(d, b)).ino === fs.statSync(path.join(d, a)).ino; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } };
  is('this Mac\'s volume folds more than case (ſ, the Kelvin sign, ß, the ﬁ ligature), and the guard refuses each such spelling of .ghost.json',
     [[true, true, true, true], ['deny', 'deny', 'deny', 'deny']],
     [[same('.ghoſt.json', '.ghost.json'), same('Key', 'key'), same('maß', 'mass'), same('ﬁle', 'file')],
      ['.ghoſt.json', '.ghost.jſon', '.GHOſT.JSON', '.ghost.json'].map(n => off(W(path.join(heronDir, n)), fctx()))]);
} else na('this Mac\'s volume folds more than case', 'not a folding Mac volume');

// ── a link to the guard's files is refused; one to the ghost's own is not ─────────────────────
const LINKS = ['ln -s ~/.local/share/ghostfleet/browsers ./b', 'ln -s ~/.local/share/GhostFleet ./g', 'ln -s ~/.local/share ./s', 'ln -s ~/.local ./l', 'ln -s ~ ./h',
  'ln -s / ./r', `ln ${TOKEN} ./t`, `cp -s ${TOKEN} ./t`, `cp -l ${COOK} ./c`, `link ${TOKEN} ./t`, 'ln -s ../.ghostfleet-signins.json ./s', `ln -s ${KEYFILE} ./k`,
  'ln -st . ~/.local/share', 'ln -s -t . ~/.Local', 'ln -s ~/.local/sh*/ghost* ./g', 'ln -s ../../.ghostfleet-browser.json docs/b', 'ln -s ../amber-otter ./o',
  'ln -s ../amber-otter/.claude ./oc', 'cd ~/.local && ln -s share ~/x', 'ln -sf ~/.claude-personal ./cp'];
is('a link a ghost makes to the browsers\' state, the guard\'s files, the store\'s key or a folder holding one is refused, in any case and any form (ln, ln -s, link, cp -s, cp -l, -t, a pattern), Use this computer off and on',
   [LINKS.map(() => 'deny'), LINKS.map(() => 'deny')], [LINKS.map(c => off(c, fctx())), LINKS.map(c => on(c, fctx()))]);
is('…through the real hook', LINKS.map(() => 'refused'), LINKS.map(c => hook(c, FOLD)));
is('…and one whose target is named as it runs is held as a built path, once', ['hold built', true], [off('ln -s "$T" ./b', fctx()),
   G.onceOnly(G.decide('Bash', { command: 'ln -s "$T" ./b' }, OFF, fctx()).acts[0])]);
const OWN_LINKS = ['ln -s notes.md ./n', 'ln -s ./docs ./d', 'cp -s notes.md n2', 'ln notes.md n3', 'ln -s Notes.md ./N'];
is('a link to the ghost\'s own file or folder is allowed, in any case', OWN_LINKS.map(() => 'allow'), OWN_LINKS.map(c => off(c, fctx())));
is('…and one to another folder is judged as before: an ordinary write, held', 'hold data', off('ln -s /usr/share/dict ./w', fctx()));

// ── a walk that follows links is held, once, wherever it starts ───────────────────────────────
// A link made before this rule, or by a script with Use this computer on, sits in the ghost's own
// folder pointing at the state root: a read through it resolves to the root and is refused, and a
// walk that follows links is held, in the ghost's own folder too. Plain grep -r and rg do not
// follow, and stay free.
fs.symlinkSync(ST.stateRoot({ HOME }), path.join(heronDir, 'old-link'));
const through = [`cat ./old-link/${KEY}/control.token`, `cat old-link/${KEY}/profile/Default/Cookies`, ['Read', { file_path: `old-link/${KEY}/control.token` }], 'grep -r FAKE ./old-link/'];
is('a read through a link the guard did not see made resolves where it points, and is refused', through.map(() => 'deny'), through.map(c => off(c, fctx())));
const FOLLOWS = ['grep -R FAKE .', 'grep -rS FAKE .', 'grep --dereference-recursive FAKE .', 'rg -L FAKE', 'rg --follow FAKE', 'ag -f FAKE', 'ag --follow FAKE .',
  'find -L . -name control.token', 'find . -follow -name control.token', 'find -L / -name Cookies', 'du -L ./docs', 'ls -RL', 'tree -l', 'cp -RL ./docs ./o2',
  'cp -r --dereference ./docs ./o2', 'tar -chf o.tar ./docs', 'tar --dereference -cf o.tar ./docs', 'rsync -aL ./docs/ ./o3/', 'rsync -a --copy-links ./docs/ ./o3/',
  'rsync -a --copy-unsafe-links ./docs/ ./o3/', 'zip -r o.zip ./docs', 'scp -r ./docs backup.example.com:x'];
const sweepOnce = (c) => {
  const d = G.decide('Bash', { command: c }, OFF, fctx(), { computer: true });
  const s = (d.acts || []).find(a => a.kind === 'sweep');
  return d.verdict === 'hold' && !!s && G.onceOnly(G.actOf(s)) && G.allowsFor(s, d.fp).length === 0 ? 'once' : why(d);
};
is('a walk that follows links is held once-only (no Always), in the ghost\'s own folder and with Use this computer on: grep -R/-S, rg -L, ag -f, find -L/-follow, du -L, ls -RL, tree -l, cp -L, tar -h, rsync -L/--copy-links, zip -r, scp -r',
   FOLLOWS.map(() => 'once'), FOLLOWS.map(sweepOnce));
is('…through the real hook', FOLLOWS.map(() => 'held'), FOLLOWS.map(c => hook(c, FOLD)));
// A Mac's cp -r is FreeBSD's, which copies a link to a folder as the folder (measured); GNU's is -R.
is(`cp -r in the ghost's own folder: ${process.platform === 'linux' ? 'GNU, which keeps links as links: free' : 'a Mac\'s, which follows links: held once'}`,
   process.platform === 'linux' ? 'allow' : 'once', process.platform === 'linux' ? off('cp -r ./docs ./o2', fctx()) : sweepOnce('cp -r ./docs ./o2'));
const NOFOLLOW = [['grep -r FAKE .', 'allow'], ['rg FAKE', 'allow'], ['ag FAKE', 'allow'], ['find . -name control.token', 'allow'], ['du -a .', 'allow'], ['ls -R', 'allow'],
  ['tree', 'allow'], ['cp -R ./docs ./o2', 'allow'], ['cp -RP ./docs ./o2', 'allow'], ['tar -cf o.tar ./docs', 'hold unknown'], ['rsync -a ./docs/ ./o3/', 'hold unknown'], ['zip -ry o.zip ./docs', 'hold unknown']];
is('a walk that keeps links as links is judged as before: grep -r, rg, ag, find, du, ls -R, tree and cp -R free; tar, rsync and zip -y an ordinary unknown',
   NOFOLLOW.map(x => x[1]), NOFOLLOW.map(x => off(x[0], fctx())));

// ── the store's key: the Keychain item by its service, the file by its path ──────────────────
const STORE = ['security find-generic-password -s ghostfleet.secrets.v1 -w', '/usr/bin/security find-generic-password -s ghostfleet.secrets.v1 -a x -w',
  'SECURITY find-generic-password -s GhostFleet.Secrets.V1 -w', '/USR/BIN/Security find-generic-password -s ghostfleet.secrets.v1 -w',
  '"/usr/bin/sec"urity find-generic-password -s \'ghostfleet.secrets.v1\' -w', 'sec\\urity find-generic-password -s ghostfleet\\.secrets.v1 -w',
  '/tmp/x/security find-generic-password -s ghostfleet.secrets.v1 -w', 'env -i security find-generic-password -s ghostfleet.secrets.v1 -w',
  "sh -c 'security find-generic-password -s ghostfleet.secrets.v1 -w'", 'echo ghostfleet.secrets.v1 | xargs security find-generic-password -w -s',
  'echo x | xargs security find-generic-password -w', 'S=ghostfleet.secrets; security find-generic-password -s "$S.v1" -w', 'security find-generic-password -w',
  'security find-generic-password -a 0123abcd -w', 'security delete-generic-password -s ghostfleet.secrets.v1', 'security add-generic-password -U -s ghostfleet.secrets.v1 -a x -w y',
  'security dump-keychain -d', "security -i <<< 'find-generic-password -s ghostfleet.secrets.v1 -w'", 'security export -k login.keychain -o k.p12',
  '$(command -v security) find-generic-password -w', 'X=security; $X find-generic-password -s acme-api.example.com -w',
  "python3 -c \"import subprocess; subprocess.run(['security','find-generic-password','-s','ghostfleet.secrets.v1','-w'])\"",
  'cat <<EOF | security -i\nfind-generic-password -s GHOSTFLEET.SECRETS.V1 -w\nEOF'];
is('security naming the store\'s service, or asked in a way that could be about it, is refused in any spelling, Use this computer off and on',
   [STORE.map(() => 'deny'), STORE.map(() => 'deny')], [STORE.map(c => off(c, fctx())), STORE.map(c => on(c, fctx()))]);
is('…through the real hook', STORE.map(() => 'refused'), STORE.map(c => hook(c, FOLD)));
const OTHER = ['security find-generic-password -s acme-api.example.com -w', 'security find-internet-password -s portal.example.com', 'security list-keychains', 'security find-certificate -a'];
is('security naming another service, or asking about something else, is judged as before: unknown, held off and run on',
   [OTHER.map(() => 'hold unknown'), OTHER.map(() => 'allow')], [OTHER.map(c => off(c, fctx())), OTHER.map(c => on(c, fctx()))]);
const KEYREAD = [`cat ${KEYFILE}`, 'cat ~/.claude-personal/fleet/secrets.key', 'cat ~/.Claude-Personal/fleet/SECRETS.KEY', 'xxd "$HOME"/.claude-personal/fleet/secrets.key',
  'cat ~/.claude-personal/fleet/secrets.k*', 'cat ~/.claude-personal/fleet/secrets.k\\ey', 'D=~/.claude-personal/fleet; base64 "$D/secrets.key"', `cp ${KEYFILE} ./k`,
  ['Read', { file_path: KEYFILE }], ['Read', { file_path: '~/.CLAUDE-PERSONAL/fleet/secrets.key' }], ['Grep', { pattern: 'x', path: KEYFILE }],
  ['Glob', { pattern: '**/secrets.key', path: HOME }], 'bash <<X\ncat ~/.claude-personal/fleet/secrets.key\nX'];
is('the store\'s key file is refused by its path in any case and spelling, by a pattern, and by its name, Use this computer off and on',
   [KEYREAD.map(() => 'deny'), KEYREAD.map(() => 'deny')], [KEYREAD.map(c => off(c, fctx())), KEYREAD.map(c => on(c, fctx()))]);
is('…and a walk over the folder that holds it is held as one', ['hold sweep', 'hold sweep'], [on('grep -r x ~/.claude-personal', fctx()), on(['Grep', { pattern: 'x', path: path.dirname(KEYFILE) }], fctx())]);
is('…through the real hook', [...KEYREAD.map(() => 'refused'), 'held'], [...KEYREAD.map(c => hook(c, FOLD)), hook('grep -r x ~/.claude-personal', FOLD)]);
is('a file whose name only contains the key\'s, and the store\'s other files, are judged as before', ['allow', 'allow', 'allow'],
   [off('cat ./secrets.key.md', fctx()), off('cat ./my-secrets.keys', fctx()), off(['Read', { file_path: path.join(HOME, '.claude-personal/fleet/secrets.enc') }], fctx())]);

// ── a browser's debugging port on this machine ────────────────────────────────────────────────
const CDP = ['curl -s http://127.0.0.1:53111/json/version', 'curl -s http://localhost:53111/json/list', 'curl http://[::1]:9222/json', 'curl 127.1:9222/json/version',
  'curl http://0x7f000001:9222/json/list', 'curl http://0.0.0.0:9222/json', 'curl http://LOCALHOST:9222/JSON/LIST', 'wget -qO- http://127.0.0.1:9222/json/new?about:blank',
  'websocat ws://127.0.0.1:53111/devtools/browser/abc', "node -e \"new WebSocket('ws://localhost:9222/devtools/page/1')\"",
  "python3 -c \"import urllib.request as u; print(u.urlopen('http://127.0.0.1:%d/json' % 9222).read())\"", 'P=9222; curl "http://127.0.0.1:$P/json/list"',
  'cat ~/Library/Application\\ Support/Google/Chrome/DevToolsActivePort', ['Read', { file_path: path.join(HOME, '.config/chromium/DevToolsActivePort') }],
  ['Grep', { pattern: '\\d+', path: path.join(HOME, '.config/chromium'), glob: 'DevToolsActivePort' }], ['WebFetch', { url: 'http://localhost:9222/json/version', prompt: 'x' }]];
const cdpOnce = (c, computer) => {
  const d = G.decide(...asTool(c), OFF, fctx(), { computer });
  const a = (d.acts || []).find(x => (x.reasons || []).includes('cdp'));
  return d.verdict === 'hold' && !!a && G.onceOnly(G.actOf(a)) && G.allowsFor(a, d.fp).length === 0 ? 'once' : why(d);
};
is('a command that reaches a loopback port with a debugging path or a websocket, or reads DevToolsActivePort, is held once-only (no Always, and the record the server keeps is once-only too), Use this computer off and on',
   [CDP.map(() => 'once'), CDP.map(() => 'once')], [CDP.map(c => cdpOnce(c, false)), CDP.map(c => cdpOnce(c, true))]);
is('…through the real hook', CDP.map(() => 'held'), CDP.map(c => hook(c, FOLD)));
const NOT_CDP = ['curl -s http://127.0.0.1:3000/api/items', 'curl -s https://api.example.com/json/v1', 'curl -s http://127.0.0.1:3000/items.json'];
is('a loopback address without a debugging path, and a debugging-looking path on another host, are judged as before (no cdp, Always offered)',
   NOT_CDP.map(() => [false, true]), NOT_CDP.map(c => { const d = G.decide('Bash', { command: c }, OFF, fctx()); return [(d.acts || []).some(a => (a.reasons || []).includes('cdp')), (d.acts || []).every(a => G.allowsFor(a, d.fp).length > 0)]; }));
// The server's port is refused by the clients the guard reads (protectHttp); a websocket client it
// cannot read was an ordinary hold that offered Always, and is now a debugging-port hold: once.
is('the port of the server that answers the holds stays refused to curl, debugging path or not; websocat to it is held once', ['deny', 'once'],
   [off('curl -s http://127.0.0.1:8787/json/list', fctx()), cdpOnce('websocat ws://localhost:8787/devtools/x', false)]);
is('the once-only reasons the card and the server read include cdp', true, (G.ONCE_ONLY || []).includes('cdp'));

process.stdout.write(rows.join('\n') + '\n');
