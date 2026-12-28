// space/login.mjs — Connect Claude, inside a person's container (docs/ghosts-team.md §6): their
// own Claude subscription, signed in from the browser without a terminal.
//
//   start()      runs `claude auth login --claudeai` in a private tmux pane and waits for the
//                official sign-in address; the browser opens it, the person signs in there and
//                is shown a code
//   code(text)   types that code into the pane, and nothing else with it
//   status()     where it is: idle, starting, waiting-code, checking, connected or failed
//
// WHAT LEAVES: the state, the sign-in address (only an https address on an Anthropic host, at an
// authorize path; anything else is "failed: unexpected", because a pane that offered some other
// address is not one to send a person to), the account's email once connected, and an error in
// this file's own words. Never pane text.
//
// THE CODE is the one secret that passes through here. It is held in a local for as long as it
// takes to type it, and then dropped. It is never logged (nothing in this file logs), never in an
// error (a failed tmux call is reported by its exit status, never by the message node builds,
// which would quote the command line), never written to a file, never returned. After typing,
// Ctrl-U clears the prompt's own copy, the pane's history is cleared, and the pane is NEVER
// captured again: Claude's prompt echoes what was pasted, and a capture after the Enter would be
// the one read that sees it. The pane itself ends with the sign-in, and its tmux server with it:
// signed in, refused, timed out, closed, or left waiting for a code for codeWaitMs.
//
// WHETHER THE CODE WORKED is said by the sign-in itself, when it ends: 0 signed in, anything else not.
// It is NOT `claude auth status`: that says whether somebody is signed in, and an older sign-in still on
// disk is somebody. Asked that way, a wrong code read as "connected" within two seconds, and a right one
// was cut off, since the pane was ended while Claude was still exchanging it. Nor is it whether the
// credentials file changed: a ghost at work renews its token in the same file.
// Measured on 2.1.354: a refused code ends it with 1 in half a second, signed in before or not. An
// accepted one ends it with 0 right after the new sign-in is on disk, 6 s later when each of Anthropic's
// answers takes 3 (a stand-in for them; no account was used).
// A failure is therefore said for failedMs, also while an older sign-in still works, and with
// `signedIn: true` when one does; after that, status() says again what is on disk.
//
// MEASURED on Claude Code 2.1.336 (`claude auth login --claudeai`, 120 columns):
//   Opening browser to sign in…
//   If the browser didn't open, visit:
//   https://claude.ai/oauth/authorize?z-<43 base64url characters>
//   Paste code here if prompted >
// That compact address carries neither `state` nor `code_challenge`, unlike the long
// `https://claude.com/cai/oauth/authorize?…&code_challenge=…&state=…` the interactive /login
// printed on 2.1.321. Both are accepted; the long one also lets a pasted code be matched to its
// own sign-in (the part after `#` is the state).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const HOSTS = ['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com'];
export const PATHS = ['/oauth/authorize', '/cai/oauth/authorize'];
export const CODE_RE = /^[A-Za-z0-9_-]+#[A-Za-z0-9_-]+$/;
const PROMPT_RE = /^\s*Paste code here(?: if prompted)? >\s*$/m;
const COMPACT_RE = /^\?z-[A-Za-z0-9_-]{20,200}$/;
const EMAIL_RE = /^[^\s@]{1,100}@[^\s@]{1,100}$/;
const SESSION = '_login';

// The address the pane offers, if it is one a person may be sent to; null otherwise.
export function signInAddress(pane) {
  const text = String(pane || '');
  if (!PROMPT_RE.test(text)) return null;
  const raw = text.match(/^https:\/\/\S+/m)?.[0];
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.port) return null;
  if (!HOSTS.includes(u.hostname) || !PATHS.includes(u.pathname)) return null;
  const long = !!u.searchParams.get('state') && !!u.searchParams.get('code_challenge');
  if (!long && !COMPACT_RE.test(u.search)) return null;
  return { url: u.href, state: long ? u.searchParams.get('state') : null };
}

