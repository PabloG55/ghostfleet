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
// A VOLUME IS ITS CONTAINERS': it goes with them when no other container, running or stopped, mounts
// it. That is only an answer when every container was described, so one that docker lists and will
// not describe makes the whole reading "not checked".
//
// NOT CHECKED IS SAID, never read as "none": no docker, a daemon that is down, or a docker on
// another machine, whose paths are not this disk's.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import path from 'node:path';
import { forms, inside } from './occupants.mjs';
import { sh } from './finished.mjs';

const COMPOSE_DIR = 'com.docker.compose.project.working_dir';
// Bounded, and with a signal it cannot ignore: a client whose daemon hangs would hang the caller.
export const docker = (args, timeout = 10000) => sh('docker', args, { timeout, killSignal: 'SIGKILL' });
const said = (r) => (r.late ? 'it did not answer in time' : r.err.trim().split('\n')[0].slice(0, 160) || `exit ${r.status}`);
export { said as dockerSaid };
const lines = (s) => s.split('\n').map(l => l.trim()).filter(Boolean);

// { why, list }. `why` is the reason nothing could be checked, or ''.
//   list: { id, name, running, at: [{ what, path, forms }], workdir, vols: [names] }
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
  const mounts = c.Mounts || [], dir = c.Config?.Labels?.[COMPOSE_DIR];
  const host = (p) => { const h = String(p).replace(/^\/host_mnt(?=\/)/, ''); return { path: h, forms: forms(h) }; };      // Docker Desktop's name for the host's root
  return {
    id: String(c.Id), name: String(c.Name || '').replace(/^\//, '') || String(c.Id).slice(0, 12), running: !!c.State?.Running,
    at: [...(dir ? [{ what: 'its compose folder', ...host(dir) }] : []), ...mounts.filter(m => m.Type === 'bind' && m.Source).map(m => ({ what: 'a bind mount', ...host(m.Source) }))],
    workdir: String(c.Config?.WorkingDir || ''),
    vols: [...new Set(mounts.filter(m => m.Type === 'volume' && m.Name).map(m => String(m.Name)))],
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

// The volumes of `mine` that no other container on the machine mounts.
export const ownVolumes = (list, mine) => [...new Set(mine.flatMap(c => c.vols))].filter(v => !list.some(c => !mine.includes(c) && c.vols.includes(v)));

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
