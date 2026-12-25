#!/usr/bin/env node
// test/helpers/ghost-speed.mjs — how long a ghost takes over three ordinary jobs on the screen.
//
//     node test/helpers/ghost-speed.mjs [checkout] [--runs 3] [--only form,orders,settings]
//                                       [--model opus] [--effort high] [--json out.json]
//
// Not a suite row: a table, and it uses the model of whoever runs it. It is run on a checkout before a
// change and on the same machine after it, and the two tables are the argument. `checkout` defaults to
// this one, so the code before a change (a `git worktree`, or `git archive` in a folder) is timed with
// this same instrument.
//
// WHAT IS REAL: Claude Code with the model named, the words a ghost's CLAUDE.md has for the screen, the
// tool itself (mcp/ghost-screen.mjs), and what the guard decides on each press (screenDecide). WHAT IS MADE
// UP: the windows (test/helpers/screen-desk.mjs) and how long each request to them takes, so the seconds
// in the tool are of that desk and no real app; and the server between the two, which is a few lines here.
// The desk has no pictures, and the ghost is told so: a job done by `look` is not measured.
//
// PER RUN: tool calls, the seconds from the session being ready to its answer, and of those the seconds a
// call was being worked on; the rest is the model. `right` is read off the desk and the answer, since a
// fast run that did not do the job is not one.
//
// NOTHING OF THE OWNER'S IS TOUCHED. The session runs in a folder of its own, thrown away after, with no
// built-in tool, no other server, none of the person's settings or hooks, and nothing of a fleet session's
// environment, so no hook here reports it as one. Nothing is kept of it.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);

// ── as the wire between the session and the tool: when each call came and when it was answered ─
if (argv[0] === '--wire') {
  const [, log, ...cmd] = argv;
  const p = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = (from, to, note) => { let b = ''; from.setEncoding('utf8'); from.on('data', (d) => { to.write(d); b += d; let i; while ((i = b.indexOf('\n')) >= 0) { let m = null; try { m = JSON.parse(b.slice(0, i)); } catch {} b = b.slice(i + 1); if (m) note(m); } }); };
  const open = new Map(), put = (j) => fs.appendFileSync(log, `${JSON.stringify(j)}\n`);
  lines(process.stdin, p.stdin, (m) => { if (m.method === 'tools/call') { open.set(m.id, { from: Date.now(), name: m.params?.name, args: m.params?.arguments }); } else if (m.method === 'notifications/cancelled') put({ cancelled: m.params }); });
  lines(p.stdout, process.stdout, (m) => { const o = open.get(m.id); if (o) { open.delete(m.id); put({ ...o, to: Date.now(), error: m.result?.isError === true, says: (m.result?.content || []).map(c => c.text || '').join(' ').slice(0, 4000) }); } });
  process.stdin.on('end', () => p.stdin.end());
  p.on('exit', (c) => process.exit(c ?? 1));
} else await main();