export function createLogin({ home, env = process.env, tmux = 'tmux', claude = 'claude', socket = 'ghost-login',
  pollMs = 250, startWaitMs = 8000, startTimeoutMs = 30000, checkTimeoutMs = 120000, codeWaitMs = 15 * 60000, clearAfterMs = 1000, failedMs = 2 * 60000, kill = (pid, sig) => process.kill(pid, sig) } = {}) {
  const runEnv = { ...env, HOME: home };
  const cfgDir = runEnv.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const accountFile = runEnv.CLAUDE_CONFIG_DIR ? path.join(cfgDir, '.claude.json') : path.join(home, '.claude.json');
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // Exit status and stdout only. err.message is never read: node puts the whole command line in
  // it, and one of these command lines carries the code.
  const run = (cmd, args) => new Promise((resolve) => {
    execFile(cmd, args, { env: runEnv, timeout: 15000, maxBuffer: 1 << 20, windowsHide: true },
      (err, stdout) => resolve({ ok: !err, out: String(stdout || '') }));
  });
  const tm = (...args) => run(tmux, ['-u', '-L', socket, '-f', '/dev/null', ...args]);
  const target = `=${SESSION}:`;

  let st = { state: 'idle' };
  let gen = 0;               // a newer start() retires an older attempt's loops
  let urlState = null;
  let closedGen = 0;         // the attempt number close() took, to tell it from a newer start()
  let abandon = null;        // ends a sign-in nobody ever brings a code to

  const view = () => ({ state: st.state, ...(st.state === 'waiting-code' && st.url ? { url: st.url } : {}),
    ...(st.state === 'connected' && st.account ? { account: st.account } : {}), ...(st.error ? { error: st.error } : {}),
    ...(st.state === 'failed' && st.signedIn ? { signedIn: true } : {}) });
  const fail = async (error) => { st = { state: 'failed', error, until: Date.now() + failedMs }; urlState = null; await tm('kill-server'); };

  function account() {
    try {
      const a = JSON.parse(fs.readFileSync(accountFile, 'utf8'))?.oauthAccount?.emailAddress;
      return typeof a === 'string' && EMAIL_RE.test(a) ? a : null;
    } catch { return null; }
  }
  async function loggedIn() {
    const r = await run(claude, ['auth', 'status', '--json']);
    try { const j = JSON.parse(r.out); return j && j.loggedIn === true ? { account: (typeof j.email === 'string' && EMAIL_RE.test(j.email) ? j.email : null) || account() } : null; }
    catch { return null; }
  }
  // How the program in the pane ended: null while it runs, its exit status, or -1 when there is none to
  // read (a signal, or no pane at all). The pane stays after its program for this (remain-on-exit), and
  // tmux can say "dead" a moment before it has the status, so that alone is looked at again.
  //   On a busy machine tmux can miss that its program ended: that stays a zombie under it, and the status
  // stays away for good (15 s and more; 6 of 36 sign-ins at once on tmux 3.4). The signal it missed, sent
  // once more, makes it look, and the next answer has the status. It goes to the server that answered,
  // which is this sign-in's own (-L): nobody else's tmux is on it.
  async function ended() {
    for (let i = 0; i < 10; i++) {
      const r = await tm('display-message', '-p', '-t', target, '#{pane_dead} #{pid} #{pane_dead_status}');
      if (!r.ok) return -1;
      const [dead, pid, status] = r.out.trim().split(' ');
      if (dead !== '1') return null;
      if (/^\d+$/.test(status || '')) return Number(status);
      if (i >= 2 && /^\d+$/.test(pid || '') && Number(pid) > 1) { try { kill(Number(pid), 'SIGCHLD'); } catch {} }
      await sleep(100);
    }
    return -1;
  }

  async function watchStart(my) {
    const until = Date.now() + startTimeoutMs;
    while (my === gen && st.state === 'starting') {
      const cap = await tm('capture-pane', '-p', '-J', '-t', target);
      if (my !== gen) return;
      if (!cap.ok || await ended() !== null) { if (my === gen) await fail('Claude stopped before it showed a sign-in address'); return; }
      if (PROMPT_RE.test(cap.out)) {
        const a = signInAddress(cap.out);
        if (!a) return fail('unexpected: Claude did not offer an Anthropic sign-in address');
        urlState = a.state;
        st = { state: 'waiting-code', url: a.url };
        // A sheet that is closed here tells nobody, and without a limit the pane, its `claude`
        // and its tmux server stayed for as long as the space ran.
        clearTimeout(abandon);
        abandon = setTimeout(() => {
          if (my === gen && st.state === 'waiting-code') void fail('No code arrived in time. Start again.');
        }, codeWaitMs);
        abandon.unref();
        return;
      }
      if (Date.now() > until) return fail('Claude did not show a sign-in address in time');
      await sleep(pollMs);
    }
  }
  async function watchCheck(my) {
    const until = Date.now() + checkTimeoutMs;
    while (my === gen && st.state === 'checking') {
      const end = await ended();
      const ok = end === 0 ? await loggedIn() : null;
      if (my !== gen) return;
      if (ok) { st = { state: 'connected', account: ok.account }; await tm('kill-server'); return; }
      // Only a status of Claude's own says that it refused the code. With none, the code may have been right.
      if (end > 0) return fail('Claude did not accept that code. Start again and paste the newest one.');
      if (end !== null) return fail('Claude did not finish signing in. Start again.');
      if (Date.now() > until) return fail('Claude did not finish signing in. Start again.');
      await sleep(pollMs);
    }
  }

  return {
    async start() {
      if (st.state === 'checking') return view();
      const my = ++gen;
      urlState = null;
      clearTimeout(abandon);
      await tm('kill-server');
      st = { state: 'starting' };
      const r = await tm('new-session', '-d', '-s', SESSION, '-x', '250', '-y', '50', '--', claude, 'auth', 'login', '--claudeai', ';', 'set-option', '-w', '-t', target, 'remain-on-exit', 'on');
      // close() while tmux was still starting ran its kill-server before there was a server.
      if (my !== gen) { if (gen === closedGen) await tm('kill-server'); return view(); }
      if (!r.ok) { await fail('could not start Claude in this space'); return view(); }
      const watching = watchStart(my);
      await Promise.race([watching, sleep(startWaitMs)]);
      return view();
    },
    async code(text) {
      if (st.state !== 'waiting-code') return { ...view(), error: 'not waiting for a code: start again' };
      let c = typeof text === 'string' ? text.trim() : '';
      text = '';
      if (!c || c.length > 4096 || !CODE_RE.test(c)) { c = ''; return { ...view(), error: 'that is not the code the sign-in page shows (it has a # in the middle)' }; }
      if (urlState && c.slice(c.indexOf('#') + 1) !== urlState) { c = ''; return { ...view(), error: 'that code belongs to another sign-in: paste the newest one' }; }
      const my = gen;
      // The last read of this pane: before the code is in it.
      const cap = await tm('capture-pane', '-p', '-J', '-t', target);
      if (my !== gen || !cap.ok || !PROMPT_RE.test(cap.out)) { c = ''; await fail('Claude is no longer waiting for the code. Start again.'); return view(); }
      st = { state: 'checking' };
      const typed = (await tm('send-keys', '-t', target, '-l', '--', c)).ok;
      c = '';
      await tm('send-keys', '-t', target, 'Enter');
      await tm('send-keys', '-t', target, 'C-u');
      await sleep(clearAfterMs);
      await tm('clear-history', '-t', target);
      if (!typed) { await fail('could not pass the code to Claude. Start again.'); return view(); }
      void watchCheck(my);
      return view();
    },
    async status() {
      if (st.state === 'idle' || st.state === 'failed' || st.state === 'connected') {
        const was = st, ok = await loggedIn();
        // A start() while Claude was being asked: the answer is about before it.
        if (st !== was) return view();
        if (st.state === 'failed') st.signedIn = !!ok;
        if (ok && st.state === 'failed' && Date.now() < st.until) return view();
        if (ok) st = { state: 'connected', account: ok.account };
        else if (st.state === 'connected') st = { state: 'idle' };
      }
      return view();
    },
    // For the gate's shutdown and for tests.
    async close() { closedGen = ++gen; clearTimeout(abandon); await tm('kill-server'); if (st.state !== 'connected') st = { state: 'idle' }; },
  };
}
