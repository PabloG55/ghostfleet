#!/usr/bin/env node
// browser-stall — a Chrome that stops answering is a red row, not a hung job.
//
//     node test/helpers/browser-stall.mjs        # "name <US> want <US> got" rows
//
// THE HANG THIS EXISTS FOR. Every CDP reply used to be awaited with no deadline, so a browser
// that went quiet held its caller forever, and the macOS CI leg twice sat inside a fleet-look
// group until the job's 30-minute timeout cancelled it, with a Chrome and a node still alive
// at the cancel and not one row to say where. Here the quiet is made on purpose: THIS run's
// Chrome, addressed by the pid launch() hands back and by nothing broader, is stopped with
// SIGSTOP, which keeps its socket open and its answers away — the shape of a wedged browser
// rather than a dead one, where a closed socket would have failed loudly on its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, serveDir, findChrome } from '../../lib/browser.mjs';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
// The helper bounds ITSELF as well, so a regression in the very thing it tests cannot turn
// it into the hang it is here to rule out.
setTimeout(() => { is('a stalled browser is let go', 'yes', 'no: browser-stall itself ran past 180s'); done(1); }, 180000).unref();

const CALL_MS = 2000;
let b = null, r = null, srv = null, webdir = '', firstTmp = '', tmpTmp = '', shimDir = '', againDir = '';
const realChrome = findChrome();
// EVERY START COUNTED, and each made what the row needs. $CHROME becomes a wrapper that writes down
// that it was started and then runs, start by start, what `plan` says: the real browser, or
// quiet-chrome.mjs, which goes silent (or refuses) at a named call. A plan that runs out is the real
// one, so a start nobody asked for shows as a count and never as a missing browser. What the library
// says about a start of its own goes to a file of this helper's, never the suite's: these are on purpose.
const plan = (...starts) => {
  againDir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gf-stall-again-'));
  const at = (n) => path.join(againDir, n), quote = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
  const quiet = fileURLToPath(new URL('./quiet-chrome.mjs', import.meta.url));
  const cases = starts.map((how, i) => how === 'real' ? '' : `  ${i + 1}) exec ${quote(process.execPath)} ${quote(quiet)} ${how} "$@" ;;\n`).join('');
  for (const n of ['starts', 'said']) fs.writeFileSync(at(n), '');
  fs.writeFileSync(at('chrome'), `#!/bin/sh\necho "$$" >> ${quote(at('starts'))}\ncase "$(wc -l < ${quote(at('starts'))} | tr -d ' ')" in\n${cases}  *) exec ${quote(realChrome)} "$@" ;;\nesac\n`, { mode: 0o755 });
  process.env.CHROME = at('chrome'); process.env.CF_BROWSER_LOG = at('said');
  const lines = (n) => fs.readFileSync(at(n), 'utf8').split('\n').filter(Boolean);
  return { starts: () => lines('starts').length, said: () => lines('said'),
           alive: () => lines('starts').filter((p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } }).length };
};
try {
  const later = realChrome ? plan('real') : null;
  try { b = await launch({ width: 400, height: 300, callMs: CALL_MS }); }
  catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { rows.push('#SKIP' + US + 'a stalled browser' + US + 'no chrome'); done(0); }
    throw e;
  }
  is('a browser that answers answers', 2, await b.evaluate(() => 1 + 1));
  process.kill(-b.pid, 'SIGSTOP');
  const t0 = Date.now();
  let err = '';
  try { await b.evaluate(() => 1 + 1); err = 'it answered'; } catch (e) { err = String((e && e.message) || e); }
  const took = Date.now() - t0;
  is('a call to a stopped browser fails instead of waiting', 'yes',
     took < CALL_MS * 3 ? 'yes' : `no: it took ${took}ms against a ${CALL_MS}ms deadline`);
  is('...and says which call and why', 'Runtime.evaluate: no answer from Chrome in 2s', err);
  await b.close();
  let alive = 'gone';
  try { process.kill(b.pid, 0); alive = 'still running'; } catch {}
  is('...and close() still ends it', 'gone', alive);
  is('...and a browser that goes silent after its launch is not started again', '1 start, 0 said', `${later.starts()} start, ${later.said().length} said`);

  // ── a PAGE that stops answering while its browser still does ────────────────────────
  // lib/browser.mjs `replaceStuckPage`: an evaluate nobody answered runs ONCE more on a
  // fresh page. The danger in that is a retry that makes a real failure disappear, so each
  // row below is one way it must NOT: a wrong answer, a thrown error, a page that is silent
  // twice, and a launch that never asked for it. The silence is made by the page itself
  // (an endless loop) because that is the one stall that leaves the browser answering.
  webdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-stall-'));
  fs.writeFileSync(path.join(webdir, 'index.html'), '<!doctype html><title>stall</title>');
  srv = await serveDir(webdir);
  r = await launch({ width: 400, height: 300, callMs: CALL_MS, replaceStuckPage: true });
  await r.call('Page.navigate', { url: srv.base + '/index.html' });
  for (let i = 0; i < 100 && (await r.evaluate(() => document.readyState).catch(() => '')) !== 'complete'; i++) await new Promise(x => setTimeout(x, 100));
  // Stuck once, fine the second time: the flag lives in localStorage, which the fresh page
  // shares with the one it replaced.
  const spinOnce = () => { if (!localStorage.getItem('spun')) { localStorage.setItem('spun', '1'); for (;;) {} } return 'answered'; };
  const t1 = Date.now();
  is('a page silent once is answered on a fresh page', 'answered', await r.evaluate(spinOnce).catch(e => 'threw: ' + e.message));
  is('...and that is recorded, naming the call that went unanswered', 'yes',
     r.retries.length === 1 && /^Runtime\.evaluate: no answer from Chrome in 2s/.test(r.retries[0]) ? 'yes' : 'no: ' + JSON.stringify(r.retries));
  is('...within a bound', 'yes', Date.now() - t1 < 30000 ? 'yes' : 'no: ' + (Date.now() - t1) + 'ms');
  is('...on the page it was on, not a blank one', 'http://127.0.0.1', (await r.evaluate(() => location.origin)).replace(/:\d+$/, ''));
  is('a page that answers wrongly is handed back as it is', 'wrong', await r.evaluate(() => 'wrong'));
  let thrown = '';
  try { await r.evaluate(() => { throw new Error('page said no'); }); thrown = 'it did not throw'; } catch (e) { thrown = String(e.message).replace(/ \(line \d+\)$/, ''); }
  is('a page that throws still throws', 'Error: page said no', thrown);
  is('...and neither is retried', 1, r.retries.length);
  let twice = '';
  try { await r.evaluate(() => { for (;;) {} }); twice = 'it answered'; } catch (e) { twice = String(e.message); }
  is('a page silent twice is a red row, after exactly one retry', 'Runtime.evaluate: no answer from Chrome in 2s|2', twice + '|' + r.retries.length);
  await r.close(); r = null;
  // Not asked for, not done: every other caller keeps the failure it always had.
  r = await launch({ width: 400, height: 300, callMs: CALL_MS });
  let plain = '';
  try { await r.evaluate(() => { for (;;) {} }); plain = 'it answered'; } catch (e) { plain = String(e.message); }
  is('a launch that did not ask for a retry gets none', 'Runtime.evaluate: no answer from Chrome in 2s|0', plain + '|' + (r.retries || []).length);
  await r.close(); r = null;

  // ── a Chrome that never answers its first page ─────────────────────────────────────
  // lib/browser.mjs launch(): the state a macOS runner left eight launches in. One new browser, once,
  // and said. The danger is the same as above, a second chance that hides a failure, so the rows
  // after the first are the ways it must not have one: silent twice, and answered with an error.
  const again = plan('silent Page.enable', 'real');
  const t2 = Date.now();
  r = await launch({ width: 400, height: 300, callMs: CALL_MS }).catch((e) => ({ close() {}, evaluate: async () => `threw: ${e.message}` }));
  is('a Chrome that never answers its first page is started again, and the new one answers', 'answered', await r.evaluate(() => 'answered'));
  is('...once, with the silent one ended', '2 starts, 1 alive', `${again.starts()} starts, ${again.alive()} alive`);
  is('...and it is said in one line: which check, which call, and that the browser itself was silent', 'yes',
     again.said().length === 1 && /^browser-stall\.mjs: Chrome never answered its first page \(Page\.enable: no answer from Chrome in 2s\); the browser itself is silent too.*Started a new one, once\.$/.test(again.said()[0]) ? 'yes' : 'no: ' + JSON.stringify(again.said()));
  // macOS alone has `sample`. The stand-in is node, so the row asks for a named frame, not for which.
  if (process.platform === 'darwin')
    is('...with what its main thread was in', 'yes', /, its main thread in \S.* \(\S.*\) < /.test(again.said()[0] || '') ? 'yes' : 'no: ' + (again.said()[0] || 'nothing said'));
  is('...within a bound', 'yes', Date.now() - t2 < 45000 ? 'yes' : 'no: ' + (Date.now() - t2) + 'ms');
  await r.close(); r = null;
  const launched = () => launch({ width: 400, height: 300, callMs: CALL_MS }).then(async (x) => { await x.close(); return 'it launched'; }, (e) => String(e.message));
  // The other call macOS runners stopped at, and then a second silence, which stays the red it was.
  const twiceQuiet = plan('silent Runtime.enable', 'silent Page.enable', 'real');
  is('a second Chrome that is silent too is the failure it always was, and there is no third', 'Page.enable: no answer from Chrome in 2s|2 starts|1 said|0 alive',
     `${await launched()}|${twiceQuiet.starts()} starts|${twiceQuiet.said().length} said|${twiceQuiet.alive()} alive`);
  const refused = plan('error Page.enable', 'real');
  is('a first call answered with an error is not a silence: no second start', 'refused by the stand-in|1 starts|0 said',
     `${((await launched()).match(/refused by the stand-in/) || ['it launched'])[0]}|${refused.starts()} starts|${refused.said().length} said`);
  if (realChrome) process.env.CHROME = realChrome;
  // The two launches below are stopped on purpose as well. With no file named, what the library says
  // goes to their stderr, which nobody reads.
  delete process.env.CF_BROWSER_LOG;

  // ── a launch whose FIRST TAB never opens ───────────────────────────────────────────
  // launch() starts Chrome and then opens a tab in it. A call of that opening left unanswered
  // threw out of launch() with Chrome still running: the caller was handed no close(), and
  // Chrome's child handle and socket kept the caller's process alive for good, its finally run
  // and its rows printed. Asked of a child process of its own, because "it ends by itself" is the
  // claim, and with a 0ms deadline, so the opening's first call cannot be answered in time. Its
  // own TMPDIR makes its profile, and every process on it, findable by that path alone.
  firstTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-stall-first-'));
  const lib = new URL('../../lib/browser.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `const { launch } = await import(${JSON.stringify(lib)}); try { await launch({ width: 400, height: 300, callMs: 0 }); console.log('it launched'); } catch (e) { console.log(String(e.message)); }`],
    { env: { ...process.env, TMPDIR: firstTmp + path.sep }, stdio: ['ignore', 'pipe', 'ignore'] });
  let said = ''; child.stdout.on('data', (d) => { said += d; });
  const exited = (ms) => new Promise((res) => {
    if (child.exitCode !== null || child.signalCode !== null) { res(true); return; }
    const t = setTimeout(() => res(false), ms); child.once('exit', () => { clearTimeout(t); res(true); });
  });
  const ended = await exited(20000);
  // Counted BEFORE anything below ends the child, so a browser it left is still there to count.
  const onProfile = () => execFileSync('ps', ['-A', '-ww', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(path.join(firstTmp, 'gf-browser-'))).length;
  const left = onProfile(), profiles = fs.readdirSync(firstTmp);
  // A child that did not end is ended through launch()'s own signal handler, which takes its browser with it.
  if (!ended) { child.kill('SIGTERM'); await exited(8000); }
  is('a launch whose first tab never opens throws, naming the call', 'Target.createTarget: no answer from Chrome in 0s', said.split('\n')[0]);
  is('...and its caller ends by itself, with no browser left on that profile and no profile left', 'yes|0|[]',
     `${ended ? 'yes' : 'no: still running 20s later'}|${left}|${JSON.stringify(profiles)}`);

  // ── what the browser itself writes to its temp folder goes with its profile ───────────────
  // The row above went red on a Linux runner with ["com.google.Chrome.chrome_url_fetcher_.yBr3Vy"]:
  // nothing of the profile was left, but Chrome had written a file of its own to TMPDIR, outside
  // the profile, and was killed before it removed it. Chrome writes one only now and then, so the
  // row above could not show it on demand. A STAND-IN BROWSER does: it writes that file into the
  // TMPDIR it was started with, as Chrome does, and runs the real one. The same stalled launch as
  // above, and the caller's temp folder must be as empty after it as before.
  const real = findChrome();
  if (real) {
    tmpTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-stall-tmp-'));
    shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-stall-shim-'));
    const shim = path.join(shimDir, 'chrome');
    fs.writeFileSync(shim, `#!/bin/sh\nmktemp "\${TMPDIR%/}/com.google.Chrome.chrome_url_fetcher_.XXXXXX" >/dev/null\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    const c2 = spawn(process.execPath, ['--input-type=module', '-e',
      `const { launch } = await import(${JSON.stringify(lib)}); try { await launch({ width: 400, height: 300, callMs: 0 }); } catch {}`],
      { env: { ...process.env, CHROME: shim, TMPDIR: tmpTmp + path.sep }, stdio: 'ignore' });
    const done2 = await new Promise((res) => { const t = setTimeout(() => res(false), 20000); c2.once('exit', () => { clearTimeout(t); res(true); }); });
    if (!done2) { c2.kill('SIGTERM'); await new Promise((res) => { const t = setTimeout(res, 8000); c2.once('exit', () => { clearTimeout(t); res(); }); }); }
    is('...and what the browser wrote to its own temp folder is gone with its profile, not left in the caller\'s', 'yes|[]',
       `${done2 ? 'yes' : 'no: still running 20s later'}|${JSON.stringify(fs.readdirSync(tmpTmp))}`);

    // ── a process that outlives its Chrome does not hold the caller ─────────────────────────
    // Chrome's crash handler is in a process group of its own and has Chrome's stderr. After a Chrome that
    // lived 20 s it stayed for half a minute to three, and the caller of close() with it: its rows were
    // printed, and its file did not end. A stand-in leaves such a process on demand, for 25 s.
    const kept = path.join(shimDir, 'kept');
    fs.writeFileSync(shim, `#!/bin/sh\n${JSON.stringify(process.execPath)} -e 'const p = require("child_process").spawn("sleep", ["25"], { detached: true, stdio: ["ignore", "ignore", "inherit"] }); require("fs").writeFileSync(process.argv[1], String(p.pid)); p.unref()' ${JSON.stringify(kept)}\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    const c3 = spawn(process.execPath, ['--input-type=module', '-e',
      `const { launch } = await import(${JSON.stringify(lib)}); const b = await launch({ width: 400, height: 300 }); await b.close(); console.log('closed');`],
      { env: { ...process.env, CHROME: shim }, stdio: ['ignore', 'pipe', 'ignore'] });
    let closedAt = 0; c3.stdout.on('data', () => { closedAt ||= Date.now(); });   // the first: the library says a line of its own at the exit
    const after = await new Promise((res) => c3.once('exit', () => res(Date.now() - closedAt)));
    const pid = Number(fs.readFileSync(kept, 'utf8'));
    let there = 'there'; try { process.kill(pid, 0); } catch { there = 'gone'; }
    is('a process that outlives its Chrome and has its stderr does not hold whoever closed it', 'yes, and it is still there', `${after < 8000 ? 'yes' : `no: ${after} ms after close()`}, and it is still ${there}`);
    try { process.kill(pid); } catch {}
  }
} catch (e) {
  is('browser-stall ran', 'yes', `no: ${String((e && e.message) || e)}`);
} finally {
  if (b) { try { process.kill(-b.pid, 'SIGCONT'); } catch {} try { await b.close(); } catch {} }
  if (r) { try { await r.close(); } catch {} }
  if (srv) srv.close();
  if (webdir) { try { fs.rmSync(webdir, { recursive: true, force: true }); } catch {} }
  if (firstTmp) { try { fs.rmSync(firstTmp, { recursive: true, force: true }); } catch {} }
  for (const d of [tmpTmp, shimDir, againDir]) if (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
}
done(0);