async function main() {
  const opt = (name, d) => { const i = argv.indexOf(name); return i < 0 ? d : argv[i + 1]; };
  const ROOT = path.resolve(argv[0] && !argv[0].startsWith('--') ? argv[0] : path.join(HERE, '../..'));
  const RUNS = Number(opt('--runs', 3)), ONLY = String(opt('--only', '')).split(',').filter(Boolean), MODEL = opt('--model', 'opus'), EFFORT = opt('--effort', 'high');
  const G = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-guard.mjs')).href), M = await import(pathToFileURL(path.join(ROOT, 'lib/ghosts-model.mjs')).href);

  const JOBS = [
    ['form', 'In the window "New client", fill in the client: name Acme Norte, tax number 0991234567, city Quito, phone 555 0142. Then go to the next page, and tell me the client reference it shows.',
      (s, said) => s.page === 2 && s.name === 'Acme Norte' && s.tax === '0991234567' && s.city === 'Quito' && s.phone === '555 0142' && /CL-4417/.test(said)],
    ['orders', 'In the window "Orders", find order A-1027 and open it. Tell me its carrier.', (s, said) => s.open === 'r26' && /North Rail/.test(said)],
    ['settings', 'In the window "Toolbox", open Settings, turn on Show totals, make the report weekly, and save. Tell me what the window says after.',
      (s, said) => !s.sheet && s.totals === true && s.every === 'Weekly' && /weekly report, totals on/i.test(said)],
  ].filter(([n]) => !ONLY.length || ONLY.includes(n));

  // The session's own environment: whose login, and nothing that says it is part of a fleet.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_FLEET_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_EFFORT$|CLAUDE_PID$|AI_AGENT$|TMUX)/.test(k)));
  env.DISABLE_AUTOUPDATER = '1';

  const out = [];
  for (const [job, ask, right] of JOBS) for (let n = 1; n <= RUNS; n++) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-speed-')));
    const held = [];
    const server = http.createServer((req, res) => {
      const parts = []; req.on('data', d => parts.push(d));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(parts).toString('utf8')), d = body.did ? { verdict: 'allow' } : G.screenDecide(body, {});
        if (d.verdict !== 'allow') held.push(body.target?.name);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(d.verdict === 'allow' ? { verdict: 'allow', text: 'ok' } : { verdict: 'hold', reason: 'Held for the owner. Say so in one line and end your turn.', text: 'held' }));
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const f = (x) => path.join(dir, x), folder = f('steady-heron');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', created: 1 }));
    fs.writeFileSync(path.join(folder, 'CLAUDE.md'), M.claudeMd({ name: 'Steady Heron', computer: true, screen: true }));
    fs.writeFileSync(f('serve.json'), JSON.stringify({ port: server.address().port }));
    fs.writeFileSync(f('mcp.json'), JSON.stringify({ mcpServers: { 'ghost-screen': { command: process.execPath,
      args: [fileURLToPath(import.meta.url), '--wire', f('calls.jsonl'), process.execPath, path.join(ROOT, 'mcp/ghost-screen.mjs'), '--dir', folder, '--serve', f('serve.json')],
      env: { GHOSTFLEET_SCREEN_HELPER: path.join(HERE, 'screen-desk.mjs'), DESK_APP: job, DESK_LOG: f('desk.jsonl') } } } }));
    const r = await session({ folder, mcp: f('mcp.json'), ask: `${ask} (These windows have no picture: read them with tree, not look.)`, env, model: MODEL, effort: EFFORT });
    server.close();
    const rows = (x) => { try { return fs.readFileSync(f(x), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const calls = rows('calls.jsonl').filter(c => c.name), left = rows('desk.jsonl').findLast(j => j.left)?.left?.[0] || {};
    // Seconds in which at least one call was being worked on: calls sent together overlap.
    let tool = 0, end = 0;
    for (const c of calls.sort((a, b) => a.from - b.from)) { const from = Math.max(c.from, end); if (c.to > from) { tool += c.to - from; end = c.to; } }
    const row = { job, n, calls: calls.length, wall: r.wall, tool, model: r.wall - tool, turns: r.turns, right: right(left, r.said) && !held.length, names: calls.map(c => c.name + (c.args?.steps ? `[${c.args.steps.length}]` : '')), said: r.said, held, detail: calls };
    out.push(row);
    console.error(`${job} ${n}: ${row.calls} calls, ${s1(row.wall)} s, tool ${s1(tool)} s, model ${s1(row.model)} s, ${row.right ? 'right' : 'WRONG'}  ${row.names.join(' ')}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (opt('--json', '')) fs.writeFileSync(opt('--json', ''), JSON.stringify({ root: ROOT, model: MODEL, effort: EFFORT, runs: out }, null, 1));
  const mid = (xs) => { const v = [...xs].sort((a, b) => a - b), k = v.length >> 1; return v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2; };
  console.log(`${MODEL}, effort ${EFFORT}, ${RUNS} runs each; median (each run)\n\n| Job | Tool calls | Seconds | In the tool | In the model | Right |\n|---|---|---|---|---|---|`);
  for (const [job] of JOBS) {
    const rs = out.filter(r => r.job === job), all = (k, say = (x) => x) => `${say(mid(rs.map(r => r[k])))} (${rs.map(r => say(r[k])).join(', ')})`;
    console.log(`| ${job} | ${all('calls')} | ${all('wall', s1)} | ${all('tool', s1)} | ${all('model', s1)} | ${rs.filter(r => r.right).length} of ${rs.length} |`);
  }
}
function s1(ms) { return (ms / 1000).toFixed(1); }

// One session, from its first word that it is ready to its answer.
function session({ folder, mcp, ask, env, model, effort }) {
  const args = ['-p', ask, '--model', model, '--effort', effort, '--tools', '', '--strict-mcp-config', '--mcp-config', mcp, '--allowedTools', 'mcp__ghost-screen', '--setting-sources', 'project',
    '--no-session-persistence', '--output-format', 'stream-json', '--verbose'];
  return new Promise((resolve) => {
    const p = spawn('claude', args, { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '', err = '', ready = 0, res = null, at = 0;
    p.stderr.on('data', d => { err += d; });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        let m = null; try { m = JSON.parse(buf.slice(0, i)); } catch {} buf = buf.slice(i + 1);
        if (m?.type === 'system' && m.subtype === 'init') { ready = Date.now(); const s = (m.mcp_servers || []).find(x => x.name === 'ghost-screen'); if (s?.status !== 'connected') err += `the tool is ${s?.status || 'not there'} `; }
        if (m?.type === 'result') { res = m; at = Date.now(); }
      }
    });
    const t = setTimeout(() => p.kill(), 300000);
    p.on('exit', () => { clearTimeout(t); if (!res || res.is_error) console.error(`the session said nothing or failed: ${err.trim().slice(-400)} ${String(res?.result || '').slice(0, 300)}`); resolve({ wall: res ? at - ready : 0, turns: res?.num_turns || 0, said: String(res?.result || '') }); });
  });
}
