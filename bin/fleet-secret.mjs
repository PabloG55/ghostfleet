#!/usr/bin/env node
// fleet-secret — ask through the owner's modal, then use a saved value by name.
// Prevents accidental transcript/log/context disclosure. A session can deliberately
// transform a value (base64, split it) and print it; this is not a sandbox.
// There is no get verb. Works identically for Claude, Codex and other fleet agents.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { Transform } from 'node:stream';
import { secretDir, validName, createRequest, requestStatus, namedRequest, cancelRequest, listSecrets, forgetSecret, commandSecrets,
  workProfileStatus, setWorkProfile, WORK_PROFILE_THREAT, RESERVED } from '../lib/secrets.mjs';

const usage = 'fleet-secret request NAME "why" [--timeout seconds] [--ttl seconds]\nfleet-secret wait NAME [--timeout seconds]\nfleet-secret cancel NAME\nfleet-secret run NAME[,NAME2] -- command...\nfleet-secret list\nfleet-secret forget NAME\nfleet-secret work-profile on|off|status   (the owner\'s, from their own terminal)\n\nRequests live 1 hour; each waiter waits 90 seconds by default. Killing a waiter leaves the ask pending.\nExit: saved 0, declined 3, request expired 4, still pending 5, cancelled 6, error 2. run preserves command exit status.\nNo get operation. Exact output is masked; deliberately transformed values can still leak.';

function waitOptions(args, ttlAllowed) {
  const options = { timeout: 90, ttl: 3600 };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] === '--timeout' ? 'timeout' : ttlAllowed && args[i] === '--ttl' ? 'ttl' : '';
    const n = Number(args[i + 1]);
    if (!key || !Number.isFinite(n) || n <= 0 || n > 3600) throw new Error('invalid wait or lifetime option');
    options[key] = n;
  }
  return options;
}
async function waitFor(dir, row, seconds) {
  const until = performance.now() + seconds * 1000;
  for (;;) {
    const r = requestStatus(dir, row.id);
    if (r.status !== 'pending') {
      console.log(r.status === 'saved' ? `saved ${r.name}` : r.status);
      process.exitCode = { saved: 0, declined: 3, timeout: 4, cancelled: 6 }[r.status] ?? 2;
      return;
    }
    if (performance.now() >= until) {
      console.log(`pending ${r.name}: the owner has not answered yet; run fleet-secret wait ${r.name} to keep waiting`);
      process.exitCode = 5; return;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(1, until - performance.now()))));
  }
}

