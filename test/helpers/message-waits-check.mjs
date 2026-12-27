#!/usr/bin/env node
// A MESSAGE IS NOT AN ANSWER: bin/fleet-schedule and bin/fleet-send at a pane that is asking something. The
// Enter behind a "continue" scheduled hours before said yes to a command on codex, and a send did the same.
//   A pane here is a real capture of a question. A key answers it and leaves an input box; what the box is
// sent is logged. The grid's own schedule and cancel are lifted out of bin/fleet-grid.mjs, so what is
// cancelled here is what the `s` screen cancels.
//   MESSAGE_WAITS_SOURCE=<dir> runs that checkout's commands instead, which is how the rows are watched red.
// Prints one row per line, name \x1f want \x1f got.
import fs from 'node:fs';
if (process.argv[2] === '--pane') {
  // --pane <capture> <log> <question|box|later>: later asks its question once words are in the box
  const [, , , file, log, mode] = process.argv, rule = '─'.repeat(60);
  let asking = mode === 'question', later = mode === 'later', typed = '';
  const say = (l) => fs.appendFileSync(log, l + '\n');
  const paint = () => process.stdout.write('\x1b[2J\x1b[H' + (asking ? fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-(process.stdout.rows - 1)).join('\r\n') : `${rule}\r\n❯ ${typed}\r\n${rule}\r\n  acme-api`));
  process.stdin.setRawMode(true); paint();
  process.stdin.on('data', (b) => { for (const k of b.toString('utf8')) {
    if (asking) { if (k === '\r' || k === '1') { say(`answered by ${k === '1' ? 'its number' : 'Enter'}`); asking = false; } }
    else if (k === '\r') { say(`sent: ${typed}`); typed = ''; }
    else { typed += k; if (later) { later = false; setTimeout(() => { asking = true; paint(); }, 0); } }
  } paint(); });
  setInterval(() => {}, 60000);
} else {
  await import('./isolated.mjs');
  const { reapTmux, rmDir } = await import('./reap.mjs');
  const [os, path, { execFileSync, spawn }, { fileURLToPath }] = await Promise.all(['node:os', 'node:path', 'node:child_process', 'node:url'].map(m => import(m)));
  const me = fileURLToPath(import.meta.url), root = path.resolve(path.dirname(me), '../..'), src = process.env.MESSAGE_WAITS_SOURCE || root;
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-waits-')));
  reapTmux(tmp);
  const rows = [], is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const until = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) { const v = f(); if (v) return v; } return f(); };
  const SOCK = 'gf-waits', F = path.join(tmp, 'fleet'); fs.mkdirSync(F); fs.mkdirSync(path.join(tmp, 'cfg'));
  const env = { ...process.env, TMUX: '', TMUX_PANE: '', TMUX_TMPDIR: tmp, CLAUDE_FLEET_DIR: F, CLAUDE_CONFIG_DIR: path.join(tmp, 'cfg'), CLAUDE_FLEET_AWAKE: 'off',
    CLAUDE_FLEET_SCHED_EVERY: '0.3', CLAUDE_FLEET_SUBMIT_DELAY: '0.1', PATH: `${src}/bin:${process.env.PATH}` };
  for (const k of ['CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_SCHED_HELD', 'CLAUDE_FLEET_SEND_REPORT', 'CODEX_HOME']) delete env[k];
  const tmux = (...a) => { try { return execFileSync('tmux', ['-u', '-L', SOCK, '-f', '/dev/null', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const kill = (pid) => { try { process.kill(-pid, 'SIGTERM'); } catch {} };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let n = 0; const started = [];
  const pane = async (capture, mode = 'question', agent = 'claude') => {
    const s = `w${++n}`, log = path.join(tmp, `${s}.log`); fs.writeFileSync(log, ''); fs.writeFileSync(path.join(F, `${SOCK}.${s}.agent`), agent + '\n');
    tmux('new-session', '-d', '-x', '120', '-y', '60', '-s', s, `'${process.execPath}' '${me}' --pane '${path.join(root, 'test/fixtures', capture)}' '${log}' ${mode}`);
    await until(() => tmux('capture-pane', '-p', '-t', s).trim()); await sleep(100);
    return { s, log: () => read(log).trim().split('\n').join(' + ') || 'nothing', answer: () => tmux('send-keys', '-t', s, '-l', '1'),
      filed: () => read(path.join(F, `${SOCK}.inbox`)).split('\n').filter(l => l.split('\t')[1] === s).map(l => l.split('\t').slice(2).join(': ')) };
  };
  const run = (cmd, args, more = {}) => { const p = spawn('bash', [path.join(src, 'bin', cmd), ...args], { env: { ...env, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { pid: p.pid, code: null, out: '' }; started.push(p.pid); p.stdout.on('data', d => { r.out += d; }); p.stderr.on('data', d => { r.out += d; }); p.on('close', c => { r.code = c; }); return r; };
  const schedule = (s, words = 'continue') => run('fleet-schedule', [SOCK, s, '0', words]);
  // The grid's own marker, schedule and cancel.
  const M = await import(path.join(root, 'lib/sched-marker.mjs'));
  const grid = fs.readFileSync(path.join(src, 'bin/fleet-grid.mjs'), 'utf8');
  const lifted = grid.slice(grid.indexOf('function schedMarker('), grid.indexOf('// ── text helpers')).replace('fileURLToPath(import.meta.url)', JSON.stringify(path.join(src, 'bin/fleet-grid.mjs')));
  const G = new Function('fs', 'path', 'spawn', 'process', 'FLEET_DIR', 'SOCK', 'parseWhen', 'schedFile', 'readSchedFile', `${lifted}; return { schedule, cancelSchedule, readSched };`)(fs, path, spawn, { env, kill: process.kill.bind(process) }, F, SOCK, Number, M.schedFile, M.readSched);
  const card = (s) => { try { return JSON.parse(execFileSync(process.execPath, [path.join(src, 'bin/fleet-grid.mjs'), SOCK, '--json'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).cards.find(c => c.name === s)?.sched?.msg ?? 'none'; } catch (e) { return `no card: ${e.message}`.slice(0, 120); } };
  const book = (s, words) => G.schedule(s, Math.floor(Date.now() / 1000), words, SOCK, F, env);
  try {
    // ── a scheduled prompt waits for the answer, in every agent ─────────────────────────────
    for (const [agent, capture] of [['claude', 'claude-permission-bash.txt'], ['codex', 'codex-approval.txt'], ['opencode', 'opencode-permission.txt'], ['agy', 'agy-permission.txt']]) {
      const w = await pane(capture, 'question', agent), p = schedule(w.s);
      await until(() => w.filed().length, 8000); await sleep(1500);
      is(`${agent}: a scheduled prompt answers nothing, and still waits`, ['nothing', null], [w.log(), p.code]);
      is('...its lead is told once, and what it waits behind', [1, true], [w.filed().length, /^need-you: a scheduled prompt waits until this is answered — permission/.test(w.filed()[0] || '')]);
      w.answer(); await until(() => p.code !== null);
      is('...answered by a person, it goes in, once', ['answered by its number + sent: continue', 0], [w.log(), p.code]);
    }
    const menu = await pane('claude-bypass-consent-80col.txt'), pm = schedule(menu.s); await sleep(2500);
    is('a menu with no numbers holds it too', ['nothing', null], [menu.log(), pm.code]); kill(pm.pid);
    const free = await pane('codex-approval.txt', 'box', 'codex'), pf = schedule(free.s, 'read the notes'); await until(() => pf.code !== null);
    is('with no question up it goes in at once, and nothing is filed', ['sent: read the notes', 0, 0], [free.log(), pf.code, free.filed().length]);
    const under = await pane('codex-approval.txt', 'later', 'codex'), pu = schedule(under.s); await until(() => under.filed().length, 8000); await sleep(1000);
    is('a question that comes up under the words gets no Enter', ['nothing', null], [under.log(), pu.code]);
    under.answer(); await until(() => pu.code !== null);
    is('...and once it is answered the Enter sends the words', ['answered by its number + sent: continue', 0], [under.log(), pu.code]);

    // ── cancelled while it waits ────────────────────────────────────────────────────────────
    const c = await pane('codex-approval.txt', 'question', 'codex'); book(c.s, 'run the suite');
    const pid = G.readSched(c.s)?.pid; started.push(pid); await until(() => c.filed().length, 8000); await sleep(1300);
    is('the card goes on showing a schedule that is past its time and waits', 'run the suite', card(c.s));
    G.cancelSchedule(c.s); await until(() => !alive(pid), 5000);
    is('cancelled there, its process is gone', false, alive(pid));
    c.answer(); await sleep(1500);
    is('...and the answer that comes later sends nothing', 'answered by its number', c.log());
    is('...nor does the card show it', 'none', card(c.s));
    const r = await pane('codex-approval.txt', 'question', 'codex'); book(r.s, 'the old words'); started.push(G.readSched(r.s)?.pid); await until(() => r.filed().length, 8000);
    book(r.s, 'the new words'); const pid2 = G.readSched(r.s)?.pid; started.push(pid2); await sleep(1500);
    r.answer(); await until(() => !alive(pid2));
    is('a new time takes the place of the one that waits', 'answered by its number + sent: the new words', r.log());
    is('...and what was sent leaves no marker', null, G.readSched(r.s));

    const hand = await pane('codex-approval.txt', 'box', 'codex'); G.schedule(hand.s, Math.floor(Date.now() / 1000) + 600, 'for later', SOCK, F, env); started.push(G.readSched(hand.s)?.pid);
    const ph = schedule(hand.s, 'by hand'); await until(() => ph.code !== null);
    is('a prompt scheduled by hand goes in and leaves the one on the card', ['sent: by hand', 'for later', 'for later'], [hand.log(), G.readSched(hand.s)?.msg, card(hand.s)]);
    G.cancelSchedule(hand.s);

    // ── the same words, scheduled again and again ───────────────────────────────────────────
    const five = await pane('codex-approval.txt', 'question', 'codex'), ps = [];
    for (let i = 0; i < 5; i++) { ps.push(schedule(five.s, 'check the build')); await sleep(i < 3 ? 700 : 0); }
    const other = schedule(five.s, 'and the docs'); await until(() => ps.filter(p => p.code === null).length === 1 && five.filed().length > 1, 8000);
    is('five of the same words: one of them waits', 1, ps.filter(p => p.code === null).length);
    is('...others wait beside it', null, other.code);
    is('...one row for each that waits', 2, five.filed().length);
    five.answer(); await until(() => [...ps, other].every(p => p.code !== null)); await sleep(300);
    is('...and the answer brings each once', ['answered by its number', 'sent: and the docs', 'sent: check the build'], five.log().split(' + ').sort());

    const gone = await pane('codex-approval.txt', 'question', 'codex'), pg = schedule(gone.s); await until(() => gone.filed().length, 8000);
    tmux('kill-session', '-t', gone.s); await until(() => pg.code !== null);
    is('its session closed while it waited: said, as not delivered', ['failed: a scheduled prompt not delivered — the session closed before its question was answered', 1], [gone.filed()[1], pg.code]);

    // ── fleet-send, in an agent that is not Claude ──────────────────────────────────────────
    for (const [agent, capture] of [['codex', 'codex-approval.txt'], ['opencode', 'opencode-permission.txt']]) for (const how of [[], ['--now']]) {
      const w = await pane(capture, 'question', agent), p = run('fleet-send', ['-s', SOCK, ...how, '--why', 'x', '--', w.s, 'list the routes'], { CLAUDE_FLEET_SEND_REPORT: 'a brief' });
      await until(() => p.code !== null, 30000); await sleep(300);
      is(`fleet-send${how.length ? ' --now' : ''} at ${agent}'s question: nothing is pressed, and it says so`, ['nothing', 1, true], [w.log(), p.code, /it is waiting on an answer in its pane, and an Enter there would give one: permission/.test(p.out)]);
      is('...and files it for the lead', [1, true], [w.filed().length, /^failed: a brief not delivered — it is waiting on an answer/.test(w.filed()[0] || '')]);
    }
    const q = await pane('codex-approval.txt', 'question', 'codex'), pq = run('fleet-send', ['-s', SOCK, '--would-queue', q.s]); await until(() => pq.code !== null);
    is('...and asked beforehand, it says need-you', 'need-you', pq.out.trim().split('\n').pop());
    const mid = await pane('codex-approval.txt', 'later', 'codex'), pd = run('fleet-send', ['-s', SOCK, '--', mid.s, 'list the routes']); await until(() => pd.code !== null, 30000);
    is('a question that comes up under a send gets no Enter either', ['nothing', 1, true], [mid.log(), pd.code, /pasted into 'w\d+' but not submitted — it is waiting on an answer/.test(pd.out)]);
    const ok = await pane('codex-approval.txt', 'box', 'codex'), po = run('fleet-send', ['-s', SOCK, '--', ok.s, 'list the routes']); await until(() => po.code !== null, 30000);
    is('with no question up a send goes in, as before', ['sent: list the routes', 0], [ok.log(), po.code]);
  } catch (e) { is('the check ran to its end', '', String(e.stack || e).split('\n').slice(0, 2).join(' ')); } finally {
    for (const pid of started) if (pid) kill(pid);
    tmux('kill-server'); await sleep(200); rmDir(tmp);
    process.stdout.write(rows.join('\n') + '\n');
  }
}
