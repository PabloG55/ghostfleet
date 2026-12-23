// test/helpers/disk-check.mjs — one low-disk warning for a machine, what it names, and the spawn
// that is refused before it makes anything (lib/disk.mjs, bin/fleet-governor disk_tick,
// bin/fleet-clean --list, bin/fleet-spawn). Rows: name<US>want<US>got.
//
// A MACHINE OF ITS OWN: a HOME with two profiles and three projects, their three tmux servers, real
// repos and worktrees, and the real governors run one pass at a time. The space there is comes from
// CLAUDE_FLEET_DISK_FREE, never from filling a disk. `gh`, `docker` and `du` are stand-ins; `du`
// passes through to the real one except where a row is about a slow one.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const flat = (s) => String(s).replace(/\n/g, '⏎');
const row = (name, want, got) => console.log(`${name}\x1f${flat(want)}\x1f${flat(got)}`);
// In /tmp by name: its tmux sockets are under here, and macOS's own temp dir leaves too little of the
// 104 bytes a socket path may have.
const dir = fs.realpathSync(fs.mkdtempSync('/tmp/gfdisk.'));
reapTmux(dir);
const home = `${dir}/home`, code = `${dir}/code`, stub = `${dir}/stub`, conf = `${home}/.config/ghostfleet`;
const FREE = `${dir}/free`, CLOCK = `${dir}/clock`, LOG = `${dir}/ran`;
const work = `${home}/.claude/fleet`, personal = `${home}/.claude-personal/fleet`;
for (const d of [conf, code, stub, work, personal, `${dir}/tmux`]) fs.mkdirSync(d, { recursive: true });
const write = (f, s, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); if (mode) fs.chmodSync(f, mode); };
const which = (c) => spawnSync('/bin/sh', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim();
const free = (gb) => fs.writeFileSync(FREE, String(Math.round(gb * 1e9)));

// This process asks lib/disk.mjs too, so it is on that machine as well.
for (const k of Object.keys(process.env)) if (/^(CLAUDE_|GHOSTFLEET_|XDG_|TMUX$|TMUX_PANE$)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, TMUX_TMPDIR: `${dir}/tmux`, PATH: `${stub}:${root}/bin:${process.env.PATH}`, CLAUDE_FLEET_DISK_FREE: FREE,
  CLAUDE_FLEET_GOV_CLOCK: CLOCK, CLAUDE_FLEET_PORTS_EVERY: '0', CLAUDE_FLEET_LIMIT_EVERY: '0', CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_AWAKE: 'off',
  GIT_CONFIG_GLOBAL: `${dir}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1' });
write(`${dir}/gitconfig`, '[user]\n name = t\n email = t@t\n[init]\n defaultBranch = main\n');
free(50);
fs.writeFileSync(CLOCK, '1000000\n');
const D = await import(pathToFileURL(path.join(root, 'lib/disk.mjs')));

const run = (cmd, args, opt = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000, ...opt }); return { rc: r.status, out: r.stdout || '', err: r.stderr || '', all: (r.stdout || '') + (r.stderr || '') }; };
const git = (d, ...a) => { const r = run('git', ['-C', d, ...a]); if (r.rc !== 0) throw new Error(`git ${a.join(' ')}: ${r.err}`); return r.out.trim(); };

const repo = `${code}/acme-api`;
let server = null;
try {
  // ── the machine ────────────────────────────────────────────────────────────
  write(`${conf}/projects`, `acme-api\t${repo}\twork\nbilling-svc\t${code}/billing-svc\twork\n`);
  write(`${conf}/projects.personal`, `acme-web\t${code}/acme-web\tpersonal\n`);
  const FLEETS = [['cf-acme-api', work], ['cf-billing-svc', work], ['cf-personal-acme-web', personal]];
  for (const p of ['acme-api', 'billing-svc', 'acme-web']) {
    git(code, 'init', '-q', '--bare', `${dir}/remote/${p}.git`);
    git(code, 'init', '-q', `${code}/${p}`);
    write(`${code}/${p}/README.md`, 'hello\n');
    write(`${code}/${p}/.gitignore`, '.worktrees/\n');
    git(`${code}/${p}`, 'add', '-A'); git(`${code}/${p}`, 'commit', '-qm', 'one');
    git(`${code}/${p}`, 'remote', 'add', 'origin', `${dir}/remote/${p}.git`);
    git(`${code}/${p}`, 'push', '-q', '-u', 'origin', 'main'); git(`${code}/${p}`, 'remote', 'set-head', 'origin', 'main');
  }
  for (const [sock] of FLEETS) run('tmux', ['-L', sock, '-f', '/dev/null', 'new-session', '-d', '-s', 'master', '-c', dir, 'exec sleep 600']);
  write(`${stub}/du`, `#!/bin/sh\ncase "$*" in *old-nav*) [ -f ${dir}/slow ] && exec sleep 30 ;; esac\nexec ${which('du')} "$@"\n`, 0o755);
  write(`${stub}/docker`, '#!/bin/sh\nexit 1\n', 0o755);
  write(`${stub}/node`, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${LOG}\nexec ${process.execPath} "$@"\n`, 0o755);
  // Closed pull requests, with the commit each ended on. The other question gh is asked (fleet-merged's,
  // with --jq) is answered by the cache written below, which is fresh.
  write(`${stub}/gh`, `#!/bin/sh\ncase "$*" in *headRefOid*acme-api*|*acme-api*headRefOid*) cat ${dir}/prs.json ;; *) exit 1 ;; esac\n`, 0o755);

  // ── the worktrees: one that could go, and beside it each reason one may not ──
  const wt = (n) => `${repo}/.worktrees/${n}`;
  const prs = [], merged = [];
  const make = (n, { push = true, gone = true, pr = '', kb = 64, commit = true } = {}) => {
    git(repo, 'worktree', 'add', '-q', '-b', `feat/${n}`, wt(n), 'main');
    if (!commit) return;
    write(`${wt(n)}/${n}.bin`, Buffer.alloc(kb * 1024, n)); git(wt(n), 'add', '-A'); git(wt(n), 'commit', '-qm', n);
    if (push) git(wt(n), 'push', '-q', '-u', 'origin', `feat/${n}`);
    if (pr) { prs.push({ headRefName: `feat/${n}`, number: 70 + prs.length, state: pr, headRefOid: git(wt(n), 'rev-parse', 'HEAD') }); if (pr === 'MERGED') merged.push(`feat/${n}\x1f${70 + prs.length - 1}\x1fMERGED`); }
    // A squash-merge deletes the branch on the remote: what is here is then on no remote at all.
    if (push && pr && gone) { git(repo, 'update-ref', '-d', `refs/remotes/origin/feat/${n}`); }
  };
  make('fix-csv', { pr: 'MERGED', kb: 9000 });
  make('old-nav', { pr: 'CLOSED', kb: 6000, gone: false });
  make('spike', { commit: false });
  make('new-export', { kb: 12000 });
  for (const n of ['dirty', 'later', 'live', 'asleep', 'locked']) make(n, { pr: 'MERGED' });
  make('unpushed', { push: false });
  write(`${wt('dirty')}/notes.txt`, 'not committed\n');
  write(`${wt('later')}/more.txt`, 'after the merge\n'); git(wt('later'), 'add', '-A'); git(wt('later'), 'commit', '-qm', 'after the merge');
  run('tmux', ['-L', 'cf-billing-svc', 'new-session', '-d', '-s', 'live', '-c', wt('live'), 'exec sleep 600']);
  // Asleep in the OTHER profile, whose fleet dir fleet-clean does not read.
  write(`${personal}/cf-personal-acme-web.asleep.asleep`, `1000\tabc\t${wt('asleep')}\t60\n`);
  git(repo, 'worktree', 'lock', wt('locked'));
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/acme-api.git');
  write(`${dir}/prs.json`, JSON.stringify(prs));
  const cache = () => { const t = `${work}/prs.acme_acme-api`; write(t, merged.join('\n') + '\n'); };
  cache();

  // ── what fleet-clean says, and that asking it changes nothing ───────────────
  const list = () => run(`${root}/bin/fleet-clean`, ['-s', 'cf-acme-api', '--list'], { cwd: repo, env: { ...process.env, CLAUDE_FLEET_DIR: work } });
  const before = [git(repo, 'worktree', 'list'), git(repo, 'for-each-ref')].join('\n');
  const said = list();
  row('fleet-clean --list prints records and nothing else', 'yes', said.out && said.out.trim().split('\n').every(l => l.split('\t').length === 3 && l.startsWith('/')) ? 'yes' : `no: ${said.all.slice(0, 300)}`);
  row('...the same worktrees its dry run would remove', run(`${root}/bin/fleet-clean`, ['-s', 'cf-acme-api'], { cwd: repo, env: { ...process.env, CLAUDE_FLEET_DIR: work } }).out.split('\n').map(l => /^ {2}remove (\S+)/.exec(l)?.[1]).filter(Boolean).sort().join(' '),
    said.out.trim().split('\n').map(l => path.basename(l.split('\t')[0])).sort().join(' '));
  row('...and it changed nothing', 'same', [git(repo, 'worktree', 'list'), git(repo, 'for-each-ref')].join('\n') === before ? 'same' : 'changed');
  row('...and it will not run with --go', '1', run(`${root}/bin/fleet-clean`, ['-s', 'cf-acme-api', '--list', '--go'], { cwd: repo }).rc);

  // ── what a warning may name ─────────────────────────────────────────────────
  const devs = [fs.statSync(repo).dev];
  const found = () => D.reclaimable({ devs });
  let r = found();
  const why = (n, k = 'worktree') => { const i = r.all.find(x => x.name === n && x.kind === k); return i ? i.why : 'not named'; };
  row('named: its PR merged, and its branch is on no remote any more', 'PR #70 merged', why('fix-csv'));
  row('named: its PR was closed', 'PR #71 closed', why('old-nav'));
  row('named: nothing in it that main does not have', 'nothing beyond main', why('spike'));
  row('named: pushed, with no PR closed', 'pushed, not merged', why('new-export'));
  row('NOT named: uncommitted work', 'not named', why('dirty'));
  row('NOT named: unpushed work', 'not named', why('unpushed'));
  row('NOT named: a commit made after its PR merged', 'not named', why('later'));
  row('NOT named: a live session, on another fleet', 'not named', why('live'));
  row('NOT named: an asleep session, of another profile', 'not named', why('asleep'));
  row('NOT named: a worktree git has locked', 'not named', why('locked'));
  row('the ones whose work is over come first, each part by size', 'fix-csv old-nav spike new-export', r.items.map(i => i.name).join(' '));
  row('...with sizes read from the disk', 'yes', r.items.every(i => i.bytes > 0) && r.items[0]?.bytes > 9e6 && r.items[0].bytes < 11e6 ? 'yes' : JSON.stringify(r.items.map(i => i.bytes)));

  // Each of those reasons taken away: the same worktree is named, so it was the reason that kept it out.
  fs.unlinkSync(`${wt('dirty')}/notes.txt`);
  git(wt('later'), 'reset', '-q', '--hard', 'HEAD~1');
  run('tmux', ['-L', 'cf-billing-svc', 'kill-session', '-t', '=live']);
  fs.unlinkSync(`${personal}/cf-personal-acme-web.asleep.asleep`);
  git(repo, 'worktree', 'unlock', wt('locked'));
  git(repo, 'update-ref', 'refs/remotes/origin/feat/unpushed', git(wt('unpushed'), 'rev-parse', 'HEAD'));
  git(repo, 'branch', '-q', '--set-upstream-to=origin/feat/unpushed', 'feat/unpushed');
  r = found();
  for (const n of ['dirty', 'unpushed', 'later', 'live', 'asleep', 'locked']) row(`...and with that gone, '${n}' is named`, 'yes', why(n) === 'not named' ? 'no' : 'yes');
  row('at most five are named, and the rest are counted', '5 of 10', `${r.items.length} of ${r.total}`);
  row('...in the words too', 'and 5 more', /and \d+ more/.exec(D.rowText({ free: 7.4e9, limit: 10e9, items: r.items, total: r.total }))?.[0]);

  // ── a size that did not come in time ────────────────────────────────────────
  fs.writeFileSync(`${dir}/slow`, '');
  process.env.CLAUDE_FLEET_DISK_DU_S = '1';
  r = found();
  const slow = r.all.find(i => i.name === 'old-nav');
  row('a size that did not finish is "not measured", never 0', 'acme-api/old-nav (not measured, PR #71 closed)', D.itemText(slow));
  row('...and comes after the measured ones whose work is over', 'yes', r.all.filter(i => /merged|closed|beyond/.test(i.why) && i.why !== 'pushed, not merged').at(-1) === slow ? 'yes' : 'no');
  delete process.env.CLAUDE_FLEET_DISK_DU_S; fs.unlinkSync(`${dir}/slow`);

  // ── containers ──────────────────────────────────────────────────────────────
  const C = (id, label, binds, vols, project) => ({ Id: id.repeat(64), Name: `/${id}`, Config: { Labels: label ? { 'com.docker.compose.project.working_dir': label, 'com.docker.compose.project': project, 'com.docker.compose.project.config_files': `${dir}/compose.yaml` } : {} },
    Mounts: [...binds.map(s => ({ Type: 'bind', Source: s })), ...vols.map(v => ({ Type: 'volume', Name: v }))] });
  const inspect = [C('a', wt('fix-csv'), [], ['fix-csv_db', 'acme_db', 'shared'], 'fix-csv'), C('b', '', [`/host_mnt${wt('fix-csv')}/data`], []), C('c', '', ['/srv/other'], ['shared']), C('d', `${wt('gone')}`, [], ['x'], 'gone')];
  const V = (project, key) => ({ Name: `${project}_${key}`, Driver: 'local', CreatedAt: new Date().toISOString(), Labels: { 'com.docker.compose.project': project, 'com.docker.compose.volume': key }, Options: null });
  write(`${dir}/compose.yaml`, 'services:\n  db:\n    image: postgres\n');
  write(`${dir}/volumes.json`, JSON.stringify([V('fix-csv', 'db'), V('acme', 'db')]));
  write(`${dir}/inspect.json`, JSON.stringify(inspect));
  write(`${dir}/df.json`, JSON.stringify({ Containers: inspect.map((c, i) => ({ ID: c.Id.slice(0, 12), Size: `${i + 1}00MB (virtual 1.2GB)` })), Volumes: [{ Name: 'fix-csv_db', Size: '1.5GB' }, { Name: 'acme_db', Size: '40GB' }, { Name: 'shared', Size: '9GB' }] }));
  write(`${stub}/docker`, `#!/bin/sh\nprintf 'docker %s\\n' "$*" >> ${LOG}\ncase "$1" in info) echo ${dir}/not-here ;; ps) printf '%s\\n' ${inspect.map(c => c.Id).join(' ')} ;; inspect) cat ${dir}/inspect.json ;; volume) [ "$2" = inspect ] && cat ${dir}/volumes.json ;; system) cat ${dir}/df.json ;; *) exit 1 ;; esac\n`, 0o755);
  r = found();
  const box = r.all.filter(i => i.kind === 'docker');
  row('containers tied to a finished worktree by a label or a mount, with the volume that is provably its own, and no other', '2 containers and 1 volume of acme-api/fix-csv 1.8 GB (PR #70 merged)', box.map(D.itemText).join(' | '));
  row('...and docker is only ever asked, never told', 'context info inspect ps system df volume inspect', [...new Set(fs.readFileSync(LOG, 'utf8').split('\n').filter(l => l.startsWith('docker ')).map(l => (/^docker (system|volume)/.test(l) ? l.split(' ').slice(1, 3).join(' ') : l.split(' ')[1])))].sort().join(' '));
  write(`${stub}/docker`, '#!/bin/sh\necho "Cannot connect to the Docker daemon" >&2\nexit 1\n', 0o755);
  r = found();
  row('no docker running: the same list without them, and no error', '0 10', `${r.all.filter(i => i.kind === 'docker').length} ${r.total}`);

  // ── the governors ───────────────────────────────────────────────────────────
  let clock = 1000000;
  const gov = ([sock, fleet], { tick = true, ...env } = {}, ...args) => {
    if (tick) fs.writeFileSync(CLOCK, `${clock += 100}\n`);
    return run(`${root}/bin/fleet-governor`, ['-s', sock, '--once', '--no-resource', '--confirm', '0', ...args], { env: { ...process.env, CLAUDE_FLEET_DIR: fleet, CLAUDE_CONFIG_DIR: path.dirname(fleet), ...env } });
  };
  // Every governor looks for itself in a pass: the clock moves a minute on before each. That the
  // others are silent is then the machine's one state, and not only the stamp they share.
  const pass = () => FLEETS.map(f => gov(f).out).join('');
  const rows = () => FLEETS.flatMap(([s, f]) => { try { return fs.readFileSync(`${f}/${s}.inbox`, 'utf8').split('\n').filter(l => l.split('\t')[1] === '(disk)').map(l => ({ s, l })); } catch { return []; } });
  pass();
  row('50 GB free: nobody is told anything', '0', rows().length);
  free(7.4); const first = pass();
  row('7.4 GB free, two profiles and three projects: one row in one inbox', '1', rows().length);
  row('...a need-you, in the lead of the project with the most to free', 'cf-acme-api need-you', rows().map(x => `${x.s} ${x.l.split('\t')[2]}`).join(' '));
  row('...and the governor says so in its log', '1', first.split('\n').filter(l => l.includes('disk: told the lead of cf-acme-api')).length);
  console.error(`INBOX ROW: ${rows()[0]?.l}`);
  pass();
  row('a second pass of all three files none', '1', rows().length);
  free(11); pass(); free(7.4); pass();
  row('11 GB is above the limit but inside the margin: 7.4 GB again is no news', '1', rows().length);
  free(3.8); pass();
  row('3.8 GB is more than half of what was said: nothing', '1', rows().length);
  free(3.6); pass();
  row('3.6 GB is under half of it: said again', '2', rows().length);
  pass();
  row('...once', '2', rows().length);
  const said1 = () => D.readState()[0] || { items: [], total: 0 }, named = () => said1().items.map(i => i.name).sort().join(' '), were = named(), total = said1().total;
  run('tmux', ['-L', 'cf-billing-svc', 'new-session', '-d', '-s', 'taken', '-c', wt('old-nav'), 'exec sleep 600']);
  write(`${wt('dirty')}/new.txt`, 'x\n'); git(wt('later'), 'commit', '-q', '--allow-empty', '-m', 'more'); pass();
  row('a folder taken up since (a session, a change, a commit) goes off the open warning', 'asleep dirty fix-csv later old-nav > asleep fix-csv 3', `${were} > ${named()} ${total - said1().total}`);
  row('...with no second row for it, and the inbox says it as it is now', '2 no', `${rows().length} ${/old-nav/.test(run(`${root}/bin/fleet-inbox`, ['-s', 'cf-acme-api', '--peek'], { cwd: repo, env: { ...process.env, CLAUDE_FLEET_DIR: work, CLAUDE_FLEET_SLOT: 'master' } }).all.split('\n')[1]) ? 'yes' : 'no'}`);
  run('tmux', ['-L', 'cf-billing-svc', 'kill-session', '-t', '=taken']); fs.unlinkSync(`${wt('dirty')}/new.txt`); git(wt('later'), 'reset', '-q', '--hard', 'HEAD~1');
  free(30); const over = pass();
  row('30 GB: the warning is over', '1 0', `${over.split('\n').filter(l => l.includes('the low-disk warning is over')).length} ${D.openNow().length}`);
  free(7.4); pass();
  row('...and a new drop is said again', '3', rows().length);

  // ── the inbox ───────────────────────────────────────────────────────────────
  const inbox = () => run(`${root}/bin/fleet-inbox`, ['-s', 'cf-acme-api', '--peek'], { cwd: repo, env: { ...process.env, CLAUDE_FLEET_DIR: work, CLAUDE_FLEET_SLOT: 'master' } }).all;
  let box1 = inbox();
  console.error(`INBOX:\n${box1}`);
  row('fleet-inbox shows it first, as the machine\'s', 'THIS MACHINE NEEDS YOU — this stays here until there is room again:', box1.split('\n')[0]);
  row('...with the command that lists what can go, and never fleet-answer', '1 0', `${box1.split('\n').filter(l => l.includes('→ fleet-clean lists')).length} ${box1.split('\n').filter(l => l.includes('fleet-answer')).length}`);
  row('...and the earlier ones read as cleared', '1 2', `${(box1.match(/NEED-YOU \(pending\)/g) || []).length} ${(box1.match(/NEED-YOU \(cleared/g) || []).length}`);
  free(30); box1 = inbox();
  row('with room again it is not there to answer, before any governor has looked', '0 0', `${(box1.match(/THIS MACHINE NEEDS YOU/g) || []).length} ${(box1.match(/\(pending\)/g) || []).length}`);
  pass();

  // ── the setting, a dry run, the cost ────────────────────────────────────────
  write(`${conf}/disk.warn-gb`, '0\n'); free(1); pass();
  row('the limit set to 0: off, at 1 GB free', '3', rows().length);
  write(`${conf}/disk.warn-gb`, '40\n'); free(35);
  const dry = gov(FLEETS[0], {}, '--dry-run').out;
  row('--dry-run says what it would, files nothing and leaves no state', '1 3 0', `${dry.split('\n').filter(l => l.includes('disk: would tell the lead of')).length} ${rows().length} ${D.readState().length}`);
  pass();
  row('the limit set to 40 GB: said at 35', '4', rows().length);
  fs.writeFileSync(LOG, ''); gov(FLEETS[0]); const one = fs.readFileSync(LOG, 'utf8').split('\n').filter(l => l.includes('disk.mjs tick')).length;
  fs.writeFileSync(LOG, ''); gov(FLEETS[1], { tick: false }); gov(FLEETS[2], { tick: false });
  row('one governor looks a minute, and the others start no process for it', '1 0', `${one} ${fs.readFileSync(LOG, 'utf8').split('\n').filter(l => l.includes('disk.mjs')).length}`);
  fs.unlinkSync(`${conf}/disk.warn-gb`);
  write(`${conf}/disk/lock`, String(process.pid)); free(5); fs.writeFileSync(`${conf}/disk/state.json`, '{"open":[]}');
  pass();
  row('while another governor is measuring, the rest leave it to it', '4', rows().length);
  write(`${conf}/disk/lock`, '999999'); pass();
  row('...and a lock whose holder died keeps nobody out', '5', rows().length);

  // ── fleet-spawn ─────────────────────────────────────────────────────────────
  for (const n of ['agent-here', 'claude-here']) write(`${stub}/${n}`, '#!/bin/sh\nexec sleep 300\n', 0o755);
  write(`${stub}/fleet-send`, '#!/bin/sh\nexit 0\n', 0o755);
  const web = `${code}/acme-web`, sock = 'cf-personal-acme-web';
  write(`${web}/big.bin`, Buffer.alloc(5e6, 'x')); git(web, 'add', '-A'); git(web, 'commit', '-qm', 'big');
  const env = { ...process.env, CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_DIR: personal, CLAUDE_CONFIG_DIR: path.dirname(personal) };
  const start = (...a) => run(`${root}/bin/fleet-spawn`, a, { cwd: web, env });
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? [`${d}/${e.name}`, ...walk(`${d}/${e.name}`)] : [`${d}/${e.name}`]));
  const world = () => ({ branches: git(web, 'for-each-ref', '--format=%(refname)'), worktrees: git(web, 'worktree', 'list', '--porcelain'), sessions: run('tmux', ['-L', sock, 'list-sessions', '-F', '#{session_name}']).out,
    files: [...walk(code), ...walk(home)].filter(f => !f.includes('/.git/')).sort().join('\n') });
  free(0.737);
  const was = world(), no = start('nav-menu', '--new', '--prompt', 'Fix the menu. Done when: it opens.');
  console.error(`REFUSAL:\n${no.all}`);
  row('fleet-spawn with 737 MB free: refused', '1', no.rc);
  const now = world();
  for (const k of ['branches', 'worktrees', 'sessions']) row(`...it left no ${k === 'branches' ? 'branch' : k.slice(0, -1)}`, was[k], now[k]);
  row('...no lease, slot, manifest row or any other file', '', now.files.split('\n').filter(f => !was.files.split('\n').includes(f)).map(f => f.replace(dir, '')).join(' '));
  row('...and says what is free and what is needed', '1', no.err.split('\n').filter(l => l.includes('737 MB free, 1 GB needed (5 MB of files, plus 1 GB to work in)')).length);
  row('...with the command to look with, and the flag', '1 1', `${no.err.split('\n').filter(l => l.includes(`cd ${web} && fleet-clean -s ${sock}`)).length} ${no.err.split('\n').filter(l => l.includes('fleet-spawn nav-menu --ignore-disk')).length}`);
  const mcp = run(process.execPath, ['--input-type=module', '-e', `const { callTool } = await import(${JSON.stringify(pathToFileURL(`${root}/mcp/fleet-dispatch.mjs`).href)}); const r = callTool('fleet_spawn', JSON.parse(process.argv[1])); console.log(JSON.stringify({ text: r.text || String(r) }));`, JSON.stringify({ name: 'nav-menu', force_new: true })], { cwd: web, env });
  let m = {}; try { m = JSON.parse(mcp.out); } catch {}
  const words = no.err.slice(no.err.indexOf('fleet-spawn: not enough')).trim();
  row('the MCP tool is refused with the same words', 'yes', words && m.text?.includes(words) ? 'yes' : `no: ${mcp.all.slice(0, 400)}`);
  row('exactly its files and 1 GB is enough, one byte less is not', 'true false', (() => {
    const need = D.fits({ repo: web, at: web }).need; fs.writeFileSync(FREE, String(need)); const a = D.fits({ repo: web, at: web }).ok; fs.writeFileSync(FREE, String(need - 1)); return `${a} ${D.fits({ repo: web, at: web }).ok}`; })());
  fs.writeFileSync(FREE, 'not a number');
  row('a disk that could not be read refuses nobody', 'null', D.fits({ repo: web, at: web }));

  {
    const own = fs.statfsSync(dir), fake = process.env.CLAUDE_FLEET_DISK_FREE;
    delete process.env.CLAUDE_FLEET_DISK_FREE;
    const real = D.freeOn(`${dir}/not/made/yet`);
    process.env.CLAUDE_FLEET_DISK_FREE = fake;
    row('with nothing injected it is the volume the path is on, made yet or not', 'yes', real && real.total === own.blocks * own.bsize && Math.abs(real.free - own.bavail * own.bsize) < 5e9 ? 'yes' : JSON.stringify(real));
  }

  // ── the push: one a warning ─────────────────────────────────────────────────
  const S = await import(pathToFileURL(path.join(root, 'bin/fleet-serve.mjs')));
  const item = (name, bytes, more = {}) => ({ kind: 'worktree', project: 'acme-api', name, bytes, state: 'merged', pr: 77, ...more });
  const low = (id, more = {}) => ({ id, free: 7.4e9, limit: 10e9, at: 1, total: 7, lead: 'acme-api', host: 'laptop', host_key: '', items: [item('fix-csv', 3.1e9), item('old-nav', 812e6), item('fix-csv', 640e6, { kind: 'docker', containers: 2, volumes: 1 }), item('spike', null)], ...more });
  const kept = [], told = new Set(), ev = (rows, silent, hosts = 1) => S.diskEventsFrom(rows, told, silent, { hosts, keep: (s) => kept.push([...s].join(' ')) });
  const [push] = ev([low('/@1')]);
  row('a warning is one push, whatever its three governors and two profiles', 'disk', push?.kind);
  row('...and none while it stays open', '0 0', `${ev([low('/@1', { free: 6e9 })]).length} ${ev([low('/@1')]).length}`);
  row('...written down once, so a daemon that restarts under it does not ring again', '//@1', kept.join(','));
  row('a second warning of the machine is a push of its own', '1', ev([low('/@2')]).length);
  row('a paired machine\'s too, by its name', '1 vm', (() => { const e = ev([low('/@2'), low('/@1', { host_key: 'vm', host: 'vm' })], new Set(), 2); return `${e.length} ${e[0]?.host}`; })());
  row('...not again after a scan it did not answer', '0 0', `${ev([low('/@2')], new Set(['vm']), 2).length} ${ev([low('/@2'), low('/@1', { host_key: 'vm', host: 'vm' })], new Set(), 2).length}`);
  const pay = (events, detail = 'named') => S.pushPayload(events, detail);
  row('the payload opens the Queue, and is numbers and names', 'waiting {"free":7400000000,"total":7,"items":[{"project":"acme-api","name":"fix-csv","bytes":3100000000},{"project":"acme-api","name":"old-nav","bytes":812000000},{"project":"acme-api","name":"fix-csv","docker":true,"bytes":640000000},{"project":"acme-api","name":"spike"}]}',
    `${pay([push]).open} ${JSON.stringify(pay([push]).disk)}`);
  row('...no name in anonymous mode', '{"free":7400000000,"total":7}', JSON.stringify(pay([push], 'anonymous').disk));
  row('...and none that is not shaped as one', '1', pay([{ ...push, items: [item('fix-csv', 1), item('run `this`', 1)] }]).disk.items.length);
  row('a device with workers switched off still gets it', 'false', S.isWorkerEvent(push, () => true));
  const step = (held, events, here, now) => S.holdStep(held, { events, here, now, hold: 600, readAt: 0, status: () => '' });
  row('it goes out while the owner is at the keyboard, where nothing else says it', 'disk 0', (() => { const s = step([], [push], true, 100); return `${s.send.map(e => e.kind)} ${s.held.length}`; })());
  ev([]);
  row('...and one still waiting for its turn goes once there is room again', '0', step([{ ev: push, at: 100 }], [], false, 130).send.length);
  const src = fs.readFileSync(path.join(root, 'web/src/sw.js'), 'utf8'), from = src.indexOf('function pushText('), fn = (n) => { const i = src.indexOf(`function ${n}(`); return src.slice(i, src.indexOf('\n}\n', i) + 2); };
  const say = from < 0 ? () => ({}) : new Function(`${['pushText', 'diskText', 'accountText'].map(fn).join('\n')}; return pushText;`)();
  const line = (events, detail) => { const t = say(pay(events, detail)); return `${t.title} | ${t.body}`; };
  console.error(`PUSH: ${line([push])}`);
  row('the notification: free, and what could go with its size', 'the disk is filling up, 7.4 GB free | Could go: acme-api/fix-csv 3.1 GB, acme-api/old-nav 812 MB, containers of acme-api/fix-csv 640 MB, acme-api/spike (not measured), and 3 more', line([push]));
  row('...with two machines, which one', 'vm: the disk is filling up, 7.4 GB free', line([{ ...push, host: 'vm' }]).split(' | ')[0]);
  row('...anonymous', 'the disk is filling up, 7.4 GB free | 7 finished things could go — open to see', line([push], 'anonymous'));
  row('...nothing found that could go', 'the disk is filling up, 7.4 GB free | Open to see it', line([{ ...push, items: [], total: 0 }]));
  row('...in one burst with a worker\'s need-you it is still what the line says', 'yes', /^the disk is filling up, 7\.4 GB free \| .* · 1 more needs you$/.test(line([{ kind: 'needs-you', project: 'acme-api', session: 'api-fix', sock: 'cf-acme-api' }, push])) ? 'yes' : line([{ kind: 'needs-you', project: 'acme-api', session: 'api-fix', sock: 'cf-acme-api' }, push]));

  // ── the server: the card's data, and a refused spawn that is a failure ──────
  free(7.4); fs.writeFileSync(`${conf}/disk/state.json`, '{"open":[]}'); pass();
  const probe = net.createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  write(`${conf}/ui-mode`, 'ghostfleet\n'); write(`${conf}/local-trust`, 'on\n');
  const senv = { ...process.env, PATH: process.env.PATH };
  run(process.execPath, [`${root}/bin/fleet-serve.mjs`, 'init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', `http://localhost:${port}`], { env: senv });
  const log = fs.openSync(`${dir}/serve.log`, 'w');
  server = spawn(process.execPath, [`${root}/bin/fleet-serve.mjs`], { env: senv, stdio: ['ignore', log, log] });
  const ask = (method, p, body) => new Promise((ok) => {
    const q = http.request({ host: '127.0.0.1', port, method, path: p, timeout: 60000, headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'content-type': 'application/json' } }, (r) => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch {} ok({ status: r.statusCode, j, b }); }); });
    q.on('error', (e) => ok({ status: 0, j: {}, b: e.message })); q.end(body ? JSON.stringify(body) : undefined);
  });
  for (let i = 0; i < 100 && (await ask('GET', '/healthz')).status !== 200; i++) await new Promise(r => setTimeout(r, 100));
  const got = await ask('GET', '/api/logins'), card = got.j.disk?.[0];
  row('/api/logins has the machine\'s card: free, how many, the lead to ask', '1 7400000000 10 acme-api', card ? `${got.j.disk.length} ${card.free} ${card.total} ${card.lead}` : `${got.status} ${got.b.slice(0, 200)} ${fs.readFileSync(`${dir}/serve.log`, 'utf8').slice(-300)}`);
  row('...its items by project and name, with no path in them', 'fix-csv old-nav, no path', `${(card?.items || []).slice(0, 2).map(i => i.name).join(' ')}, ${JSON.stringify(card || '').includes(code) ? 'a path' : 'no path'}`);
  row('...and none on a question about one project', '[]', JSON.stringify((await ask('GET', '/api/logins?project=acme-api')).j.disk));
  // A project switched off for paired machines and the like is not in what the asker is shown: here,
  // one taken out of the registry, which is the same filter.
  write(`${conf}/projects`, `billing-svc\t${code}/billing-svc\twork\n`);
  const without = (await ask('GET', '/api/logins')).j.disk?.[0];
  row('a project the asker is not shown is not named, nor counted, nor its lead', '0 0 ""', without ? `${without.items.length} ${without.total} "${without.lead}"` : 'no card');
  write(`${conf}/projects`, `acme-api\t${repo}\twork\nbilling-svc\t${code}/billing-svc\twork\n`);
  free(0.737);
  const refused = await ask('POST', '/api/verb', { tool: 'fleet_spawn', args: { project: 'acme-web', name: 'nav-menu', force_new: true, prompt: 'Fix the menu.' } });
  row('a spawn from the app with no room is a failure, not a green toast', 'false', `${refused.j.ok}`);
  row('...in the same words, from the first of them', words.replace(/^fleet-spawn: /gm, ''), (refused.j.text || refused.b).trim());
  row('...and nothing was made', 'no', git(web, 'worktree', 'list').includes('nav-menu') ? 'yes' : 'no');
  free(0.737);
  const forced = start('nav-menu', '--new', '--ignore-disk');
  row('--ignore-disk starts it anyway', '0 yes', `${forced.rc} ${fs.existsSync(`${web}/.worktrees/nav-menu/big.bin`) ? 'yes' : `no: ${forced.all.slice(0, 300)}`}`);
  free(20);
  const yes = start('side-panel', '--new');
  row('with room it starts as it always did', '0 yes yes', `${yes.rc} ${git(web, 'worktree', 'list').includes('side-panel') ? 'yes' : 'no'} ${run('tmux', ['-L', sock, 'has-session', '-t', '=side-panel']).rc === 0 ? 'yes' : `no: ${yes.all.slice(0, 300)}`}`);
} catch (e) {
  row('disk-check ran to its end', 'yes', `no: ${e.stack}`);
} finally {
  if (server) { server.kill(); await new Promise(r => (server.exitCode !== null || server.signalCode ? r() : server.once('exit', r))); }
  rmDir(dir);
}
