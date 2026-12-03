#!/usr/bin/env node
// fleet-secret — ask through the owner's modal, then use a saved value by name.
// Prevents accidental transcript/log/context disclosure. A session can deliberately
// transform a value (base64, split it) and print it; this is not a sandbox.
// There is no get verb. Works identically for Claude, Codex and other fleet agents.
import { spawn, execFileSync } from 'node:child_process';
import { Transform } from 'node:stream';
import { secretDir, validName, createRequest, requestStatus, removeRequest, listSecrets, forgetSecret, commandSecrets } from '../lib/secrets.mjs';

const usage = 'fleet-secret request NAME "why" [--timeout seconds]\nfleet-secret run NAME[,NAME2] -- command...\nfleet-secret list\nfleet-secret forget NAME\n\nExit: saved 0, declined 3, timeout/cancelled 4, error 2. run preserves command exit status.\nNo get operation. Exact output is masked; deliberately transformed values can still leak.';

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
async function main() {
  const [verb, ...args] = process.argv.slice(2);
  if (verb === '--help' || verb === '-h') { console.log(usage); return; }
  if (!['request', 'run', 'list', 'forget'].includes(verb)) throw new Error('usage: fleet-secret request NAME "why" [--timeout seconds] | run NAME[,NAME2] -- command... | list | forget NAME');
  const dir = secretDir();
  if (verb === 'list') { if (args.length) throw new Error('list takes no arguments'); for (const r of listSecrets(dir)) console.log(`${r.name}\t${r.sock ? r.sock + '/' : ''}${r.session}\t${new Date(r.at).toISOString()}`); return; }
  if (verb === 'forget') { if (args.length !== 1) throw new Error('forget takes one name'); forgetSecret(dir, args[0]); return; }
  if (verb === 'request') {
    if (args.length !== 2 && !(args.length === 4 && args[2] === '--timeout')) throw new Error('usage: fleet-secret request NAME "why" [--timeout seconds]');
    const row = createRequest(dir, { name: args[0], why: args[1], session: sessionName(), sock: process.env.CLAUDE_FLEET_SOCK || '', timeout: args.length === 4 ? Number(args[3]) : 300 });
    const stop = () => { removeRequest(dir, row.id); process.exit(4); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      for (;;) {
        const r = requestStatus(dir, row.id);
        if (r.status !== 'pending') { console.log(r.status === 'saved' ? `saved ${r.name}` : r.status); process.exitCode = { saved: 0, declined: 3, timeout: 4 }[r.status] ?? 2; return; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } finally { removeRequest(dir, row.id); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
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
