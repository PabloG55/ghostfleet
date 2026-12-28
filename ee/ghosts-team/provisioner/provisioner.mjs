#!/usr/bin/env node
// ee/ghosts-team/provisioner/provisioner.mjs: the only thing on the VM that talks to the
// container runtime. Under the ghostfleet Team License (ee/LICENSE).
//
//   node provisioner.mjs --config /etc/ghostfleet/provisioner.json
//
// It listens on ONE unix socket and nothing else. The socket's directory and mode are the
// wall: only its own user and the Team server's group can connect, so another local user gets
// EACCES from the kernel before a byte is read. A token is the second lock, so a mistake in one
// does not open the door. docs/ghosts-team.md "1. The provisioner" is the contract.
//
// What a request can say is an id and a verb. The body must be empty (or `{}`), because a
// caller that believes it can pass an image, a path or a flag should find out at once rather
// than have it silently dropped. Every call, refused ones included, writes exactly one audit
// line BEFORE the answer goes out, so a crash between the two leaves the line, not the answer.
// A line lives 30 days: it names a space and when it was made and removed, and it would otherwise
// outlive the person's own request to be forgotten.
import { isMain } from '../../../lib/is-main.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import * as S from './spec.mjs';

const VERBS = new Set(['create', 'start', 'stop', 'archive', 'delete']);
const MAX_URL = 200, MAX_BODY = 64;
export const AUDIT_DAYS = 30;
export const REVIVE_MAX = 3;   // an hour

// How many ms a gate takes to answer, or null: none within its time. Any answer is one; it refuses who has no token. The
// question stays open for `keep` ms all the same, and an answer that comes after its time is given to `late`. A unit
// that gives the provisioner unix sockets only (RestrictAddressFamilies) makes every space silent, and then one that is
// only busy is ended: that is said, once.
let toldNoWay = false;
export const knock = (host, { port = S.GATE_PORT, ms = S.ASK_S * 1e3, keep = ms, late = () => {} } = {}) => new Promise((done) => {
  const t0 = Date.now(), end = (v) => { clearTimeout(t); clearTimeout(k); if (v !== null && v > ms) late(v); done(v); req.destroy(); };
  const req = http.get({ host, port, path: '/', agent: false }, () => end(Date.now() - t0)), t = setTimeout(() => done(null), ms), k = setTimeout(() => end(null), Math.max(ms, keep)); k.unref();
  req.on('error', (e) => {
    if (['EAFNOSUPPORT', 'EPERM', 'EACCES'].includes(e.code) && !toldNoWay) { toldNoWay = true; console.error(`provisioner: it is not allowed to ask a gate (${e.code}), so a space that is only busy is taken for one that hangs`); }
    end(null);
  });
});

const fail = (status, why) => Object.assign(new Error(why), { status });

// GHOSTFLEET_RIG=1 is what a test rig says of itself; no unit has it.
export function loadConfig(file, { rig = process.env.GHOSTFLEET_RIG === '1' } = {}) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`provisioner: cannot read the config ${file}: ${e.message}`); }
  const abs = (k) => { const v = raw[k]; if (typeof v !== 'string' || !path.isAbsolute(v)) throw new Error(`provisioner: config '${k}' must be an absolute path`); return v; };
  const c = {
    socket: abs('socket'), tokenFile: abs('tokenFile'), stateDir: abs('stateDir'),
    docker: raw.docker === undefined ? '/usr/bin/docker' : abs('docker'),
    image: S.checkImage(raw.image),
    limits: S.checkLimits(raw.limits),
    disk: S.checkDisk(raw.disk), subnets: S.checkSubnets(raw.subnets), patience: S.checkPatience(raw, rig), rig,
  };
  return c;
}

// The token is read once, at start. A file that is not 64 hex characters stops the provisioner
// rather than letting it run with a short or empty token that a guess would match.
export function loadToken(file) {
  const t = fs.readFileSync(file, 'utf8').trim();
  if (!S.TOKEN_RE.test(t)) throw new Error(`provisioner: ${file} does not hold a 64-hex-character token`);
  return Buffer.from(t);
}

