// "Tell me when PR 412 is merged / green / closed": a watch, kept on disk, answered by ONE `gh`
// call for every watch there is, and gone once it has fired.
//
// "lmk when merged" had nothing to fire it. A lead could only promise to look again, and a lead
// that is not prompted does not look. So a watch is a line in one file, ~/.config/ghostfleet/
// watches.json, written by `fleet-notify --when` (a session, or the owner at a shell) and by the
// web client's tap on a PR. It is read by fleet-serve, which is the one process that can push to
// the phone. A file and not the daemon's memory, so a restart, an upgrade or a crash loses none.
//
// ONE POLLER, ONE CALL. Every watch is asked in a single GraphQL request, one alias per PR, so
// twenty watches cost what one does. With no watch, nothing runs at all: the file is read and
// found empty, and no process starts. The interval is a minute: a merge noticed a minute late is
// on time, and GitHub's rate limit is 5,000 points an hour.
//
// WHAT FIRES, said once and then the watch is removed:
//   merged  on a merge, or on a close without one (the PR will never merge, and a watch kept for
//           it would sit there forever);
//   closed  on either: the PR is no longer open;
//   green   when the head commit's checks all pass, or when they fail (the owner who waits for
//           green wants red even more), or when the PR is merged or closed first.
// A watch that GitHub cannot answer (no such PR, no access) is kept; `gh` failing as a whole fires
// nothing and removes nothing. A wrong "it merged" is worse than a late one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { isMain } from './is-main.mjs';

export const WHEN = ['merged', 'green', 'closed'];
export const OUTCOMES = ['merged', 'closed', 'green', 'red'];
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const nowS = () => { const c = Number(process.env.CLAUDE_FLEET_WATCH_CLOCK); return Number.isFinite(c) && c > 0 ? Math.floor(c) : Math.floor(Date.now() / 1000); };
export const file = (home = os.homedir()) => path.join(home, '.config', 'ghostfleet', 'watches.json');

export function read(f = file()) {
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return Array.isArray(j.watches) ? j.watches.filter(valid) : []; } catch { return []; }
}
const valid = (w) => w && typeof w === 'object' && REPO.test(w.repo || '') && Number.isInteger(w.pr) && w.pr > 0 && WHEN.includes(w.when);

// Every change is read-change-write under a lock directory, and the write is a rename, so the CLI
// and the daemon writing together lose neither's watch and a reader never sees half a file.
function locked(f, fn) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const lock = `${f}.lock`;
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // A lock older than ten seconds belongs to a writer that died holding it.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmdirSync(lock); continue; } } catch {}
      if (i > 200) throw new Error('watches file is locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const list = read(f);
    const out = fn(list);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ watches: out.list }, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
    return out.value;
  } finally { try { fs.rmdirSync(lock); } catch {} }
}

// { repo, pr, when, project?, inbox? } -> the watch, or the one already there for the same
// (repo, pr, when): asking twice is one watch and one push.
export function add(w, f = file()) {
  const n = { repo: String(w.repo || ''), pr: Number(w.pr), when: String(w.when || '') };
  if (!valid(n)) throw new Error(`a watch needs owner/name, a PR number and one of ${WHEN.join('|')}`);
  if (w.project && /^[A-Za-z0-9._-]{1,64}$/.test(w.project)) n.project = w.project;
  if (w.inbox && path.isAbsolute(w.inbox)) n.inbox = w.inbox;
  if (w.by && /^[A-Za-z0-9._@/-]{1,80}$/.test(w.by)) n.by = w.by;
  return locked(f, (list) => {
    const had = list.find(x => x.repo === n.repo && x.pr === n.pr && x.when === n.when);
    if (had) return { list, value: { ...had, existed: true } };
    const made = { id: crypto.randomBytes(4).toString('hex'), at: nowS(), ...n };
    return { list: [...list, made], value: made };
  });
}
export function remove(ids, f = file()) {
  const gone = new Set(ids);
  return locked(f, (list) => ({ list: list.filter(x => !gone.has(x.id)), value: list.filter(x => gone.has(x.id)).length }));
}

// The one request: an alias per (repo, pr), each PR asked once however many watches it has.
export function query(watches) {
  const keys = [...new Set(watches.map(w => `${w.repo}#${w.pr}`))];
  const parts = keys.map((k, i) => {
    const [repo, pr] = k.split('#'); const [owner, name] = repo.split('/');
    return `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${Number(pr)}) { state merged commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`;
  });
  return { keys, text: `query { ${parts.join(' ')} }` };
}

