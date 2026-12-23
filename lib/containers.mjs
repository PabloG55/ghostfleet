// lib/containers.mjs — which containers and volumes are a worktree's own, and what proves it.
//
// `fleet-clean --finished` (lib/retire.mjs) removes what this calls a worktree's own, and the
// low-disk warning (lib/disk.mjs) names it, so there is one answer to "whose is it".
//
// THREE THINGS PROVE IT, and each is a folder docker itself recorded: the compose project's folder,
// the source of a bind mount, the container's working dir. A NAME PROVES NOTHING. Containers are
// started by hand and called after the worktree they were for (`api-fix-pgtest`), and the same name
// is what somebody types for one that several worktrees share. One that only its name ties to a
// worktree is reported to the person and left.
//   EVIDENCE THAT POINTS TWO WAYS IS NOT PROOF EITHER. A container with one mount in the worktree
// and another in a folder outside it is serving both, whatever that other folder is.
//
// A VOLUME NEEDS PROOF OF ITS OWN. That no other container mounts it is asked first and proves
// nothing: `docker compose down` in the main checkout takes that stack's containers and leaves its
// data, and a worktree whose stack mounts the same volume was then its only user. Taking it deleted
// the main checkout's database. So one is a worktree's own in two cases only (`notOwn` below):
//   - it has no name. Docker labels those itself, and nothing finds one by its name again;
//   - compose made it, for the project it calls after this folder when nobody says otherwise, under
//     the name it gives when nobody says otherwise, and no other folder we can see is called that.
// Everything else is left and listed, with the reason and the command. A volume does not record
// which folder it was made for, so whatever makes the name less than proof leaves it too.
//   The container list has to be whole for the first question to mean anything, so one that docker
// lists and will not describe makes the whole reading "not checked".
//
// NOT CHECKED IS SAID, never read as "none": no docker, a daemon that is down, or a docker on
// another machine, whose paths are not this disk's.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import path from 'node:path';
import { forms, inside } from './occupants.mjs';
import { sh, git } from './finished.mjs';

const COMPOSE = 'com.docker.compose.project', COMPOSE_DIR = `${COMPOSE}.working_dir`;
// Bounded, and with a signal it cannot ignore: a client whose daemon hangs would hang the caller.
export const docker = (args, timeout = 10000) => sh('docker', args, { timeout, killSignal: 'SIGKILL' });
const said = (r) => (r.late ? 'it did not answer in time' : r.err.trim().split('\n')[0].slice(0, 160) || `exit ${r.status}`);
export { said as dockerSaid };
const lines = (s) => s.split('\n').map(l => l.trim()).filter(Boolean);

