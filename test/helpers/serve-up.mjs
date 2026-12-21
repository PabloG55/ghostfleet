// test/helpers/serve-up.mjs — start a throwaway fleet-serve on a port it can actually have.
//
// fleet-serve cannot be handed port 0: the port is part of its config (its origins say
// `http://localhost:<port>`), so a helper picks one first. The way every helper did it was to
// listen on 0, read the port, close it, write the config and start the server. Between the close
// and the server's bind the port belongs to nobody, and a connection this machine opens in the
// meantime can be given it as its own end. fleet-serve then dies at once, saying "port N is already
// in use", and the helper went on asking /healthz for 15 s, saw nothing and threw "the throwaway
// fleet-serve never answered", without the log line that said why. Seen once on a Linux runner,
// 19 s after the group began, which is the 15 s of polls and nothing else.
//
// So this waits for one of two EVENTS, not for a length of time: /healthz answering, or the server
// exiting. An exit that says the port is in use is the one this machine can fix, so it takes another
// port and starts again, as whoever binds a port must. Any other exit, or no answer by the deadline,
// is an error that carries the end of the server's log.
import fs from 'node:fs';
import net from 'node:net';

export const freePort = (host = '127.0.0.1') => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, host, () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
const readFrom = (f, at) => { try { return fs.readFileSync(f).subarray(at).toString('utf8'); } catch { return ''; } };
const tail = (s) => s.trim().split('\n').slice(-6).join(' | ') || 'its log is empty';

// A CHILD THAT HAS EXITED HAS ALREADY SAID SO, ONCE. `exit` is emitted a single time, so a stop
// that subscribes to it after the child is gone waits for ever. That is what three relay test files
// did: a daemon that died while starting failed the setup, the teardown then waited on an `exit`
// that had already fired, the relay stub it would have closed next kept the process alive, and
// `node --test` waited on that process until the job's 45-minute limit took the whole shard, with
// no line of output to say which file or why. exitCode/signalCode are set before `exit` is emitted,
// so they say whether it has been.
export const exited = (child) => child.exitCode !== null || child.signalCode !== null;

// SIGTERM, then SIGKILL after `ms`; resolves once the child has exited, at once if it already had.
export function stopChild(child, ms = 8000) {
  return new Promise((resolve) => {
    if (!child || exited(child)) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, ms).unref();
  });
}

// For a wait on a daemon to answer: throws, with the end of its log, once it has exited, so a
// daemon that died at start fails the wait at once and says why, instead of being polled until the
// deadline. `logs`: the file or files it writes to.
export function stillRunning(child, logs, what = 'fleet-serve') {
  if (!exited(child)) return;
  const said = [].concat(logs).map((f) => readFrom(f, 0)).join('\n');
  throw new Error(`${what} exited ${child.exitCode ?? child.signalCode} before it answered: ${tail(said)}`);
}

// configure(port): write the config that names the port. start(port, out): spawn the server with
// `out` as its stdout and stderr, and return the child. up(port): true once it answers. log: the file
// the server writes to, which this opens, for appending, so a later try never empties an earlier
// one's lines and each try's own are the ones after where it began.
export async function serveUp({ configure, start, up, log, host = '127.0.0.1', tries = 5, ms = 15000 }) {
  let said = '';
  for (let i = 0; i < tries; i++) {
    const port = await freePort(host);
    configure(port);
    const from = sizeOf(log);
    const out = fs.openSync(log, 'a');
    let child;
    try { child = start(port, out); } finally { fs.closeSync(out); }
    const exited = new Promise((r) => {
      if (child.exitCode !== null || child.signalCode !== null) r(true);
      else child.once('exit', () => r(true));
    });
    let gone = false;
    exited.then(() => { gone = true; });
    const until = Date.now() + ms;
    let ok = false;
    while (!ok && !gone && Date.now() < until) {
      const left = until - Date.now();
      ok = await Promise.race([
        Promise.resolve().then(() => up(port)).catch(() => false),
        exited.then(() => false),
        new Promise((r) => setTimeout(() => r(false), left).unref()),
      ]);
      if (!ok && !gone) await Promise.race([exited, new Promise((r) => setTimeout(r, 100).unref())]);
    }
    if (ok) return { port, child };
    said = readFrom(log, from);
    if (gone && /already in use/.test(said)) continue;
    if (!gone) { try { child.kill('SIGKILL'); } catch {} }
    throw new Error(`the throwaway fleet-serve never answered (${gone ? `it exited ${child.exitCode ?? child.signalCode}` : `nothing in ${ms / 1000}s`}): ${tail(said)}`);
  }
  throw new Error(`the throwaway fleet-serve found its port in use ${tries} times running: ${tail(said)}`);
}