// What a watch's PR has come to, or null while it has not.
export function outcome(when, pr) {
  if (!pr || typeof pr !== 'object') return null;
  const state = pr.merged ? 'MERGED' : pr.state;
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';
  if (when !== 'green') return null;
  const roll = pr.commits && pr.commits.nodes && pr.commits.nodes[0] && pr.commits.nodes[0].commit && pr.commits.nodes[0].commit.statusCheckRollup;
  const s = roll && roll.state;
  if (s === 'SUCCESS') return 'green';
  if (s === 'FAILURE' || s === 'ERROR') return 'red';
  return null;
}

// Asynchronous: fleet-serve runs this, and a server waiting on GitHub answers nobody meanwhile.
const ghGraphql = (text) => new Promise((resolve, reject) => execFile('gh', ['api', 'graphql', '-f', `query=${text}`],
  { encoding: 'utf8', timeout: 30000 }, (e, stdout) => (e ? reject(Object.assign(e, { stdout })) : resolve(stdout))));

// One pass. `gh` is a seam for the suite. Returns what fired: { watch, outcome }.
export async function tick({ f = file(), gh = ghGraphql, now = nowS(), log = () => {} } = {}) {
  const watches = read(f);
  if (!watches.length) return [];
  const q = query(watches);
  let data;
  try {
    const raw = await gh(q.text);
    const j = JSON.parse(raw);
    data = j && j.data;
    if (!data) throw new Error((j && j.errors && j.errors[0] && j.errors[0].message) || 'no data');
  } catch (e) {
    // GraphQL answers a missing PR with an error AND the data it could read; only a call with no
    // data at all is a failed pass.
    const out = e && e.stdout ? String(e.stdout) : '';
    try { data = JSON.parse(out).data; } catch {}
    if (!data) { log(`watch: gh failed, nothing fired: ${String(e && e.message || e).split('\n')[0].slice(0, 160)}`); return []; }
  }
  const fired = [];
  for (const w of watches) {
    const i = q.keys.indexOf(`${w.repo}#${w.pr}`);
    const node = data[`p${i}`] && data[`p${i}`].pullRequest;
    const o = outcome(w.when, node);
    if (o) fired.push({ watch: w, outcome: o });
  }
  if (!fired.length) return [];
  remove(fired.map(x => x.watch.id), f);
  for (const { watch: w, outcome: o } of fired) {
    if (!w.inbox) continue;
    // The fleet's inbox row, the shape every other row has: when, who, what kind, one line.
    try { fs.appendFileSync(w.inbox, `${now}\twatch\tpr\tPR #${w.pr} ${o}${w.when !== o ? ` (watched for ${w.when})` : ''} · ${w.repo}\n`); } catch {}
  }
  return fired;
}

// Where a session's inbox line goes: the lead it reports to, or its own when it is a lead. The
// same routing a limit note takes (lib/pane-limit.mjs noteLimit).
export function inboxFor({ dir, sock, slot }) {
  if (!dir || !sock || /[^A-Za-z0-9._~-]/.test(sock)) return '';
  let to = slot && slot !== 'master' && !/[^A-Za-z0-9._~-]/.test(slot) ? '' : 'master';
  if (!to) {
    try { const p = fs.readFileSync(path.join(dir, `${sock}.${slot}.parent`), 'utf8').trim(); if (p && !/[^A-Za-z0-9._~-]/.test(p)) to = p; } catch {}
    to = to || 'master';
  }
  return path.join(dir, to === 'master' ? `${sock}.inbox` : `${sock}.${to}.inbox`);
}

// CLI (bin/fleet-notify): add | list | remove <id> | tick
if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'add') {
      const o = Object.fromEntries(rest.map(a => a.split(/=(.*)/s).slice(0, 2)));
      const w = add({ repo: o.repo, pr: Number(o.pr), when: o.when, project: o.project, inbox: o.inbox, by: o.by });
      console.log(`${w.existed ? 'already watching' : 'watching'} ${w.repo}#${w.pr} until ${w.when} (id ${w.id})`);
    } else if (cmd === 'list') {
      for (const w of read()) console.log(`${w.id}  ${w.repo}#${w.pr}  ${w.when}${w.project ? `  ${w.project}` : ''}`);
    } else if (cmd === 'remove') {
      console.log(`${remove(rest)} removed`);
    } else if (cmd === 'inbox') {
      const o = Object.fromEntries(rest.map(a => a.split(/=(.*)/s).slice(0, 2)));
      console.log(inboxFor({ dir: o.dir, sock: o.sock, slot: o.slot }));
    } else if (cmd === 'tick') {
      for (const x of await tick({ log: console.error })) console.log(`${x.watch.repo}#${x.watch.pr} ${x.outcome}`);
    } else { console.error('usage: pr-watch.mjs add repo=<o/n> pr=<n> when=<merged|green|closed> [project= inbox= by=] | list | remove <id>… | tick'); process.exit(2); }
  } catch (e) { console.error(`fleet-notify: ${e.message}`); process.exit(1); }
}