// { why, list }. `why` is the reason nothing could be checked, or ''.
//   list: { id, name, running, at: [{ what, path, forms }], workdir, vols: [names],
//           project, dir, files: what compose wrote on it, and '' or [] for one it did not make }
export function readContainers() {
  const none = (why) => ({ why, list: [] });
  const host = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (host.missing) return none('docker is not installed');
  const at = host.ok ? host.out.trim() : '';
  if (at && !/^(unix|npipe):/.test(at)) return none(`docker is on another machine (${at})`);
  for (let again = 0; ; again++) {
    const ps = docker(['ps', '-aq', '--no-trunc']);
    if (!ps.ok) return none(`docker is not running, or did not answer (${said(ps)})`);
    const ids = lines(ps.out);
    if (!ids.length) return none('');
    // Its exit status is not the test: one container gone since the listing makes it 1.
    let info = null; try { info = JSON.parse(docker(['inspect', ...ids], 20000).out); } catch {}
    const list = (Array.isArray(info) ? info : []).filter(c => c?.Id).map(described);
    if (ids.every(id => list.some(c => c.id === id))) return { why: '', list };
    if (again) return none('docker did not describe every container it lists');
  }
}
function described(c) {
  const mounts = c.Mounts || [], labels = c.Config?.Labels || {}, dir = labels[COMPOSE_DIR];
  const host = (p) => { const h = String(p).replace(/^\/host_mnt(?=\/)/, ''); return { path: h, forms: forms(h) }; };      // Docker Desktop's name for the host's root
  return {
    id: String(c.Id), name: String(c.Name || '').replace(/^\//, '') || String(c.Id).slice(0, 12), running: !!c.State?.Running,
    at: [...(dir ? [{ what: 'its compose folder', ...host(dir) }] : []), ...mounts.filter(m => m.Type === 'bind' && m.Source).map(m => ({ what: 'a bind mount', ...host(m.Source) }))],
    workdir: String(c.Config?.WorkingDir || ''),
    vols: [...new Set(mounts.filter(m => m.Type === 'volume' && m.Name).map(m => String(m.Name)))],
    project: labels[COMPOSE] || '', dir: dir ? host(dir).path : '',
    files: ['config_files', 'environment_file'].map(k => String(labels[`${COMPOSE}.${k}`] || '').split(',').filter(Boolean).map(f => host(f).path)),
  };
}

// Says on each container whose it is, given the worktrees ({ path, ts }) it could be of. The
// deepest one owns a path: a worktree can stand inside another.
//   tree   the one worktree everything about it points at, or null
//   proof  what ties it there
//   near   [{ tree, why }] worktrees to tell about it, though it is not theirs to take
export function tie(list, trees) {
  const owner = (fs) => trees.filter(t => fs.some(p => inside(p, t.ts))).sort((a, b) => b.path.length - a.path.length)[0] || null;
  const called = (n) => trees.filter(t => { const b = path.basename(t.path); return n === b || (n.startsWith(b) && /[-_.]/.test(n[b.length])); }).sort((a, b) => path.basename(b.path).length - path.basename(a.path).length)[0] || null;
  for (const c of list) {
    const on = c.at.map(a => ({ ...a, tree: owner(a.forms) }));
    const w = c.workdir ? owner(forms(c.workdir)) : null;
    if (w) on.push({ what: 'its working dir', path: c.workdir, tree: w });
    const mine = [...new Set(on.map(a => a.tree).filter(Boolean))];
    c.tree = null; c.proof = ''; c.near = [];
    if (mine.length === 1 && on.every(a => a.tree)) { c.tree = mine[0]; c.proof = on[0].what; continue; }
    for (const t of mine) { const a = on.find(x => x.tree !== t); c.near.push({ tree: t, why: `${on.find(x => x.tree === t).what} is here, and ${a.what} is ${a.path}` }); }
    const n = mine.length ? null : called(c.name);
    if (n) c.near.push({ tree: n, why: on.length ? `only its name says so: ${on[0].what} is ${on[0].path}` : 'only its name says so' });
  }
  return list;
}

// ── whose volume it is ───────────────────────────────────────────────────────
// The volumes `mine` mount, `mine` being the containers of the worktree `tree` ({ path, ts }):
// { own: [names], left: [{ name, why }] }.
export function ownVolumes(list, mine, tree) {
  const own = [], left = [], names = [...new Set(mine.flatMap(c => c.vols))];
  if (!names.length) return { own, left };
  // Its exit status is not the test: one it does not know makes it 1, and the rest are still said.
  let said = null; try { said = JSON.parse(docker(['volume', 'inspect', ...names]).out); } catch {}
  let taken; const others = () => (taken === undefined ? taken = otherNames(tree) : taken), since = madeAt(tree);
  for (const name of names) {
    const why = notOwn((Array.isArray(said) ? said : []).find(v => v?.Name === name), { name, list, mine, tree, since, others });
    if (why) left.push({ name, why }); else own.push(name);
  }
  return { own, left };
}
// Why a volume is not provably the worktree's, or ''. The rules are compose's own, read in its
// documentation and its source: a project is called after its folder unless -p, COMPOSE_PROJECT_NAME
// or a top-level `name:` says otherwise; a volume is <project>_<key> unless it has a `name:`; and one
// that is `external` is not compose's, and gets none of its labels.
function notOwn(v, { name, list, mine, tree, since, others }) {
  if (list.some(c => !mine.includes(c) && c.vols.includes(name))) return 'another container uses it';
  if (!v) return 'docker did not describe it';
  const opts = v.Options || {}, labels = v.Labels || {};
  if (v.Driver !== 'local' || Object.keys(opts).length) return `its data is somewhere else (driver ${v.Driver}${opts.device ? `, device ${opts.device}` : ''})`;
  // Docker's date is when the volume's folder last changed, so it can only be later than the truth:
  // a reason to leave one, and never the proof that it is new.
  if (!(Date.parse(v.CreatedAt) >= since)) return 'it is older than this worktree';
  if ('com.docker.volume.anonymous' in labels && /^[0-9a-f]{64}$/.test(name)) return '';
  const project = labels[COMPOSE], key = labels['com.docker.compose.volume'];
  const c = project && key && mine.find(x => x.vols.includes(name) && x.project === project && x.dir);
  if (!c) return 'nothing says it was made for this worktree';
  if (name !== `${project}_${key}`) return `its name is a fixed one (compose would have called it ${project}_${key}), so any checkout's stack can be using it`;
  if (project !== projectName(c.dir)) return `its compose project is called ${project} and not after this folder, so any checkout's stack can be using it`;
  if (!same(c.dir, tree)) return `its compose project (${project}) is called after a folder every checkout has`;
  if (list.some(x => !mine.includes(x) && x.project === project)) return `a container of another folder has the same compose project name (${project})`;
  if (!others()) return 'git could not say what the other checkouts are called';
  if (others().has(project)) return `${others().get(project)} gives the same compose project name (${project})`;
  return namedByHand(c, name);
}
const same = (p, tree) => forms(p).some(f => tree.ts.includes(f));
// What compose calls a project in this folder (NormalizeProjectName in compose-go).
const projectName = (dir) => path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[_-]+/, '');
// When git made the worktree. It writes this file then and not again, a move or a repair included.
function madeAt(tree) {
  const at = git(tree.path, 'rev-parse', '--absolute-git-dir').out.trim();
  try { return Math.floor(fs.statSync(path.join(at, 'commondir')).mtimeMs / 1000) * 1000; } catch { return NaN; }      // docker's date has no fraction of a second
}
// The project names the repo's other checkouts give: each one's own folder, and every folder in it
// that has YAML, since a worktree called `web` and the `web/` of a monorepo are one name to compose.
// Map of name -> folder, or null when git did not say.
function otherNames(tree) {
  const l = git(tree.path, 'worktree', 'list', '--porcelain'), names = new Map();
  for (const b of l.out.split('\n\n')) {
    const at = /^worktree (.*)/.exec(b)?.[1];
    if (!at || same(at, tree)) continue;
    names.set(projectName(at), at);
    if (/^bare$/m.test(b) || !fs.existsSync(at)) continue;
    const f = git(at, 'ls-files', '-z', '--', '*.yml', '*.yaml');
    if (!f.ok) return null;
    for (const d of new Set(f.out.split('\0').filter(Boolean).map(x => path.dirname(x)))) if (d !== '.') names.set(projectName(d), path.join(at, d));
  }
  return l.ok ? names : null;
}
// A name set by hand that happens to be this folder's is still one that any folder can have. Read as
// text: a line that may set one is enough to leave the volume, and so is a file that cannot be read.
function namedByHand(c, volume) {
  const [yaml, env] = c.files, dot = path.join(c.dir, '.env');
  if (!yaml.length) return 'which compose files made it is not recorded';
  for (const f of new Set([...yaml, ...env, dot])) {
    let s; try { s = fs.readFileSync(f, 'utf8'); } catch (e) { if (f === dot && e.code === 'ENOENT') continue; return `${f} could not be read, and it may set the names compose uses`; }
    if (s.includes(volume) || (yaml.includes(f) ? /^(["']?(name|include)["']?\s*:|\s*\{)/m : /^\s*(export\s+)?COMPOSE_PROJECT_NAME\s*=/m).test(s)) return `${f} sets the names compose uses, so another folder's stack can be using it`;
  }
  return '';
}

// Docker prints sizes, in decimal units: "1.2GB", "512MB (virtual 1.1GB)", "0B", "N/A".
export function dockerBytes(s) {
  const m = /^\s*([\d.]+)\s*([kKMGT]?)B/.exec(String(s || ''));
  return m ? Math.round(Number(m[1]) * { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]]) : null;
}
// { container(id), volume(name) } -> bytes, or null when docker did not say.
export function dockerSizes() {
  let df = null; try { df = JSON.parse(docker(['system', 'df', '-v', '--format', '{{json .}}'], 30000).out); } catch {}
  const of = (rows, hit) => { const r = (rows || []).find(hit); return r ? dockerBytes(r.Size) : null; };
  return { container: (id) => of(df?.Containers, r => r.ID && id.startsWith(r.ID)), volume: (v) => of(df?.Volumes, r => r.Name === v) };
}