export function createProvisioner(cfg, { token, clock = () => Date.now(), runtime, knock: ask = knock, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), most = () => Infinity, quietMax = (cfg.patience?.quiet ?? S.QUIET_S) * 1e3, cgroups = '/sys/fs/cgroup', diskConf = S.DISK_CONF } = {}) {
  const stateFile = path.join(cfg.stateDir, 'spaces.json');
  const auditFile = path.join(cfg.stateDir, 'audit.jsonl');
  fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });

  let state;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = null; }
  if (!state || typeof state !== 'object' || !state.spaces) state = { nextUid: S.UID_MIN, spaces: {} };
  const save = () => {
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
    // The names of the dead ones, for root's timer to read (host/gvisor.sh end-stuck).
    const dead = Object.entries(state.spaces).filter(([, r]) => r.stuck).map(([id, r]) => `${S.names(id, r.uid).container}\n`).join('');
    fs.writeFileSync(tmp, dead, { mode: 0o600 }); fs.renameSync(tmp, path.join(cfg.stateDir, 'stuck'));
  };

  const audit = (row) => fs.appendFileSync(auditFile, JSON.stringify({ ts: new Date(clock()).toISOString(), ...row }) + '\n', { mode: 0o600 });

  // Only this process writes the file, and both ways of writing it are synchronous, so no line can
  // arrive between the read and the rename. A line that cannot be read has no age, and goes too.
  const trimAudit = () => {
    let lines; try { lines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean); } catch { return 0; }
    const from = clock() - AUDIT_DAYS * 86400e3;
    const kept = lines.filter((l) => { try { return Date.parse(JSON.parse(l).ts) >= from; } catch { return false; } });
    if (kept.length === lines.length) return 0;
    const tmp = `${auditFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, kept.map((l) => l + '\n').join(''), { mode: 0o600 });
    fs.renameSync(tmp, auditFile);
    return lines.length - kept.length;
  };
  trimAudit();

  // argv in, stdout out; never a shell. A runtime that fails says so in the error, which goes to
  // the audit line's `why` cut short, and never to the caller beyond "the runtime refused".
  //   A LIMIT ON EACH CALL. Of a space whose gVisor is dead Docker can answer nothing at all: a kill waits
  // for gVisor for ever and holds that container's lock, and then even `docker inspect` of it hangs.
  const docker = runtime || ((args, ms = 120000) => new Promise((resolve, reject) => {
    execFile(cfg.docker, args, { timeout: Math.min(ms, most(args)), killSignal: 'SIGKILL', maxBuffer: 1 << 20, env: { PATH: '/usr/bin:/bin', LANG: 'C' } }, (err, out, errOut) => {
      if (err?.killed) return reject(Object.assign(new Error(`docker ${args[0]} gave no answer`), { runtime: true, late: true }));
      if (err) return reject(Object.assign(new Error(String(errOut || err.message).trim().slice(0, 300)), { runtime: true }));
      resolve(String(out).trim());
    });
  }));

  // One verb at a time FOR EACH SPACE: two creates for the same id racing each other must not both pass
  // the "does it exist" check, and docker itself is not the place to find that out. Not one queue for all:
  // with that, one dead space kept everybody's requests waiting behind its own (measured: no answer in
  // 12 s for a healthy one). A uid is taken with nothing awaited in between, so no two creates share one.
  const chains = new Map();
  const serial = (id, fn) => {
    const p = (chains.get(id) || Promise.resolve()).then(fn, fn), last = p.catch(() => {});
    chains.set(id, last); void last.then(() => { if (chains.get(id) === last) chains.delete(id); });
    return p;
  };

  const record = (id) => (Object.hasOwn(state.spaces, id) ? state.spaces[id] : null);
  async function address(id, rec) {
    if (rec.stuck) return null;
    try {
      const [running, ip] = (await docker(S.containerAddress(id, rec.uid), 5000)).split(' ');
      return running === 'true' && /^\d+\.\d+\.\d+\.\d+$/.test(ip || '') ? `${ip}:${S.GATE_PORT}` : null;
    } catch { return null; }
  }

  // Ends a container by `args` (stop, kill or rm). Docker can say that it could not, "is zombie and can
  // not be killed", of a hung space that is ending all the same: so what counts is whether it still runs.
  // A person who is put out must not stay in because the first word was a no. A Docker that then says
  // nothing about it, twice, holds a space only root can end (docs/ghosts-team.md, "A space that hangs").
  // That is written down (`stuck`, in the state, so the next start of this program knows it too), and from
  // then on nothing is done to it until its container is gone: every call would only hang.
  const deadWord = (id, rec) => `${S.names(id, rec.uid).container} cannot be ended by Docker: its sandbox is dead, and root has to end it (host/gvisor.sh end)`;
  const asker = (id, rec) => {
    let late = 0;
    return async () => {
      try { return (await docker(S.containerRunning(id, rec.uid), 5000)) === 'true'; }
      catch (x) { if (!x.late) return false; if (++late < 2) return true; rec.stuck = clock(); save(); throw fail(503, deadWord(id, rec)); }
    };
  };
  async function end(id, rec, args) {
    if (rec.stuck) throw fail(503, deadWord(id, rec));
    quiet.delete(id);
    try { await docker(args, 30000); return; } catch (e) {
      const runs = asker(id, rec);
      for (let i = 0; await runs(); i++) { if (i === 30) throw e; await sleep(1000); }
      if (args[0] === 'rm') await docker(args, 30000);
    }
  }
  // Starts a container that is there, and makes it anew where it is not: a delete or an archive that found
  // its space dead left Docker an `rm` nobody waits for, and Docker finishes it the moment root ends that
  // space (seen on a real one). The person's volume is still there, and mostly the network: somebody who tidies
  // up a Docker with its containers stopped takes that too.
  async function bring(id, rec) {
    if (rec.stuck) throw fail(503, deadWord(id, rec));
    quiet.delete(id);
    try { await docker(S.containerStart(id, rec.uid), 60000); } catch (e) {
      if (e.late) { const runs = asker(id, rec); if (await runs()) await runs(); }
      if (!/no such container/i.test(e.message)) throw e;
      try { await docker(S.networkCreate(id, rec.uid, cfg.subnets)); } catch (x) { if (!/already exists/i.test(x.message)) throw x; }
      await docker(S.containerRun(id, rec.uid, cfg.image, rec.token, cfg.limits, speed()));
    }
  }

  // Undo what one create made, newest first, ignoring what was never made.
  async function undo(steps) { for (const s of steps.reverse()) { try { await docker(s); } catch {} } }

  // Read for each container that is made, so what host/disk.sh `speed` sets counts from the next one on.
  const speed = () => {
    let text; try { text = fs.readFileSync(diskConf, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    return S.readSpeed(text);
  };

  // Once, when this program starts, and nobody waits for it (spec.mjs warm). Only where a speed is set: without one the
  // spaces read as fast as the disk can, and so would this, beside whoever else uses that disk.
  async function warm() {
    const s = speed(), t0 = clock(); if (!s) return null;
    // One that this program's last run began, a moment ago, goes on by itself.
    try { await docker(S.warm(cfg.image, s), 600000); } catch (e) { if (/already in use/.test(e.message)) return null; throw e; }
    return clock() - t0;
  }

  // A `docker run` that fails can still have CREATED its container (measured: a cgroup the
  // runtime could not enter left gfc-<id> in state Created, holding the volume, so the volume
  // removal after it failed too). So the container's removal is queued BEFORE the run.
  async function runContainer(id, rec) {
    await docker(S.networkCreate(id, rec.uid, cfg.subnets));
    try { await docker(S.containerRun(id, rec.uid, cfg.image, rec.token, cfg.limits, speed())); }
    catch (e) { await undo([S.networkRemove(id, rec.uid), S.containerRemove(id, rec.uid)]); throw e; }
  }

  const verbs = {
    async create(id) {
      if (record(id)) throw fail(409, 'that space already exists');
      if (state.nextUid > S.UID_MAX) throw fail(507, 'no uids left');
      const uid = state.nextUid;
      const rec = { uid, token: crypto.randomBytes(32).toString('hex'), state: 'creating', created: clock(), archivedAt: null };
      // The uid is spent before anything runs, so a create that fails halfway can never hand
      // the same uid, and so the same host uid under userns-remap, to someone else.
      state.nextUid = uid + 1; save();
      const made = [];
      try {
        await docker(S.networkCreate(id, uid, cfg.subnets)); made.push(S.networkRemove(id, uid));
        await docker(S.volumeCreate(id, uid, cfg.disk)); made.push(S.volumeRemove(id, uid));
        await docker(S.volumeInit(id, uid, cfg.image));
        made.push(S.containerRemove(id, uid));      // before the run: see runContainer
        await docker(S.containerRun(id, uid, cfg.image, rec.token, cfg.limits, speed()));
      } catch (e) { await undo(made); throw e; }
      rec.state = 'running'; state.spaces[id] = rec; save();
      return { status: 201, json: { id, state: 'running', uid, address: await address(id, rec), gateToken: rec.token } };
    },
    async start(id) {
      const rec = record(id);
      if (!rec) throw fail(404, 'no such space');
      if (rec.stuck) throw fail(503, deadWord(id, rec));
      if (rec.state === 'archived') await runContainer(id, rec);
      else await bring(id, rec);
      rec.state = 'running'; rec.archivedAt = null; save();
      return { status: 200, json: { id, state: 'running', address: await address(id, rec) } };
    },
    async stop(id) {
      const rec = record(id);
      if (!rec) throw fail(404, 'no such space');
      if (rec.state === 'archived') return { status: 200, json: { id, state: 'archived', archivedAt: rec.archivedAt } };
      await end(id, rec, S.containerStop(id, rec.uid));
      rec.state = 'stopped'; save();
      return { status: 200, json: { id, state: 'stopped' } };
    },
    async archive(id) {
      const rec = record(id);
      if (!rec) throw fail(404, 'no such space');
      if (rec.state !== 'archived') {
        await end(id, rec, S.containerRemove(id, rec.uid));
        try { await docker(S.networkRemove(id, rec.uid)); } catch {}
        rec.state = 'archived'; rec.archivedAt = clock(); save();
      }
      return { status: 200, json: { id, state: 'archived', archivedAt: rec.archivedAt } };
    },
    async delete(id) {
      const rec = record(id);
      if (!rec) throw fail(404, 'no such space');
      // A space that is still up is not deleted: its files would stay in use under a name nobody has.
      try { await end(id, rec, S.containerRemove(id, rec.uid)); } catch (e) { if (!e.runtime) throw e; }
      try { await docker(S.networkRemove(id, rec.uid)); } catch {}
      await docker(S.volumeRemove(id, rec.uid));
      delete state.spaces[id]; save();
      return { status: 200, json: { id, state: 'absent' } };
    },
    async status(id) {
      const rec = record(id);
      if (!rec) throw fail(404, 'no such space');
      return { status: 200, json: { id, state: rec.state, uid: rec.uid, address: rec.state === 'running' ? await address(id, rec) : null,
                                    gateToken: rec.token, archivedAt: rec.archivedAt, ...(rec.stuck ? { stuck: rec.stuck } : {}) } };
    },
    async list() {
      return { status: 200, json: { spaces: Object.entries(state.spaces).map(([id, r]) => ({ id, state: r.state, archivedAt: r.archivedAt, ...(r.stuck ? { stuck: r.stuck } : {}) })) } };
    },
  };

  // A SPACE THAT HANGS is started again; spec.mjs says how Docker knows. `docker restart` will not do: it
  // gives up on such a one (end(), above). So: kill, wait until it is gone, start. Three times an hour and no more, since what
  // hangs again at once needs somebody to look. A start that failed is tried again at the next pulse: the
  // space is no longer running then, so Docker does not call it unhealthy either.
  const revived = new Map(), due = new Set(), ended = new Set(), asked = new Map(), quiet = new Map();   // quiet: id → { seen, since, ip, used, asking }
  // BUSY IS NOT DEAD. Docker asks from inside, which starts a program there, and where a ghost's programs want all of
  // the person's one core a new one waits long: 0.8 s beside 16 of them, 48 s beside 64. The gate itself, asked from
  // here, has only to wait its turn, but beside 200 that too was 19 to 60 s for as long as it was measured, and a
  // healthy space was ended with all its work, twice, by a rule that counted seconds. No number of them tells the two
  // apart. So this leans to one side: a start that was not needed costs somebody their work, a dead space found late
  // costs minutes.
  //   Docker's word only begins it. Then the gate has ten minutes, a question in each, and one answer, however slow,
  // begins them again. A question is not taken back after its minute: hung up on each time, a space that did answer was
  // silent for seven minutes. (Its processor tells nothing: with only the programs under gVisor standing still, gVisor
  // was seen spinning at 57 to 98 %.) What was seen is kept, for the line in the audit: next time it can be read.
  //   Only `docker ps` and `docker network inspect` are asked about it: of a dead one they still answer, in 10 ms.
  function use(q, cid) {
    try {
      const d = ['', ...fs.readdirSync(cgroups)].map((x) => path.join(cgroups, x)).map((x) => { try { return path.join(x, fs.readdirSync(x).find((n) => n.includes(cid))); } catch { return null; } }).find(Boolean);
      const n = (f) => fs.readFileSync(path.join(d, f), 'utf8'), cpu = Number(/usage_usec (\d+)/.exec(n('cpu.stat'))[1]), at = clock(), was = q.used;
      q.used = { at, cpu };
      return `, ${was && at > was.at ? `${Math.round((cpu - was.cpu) / (at - was.at) / 10)} % cpu, ` : ''}${n('pids.current').trim()} processes, ${Math.round(n('memory.current') / 1048576)} MB`;
    } catch { return ''; }
  }
  // For `box.sh check`, which tells a busy space from one that is down: who is silent, since when, and that somebody looks.
  const watching = path.join(cfg.stateDir, 'watch');
  function tell() {
    try { fs.writeFileSync(`${watching}.tmp`, JSON.stringify({ at: clock(), quiet: Object.fromEntries([...quiet].filter(([, q]) => q.since !== undefined).map(([id, q]) => [id, q.since])) }), { mode: 0o600 }); fs.renameSync(`${watching}.tmp`, watching); } catch {}
  }
  async function silent(id, rec, q) {
    const one = async () => {
      const at = clock(); let cid = '', ms = null;
      try { q.ip = (await docker(S.spaceAddress(id, rec.uid), 5000)).split('/')[0] || q.ip; cid = await docker(S.containerId(id, rec.uid), 5000); } catch {}
      if (q.ip) ms = await ask(q.ip, { ms: (cfg.patience?.ask ?? S.ASK_S) * 1e3, keep: quietMax, late: (v) => { q.seen.push(`(${new Date(clock()).toISOString().slice(11, 19)} an answer after ${(v / 1000).toFixed(1)} s)`); delete q.since; q.heard = clock(); tell(); } });
      q.seen.push(`${new Date(at).toISOString().slice(11, 19)} ${ms === null ? (q.ip ? 'no answer' : 'no address') : `${(ms / 1000).toFixed(1)} s`}${cid ? use(q, cid) : ''}`); q.seen.splice(0, q.seen.length - 15);
      if (ms !== null) delete q.since; else q.since ??= Math.max(at, q.heard ?? 0);
      tell(); return ms === null;
    };
    // Ten minutes of it, and then once more. Stopped or started by somebody meanwhile, or an earlier question answered
    // while the last one waits: that is another silence.
    if (!await one() || clock() - q.since < quietMax) return false;
    const since = q.since; return await one() && q.since === since && quiet.get(id) === q;
  }
  let pulsing = false;
  async function pulse() {
    if (pulsing) return;
    pulsing = true; const suspects = [];
    try {
      let names, up;
      // One that is paused is let be: Docker calls it unhealthy, and somebody did that.
      try { names = (await docker(S.unhealthy(), 30000)).split('\n').map((l) => l.split(' ')).filter(([, is]) => is !== 'paused').map(([n]) => n); } catch { return; }
      for (const [id, rec] of Object.entries(state.spaces)) {
        if (rec.stuck) {
          // `docker ps` is the one question about it that is answered. Gone from there: root ended it.
          try { up ??= (await docker(S.running(), 30000)).split('\n'); } catch { return; }
          if (up.includes(S.names(id, rec.uid).container)) {
            // Or it never was dead: on a machine that was only too busy Docker is silent too, and nobody may
            // stay shut out for that. So one short question every ten minutes, in nobody's queue. Of a dead
            // one it is not answered. A dead one can be called healthy (its check waits for the same lock),
            // but one that is called unhealthy is not given back, whatever is answered.
            if (names.includes(S.names(id, rec.uid).container) || clock() - (asked.get(id) ?? rec.stuck) < 600e3) continue;
            asked.set(id, clock());
            try { await docker(S.containerRunning(id, rec.uid), 5000); } catch { continue; }
            delete rec.stuck; delete rec.gaveUp; asked.delete(id); save();
            audit({ verb: 'revive', id, status: 200, ms: 0, how: 'alive', why: 'Docker answers for it again: it was not dead' });
            continue;
          }
          delete rec.stuck; delete rec.gaveUp; asked.delete(id); save(); if (rec.state === 'running') { due.add(id); ended.add(id); }
        }
        if (due.has(id)) { await again(id, rec); continue; }
        if (rec.state !== 'running' || !names.includes(S.names(id, rec.uid).container)) { quiet.delete(id); continue; }
        if (!quiet.has(id)) quiet.set(id, { seen: [] });
        if (!quiet.get(id).asking) suspects.push([id, rec, quiet.get(id)]);
      }
      tell();
    } finally { pulsing = false; }
    // All at once and after everything else: a question takes a minute, and the next round does not wait for it.
    await Promise.all(suspects.map(async ([id, rec, q]) => { q.asking = true; try { if (await silent(id, rec, q)) { await again(id, rec, q); tell(); } } finally { q.asking = false; } }));
  }
  // Ends it and starts it, or only starts it where root ended it. `q` is what was seen of its silence.
  async function again(id, rec, q) {
    const t0 = clock(), was = (revived.get(id) || []).filter((t) => t0 - t < 3600e3);
    // The start after root's end is not counted: root counts its own, and what it ended has to come back.
    if (was.length >= REVIVE_MAX && !ended.has(id)) {
      // Hung a fourth time: it stays down, and that is said as of a dead one, so that its owner does not
      // read "starting" for ever. Root ends it by hand; the timer lets one be that Docker still answers for,
      // and so writes no `gave-up` in its log. `gaveUp` is that word, for box.sh check.
      if (!due.has(id) && rec.state === 'running') { rec.stuck = t0; rec.gaveUp = true; save(); audit({ verb: 'revive', id, status: 500, ms: 0, why: 'hung again after the last time this hour; root has to look', ...(q ? { saw: q.seen } : {}) }); }
      return;
    }
    let why = '', did = false, how = 'watcher';
    await serial(id, async () => {
      due.delete(id);
      // Stopped or deleted while this waited its turn: that is what somebody wanted.
      if (record(id) !== rec || rec.state !== 'running' || (q && quiet.get(id) !== q)) return;
      did = true; if (!ended.has(id)) revived.set(id, [...was, t0]);
      await end(id, rec, S.containerKill(id, rec.uid));
      await bring(id, rec);
      if (ended.delete(id)) how = 'root';
    }).catch((e) => { why = e.message; due.add(id); });
    if (!did) return;
    if (how === 'watcher' && !ended.has(id) && was.length + 1 === REVIVE_MAX) why += `${why ? '; ' : ''}the last time this hour`;
    audit({ verb: 'revive', id, status: due.has(id) ? 500 : 200, ms: clock() - t0, ...(due.has(id) ? {} : { how }), ...(why ? { why: why.slice(0, 300) } : {}), ...(q ? { saw: q.seen } : {}) });
  }

  // Printable ASCII only and short, so a refused id cannot write a second line into the audit
  // log or fill it.
  const shown = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, 40);

  async function handle(req, res) {
    const t0 = clock();
    let verb = '?', id = '';
    const answer = (status, json, why) => {
      audit({ verb, id: shown(id), status, ms: clock() - t0, ...(why ? { why: String(why).slice(0, 300) } : {}) });
      const body = JSON.stringify(json);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Connection: 'close' });
      res.end(body);
    };
    try {
      const url = String(req.url || '');
      if (url.length > MAX_URL) { id = url; throw fail(414, 'url too long'); }
      const m = /^\/v1\/spaces(?:\/([^/?#]*)(?:\/([a-z]+))?)?$/.exec(url);
      if (!m) { id = url; throw fail(404, 'no such route'); }
      verb = m[2] || (m[1] !== undefined ? 'status' : 'list');
      id = m[1] === undefined ? '' : m[1];
      // Before anything else that could vary by caller: the token. A wrong one costs the same
      // time as a right one, and is answered before the id or the body are even looked at.
      // The scheme is part of what is checked: a bare token, or one under another scheme, is refused.
      const auth = String(req.headers.authorization || '');
      const got = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
      if (got.length !== token.length || !crypto.timingSafeEqual(got, token)) throw fail(401, 'no valid token');
      if (verb !== 'list' && !S.ID_RE.test(id)) throw fail(400, 'not an id');
      const isRead = verb === 'status' || verb === 'list';
      if (isRead ? req.method !== 'GET' : req.method !== 'POST') throw fail(405, `${verb} is ${isRead ? 'GET' : 'POST'}`);
      if (!isRead && !VERBS.has(verb)) throw fail(404, 'no such verb');
      const body = await new Promise((resolve, reject) => {
        let n = 0; const chunks = [];
        req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(fail(400, 'a body is not accepted')); req.destroy(); } else chunks.push(c); });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim()));
        req.on('error', reject);
      });
      if (body !== '' && body !== '{}') throw fail(400, 'a body is not accepted: a request names an id and a verb, nothing else');
      const r = await serial(id, () => verbs[verb](id));
      return answer(r.status, r.json);
    } catch (e) {
      const status = e.status || 500;
      const text = e.runtime ? 'the container runtime refused' : status === 500 ? 'internal error' : e.message;
      return answer(status, { ok: false, text }, e.message);
    }
  }
  return { handle, state: () => state, verbs, trimAudit, pulse, warm };
}

// Listen on the socket. A stale socket from a previous run is removed; anything else at that
// path (a file, a link) is refused rather than unlinked, since a provisioner told to listen on
// /etc/passwd should not delete it. The umask covers the moment between bind and chmod.
export async function listen(cfg, prov) {
  try {
    const st = fs.lstatSync(cfg.socket);
    if (!st.isSocket()) throw new Error(`provisioner: ${cfg.socket} exists and is not a socket; refusing to replace it`);
    fs.unlinkSync(cfg.socket);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const server = http.createServer((req, res) => { prov.handle(req, res); });
  server.headersTimeout = 10000; server.requestTimeout = 180000;
  const old = process.umask(0o117);
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(cfg.socket, resolve); }); }
  finally { process.umask(old); }
  fs.chmodSync(cfg.socket, 0o660);
  return server;
}

if (isMain(import.meta.url)) {
  const i = process.argv.indexOf('--config');
  if (i < 0 || !process.argv[i + 1]) { console.error('usage: provisioner.mjs --config <file>'); process.exit(2); }
  try {
    const cfg = loadConfig(process.argv[i + 1]);
    const prov = createProvisioner(cfg, { token: loadToken(cfg.tokenFile) });
    const server = await listen(cfg, prov);
    setInterval(() => { try { prov.trimAudit(); } catch (e) { console.error(`provisioner: the audit was not shortened: ${e.message}`); } }, 3600e3).unref();
    setInterval(() => { void prov.pulse(); }, 60e3).unref();
    console.log(`provisioner: listening on ${cfg.socket}; image ${cfg.image}; ${cfg.disk ? `${cfg.disk} of disk each` : "NO LIMIT on a person's disk (host/disk.sh, then \"disk\" in the config)"}; a space is ended after ${cfg.patience.quiet} s without an answer, ${cfg.patience.ask} s for each${cfg.rig ? '; THIS IS A TEST RIG' : ''}`);
    prov.warm().then((ms) => { if (ms !== null) console.log(`provisioner: the image's programs are in memory, after ${Math.round(ms / 1000)} s`); },
      (e) => console.error(`provisioner: the image's programs were not read ahead, so a first page after a restart of the machine is slow: ${e.message}`));
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { server.close(); process.exit(0); });
  } catch (e) { console.error(e.message); process.exit(1); }
}