// Hold enough bytes to recognize a value split over any number of stdout/stderr chunks.
// Match original bytes once: a replacement label must never be scanned as another value.
export function maskStream(secrets) {
  const patterns = secrets.map(s => ({ bytes: Buffer.from(s.value), label: Buffer.from(`[secret:${s.name}]`) })).sort((a, b) => b.bytes.length - a.bytes.length);
  const hold = Math.max(...patterns.map(s => s.bytes.length)) - 1;
  let pending = Buffer.alloc(0);
  function drain(stream, final) {
    const end = final ? pending.length : Math.max(0, pending.length - hold);
    let i = 0, start = 0;
    while (i < end) {
      const match = patterns.find(p => pending.subarray(i, i + p.bytes.length).equals(p.bytes));
      if (match) { stream.push(pending.subarray(start, i)); stream.push(match.label); i += match.bytes.length; start = i; }
      else i++;
    }
    stream.push(pending.subarray(start, i)); pending = pending.subarray(i);
  }
  return new Transform({ transform(chunk, enc, done) { pending = Buffer.concat([pending, chunk]); drain(this, false); done(); }, flush(done) { drain(this, true); done(); } });
}
function sessionName() {
  if (process.env.CLAUDE_FLEET_SESSION) return process.env.CLAUDE_FLEET_SESSION;
  if (process.env.CLAUDE_FLEET_SLOT) return process.env.CLAUDE_FLEET_SLOT;
  if (process.env.CLAUDE_FLEET_SOCK && process.env.TMUX_PANE) {
    try { return execFileSync('tmux', ['-u', '-L', process.env.CLAUDE_FLEET_SOCK, 'display-message', '-p', '-t', process.env.TMUX_PANE, '#S'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  }
  return 'local';
}
// A GHOST'S SESSION, as far as a command can tell: run from inside the ghosts home, or with the
// fleet slot of a ghost there. A ghost can clear both (cd elsewhere, unset the slot), which is why
// the guard refuses `fleet-secret work-profile` outright too (lib/ghost-guard.mjs): this is the
// second lock, for a session the guard does not watch.
async function ghostSession() {
  const { ghostsHome } = await import('../lib/ghosts.mjs');
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const home = real(ghostsHome());
  const inside = (p) => p === home || p.startsWith(home + path.sep);
  if (inside(real(process.cwd()))) return true;
  const slot = process.env.CLAUDE_FLEET_SLOT || '';
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slot) && fs.existsSync(path.join(home, slot, '.ghost.json'));
}
// THE WORK PROFILE (lib/secrets.mjs, THE WORK PROFILE, BY THE OWNER'S OPT-IN): status reads it,
// on and off are the owner's. On says once what it means.
async function workProfile(args) {
  const [what, ...rest] = args;
  if (rest.length || !['on', 'off', 'status'].includes(what)) throw new Error('usage: fleet-secret work-profile on|off|status');
  const say = (st) => console.log(`work profile ${st.profile}: ${st.on ? `on${st.at ? ` since ${new Date(st.at).toISOString()}` : ''}` : 'off (fleet-secret work-profile on to keep secrets for it)'}`);
  if (what === 'status') { say(workProfileStatus()); return; }
  if (await ghostSession()) {
    console.error('fleet-secret: the work profile is the owner\'s to turn on or off, from their own terminal, never from a ghost\'s session');
    process.exitCode = 2; return;
  }
  const st = setWorkProfile(what === 'on', { by: 'terminal' });
  if (st.on) console.log(WORK_PROFILE_THREAT);
  say(st);
}
async function main() {
  const [verb, ...args] = process.argv.slice(2);
  if (verb === '--help' || verb === '-h') { console.log(usage); return; }
  if (verb === 'work-profile') return workProfile(args);
  if (!['request', 'wait', 'cancel', 'run', 'list', 'forget'].includes(verb)) throw new Error('unknown secret operation');
  const dir = secretDir();
  if (verb === 'list') { if (args.length) throw new Error('list takes no arguments'); for (const r of listSecrets(dir)) console.log(`${r.name}\t${r.sock ? r.sock + '/' : ''}${r.session}\t${new Date(r.at).toISOString()}`); return; }
  // A sign-in's and a source's values are the owner's sheet's to remove (signin-remove), never a
  // session's: a ghost that forgot its own password would only look like a broken sign-in.
  if (verb === 'forget') { if (args.length !== 1) throw new Error('forget takes one name'); if (RESERVED.test(args[0])) throw new Error('kept for a sign-in'); forgetSecret(dir, args[0]); return; }
  if (verb === 'cancel') {
    if (args.length !== 1) throw new Error('cancel takes one name');
    cancelRequest(dir, args[0]); console.log(`cancelled ${args[0]}`); return;
  }
  if (verb === 'request' || verb === 'wait') {
    const count = verb === 'request' ? 2 : 1;
    if (args.length < count) throw new Error('missing request arguments');
    const opts = waitOptions(args.slice(count), verb === 'request');
    const row = verb === 'request'
      ? createRequest(dir, { name: args[0], why: args[1], session: sessionName(), sock: process.env.CLAUDE_FLEET_SOCK || '', timeout: opts.ttl })
      : namedRequest(dir, args[0]);
    await waitFor(dir, row, opts.timeout); return;
  }
  if (!args[0] || args[1] !== '--' || args.length < 3) throw new Error('usage: fleet-secret run NAME[,NAME2] -- command...');
  const names = [...new Set(args[0].split(','))]; names.forEach(validName);
  const secrets = commandSecrets(dir, names), env = { ...process.env };
  for (const s of secrets) env[s.name] = s.value;
  const child = spawn(args[2], args.slice(3), { env, stdio: ['inherit', 'pipe', 'pipe'] });
  child.stdout.pipe(maskStream(secrets)).pipe(process.stdout);
  child.stderr.pipe(maskStream(secrets)).pipe(process.stderr);
  const forward = signal => child.kill(signal);
  const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  await new Promise(resolve => {
    let failed = false;
    child.on('error', () => { failed = true; console.error('fleet-secret: could not start command'); });
    child.on('close', (code, signal) => { process.exitCode = failed ? 127 : code ?? (signal === 'SIGINT' ? 130 : 143); resolve(); });
  });
  process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate);
}
main().catch(() => { console.error('fleet-secret: request failed; check arguments, profile, or secret store'); process.exitCode = 2; });
