import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { orgAsk } from './org-dialog.mjs';
import { claudeSigninReason, FIRST_RUN, accountLoginPrompt, accountLoginURL, screenSaid } from './account-login-shape.mjs';

const tmux = (sock, ...args) => execFileSync('tmux', ['-u', '-L', sock, ...args],
  { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
export const accountPrivacyFile = (dir, sock, session) => path.join(dir, `${sock}.${session}.account-private`);
export const accountPanePrivate = (dir, sock, session) => fs.existsSync(accountPrivacyFile(dir, sock, session));
const readerDir = (dir, sock, session) => `${accountPrivacyFile(dir, sock, session)}.readers`;
export function accountPaneLease(dir, sock, session) {
  if (accountPanePrivate(dir, sock, session)) throw new Error('sign-in is being submitted');
  const readers = readerDir(dir, sock, session);
  fs.mkdirSync(readers, { recursive: true, mode: 0o700 });
  const file = path.join(readers, `${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  // A Finish racing this registration either sees the lease and waits, or has
  // already closed the gate. No reader may start capture after that second case.
  if (accountPanePrivate(dir, sock, session)) { fs.unlinkSync(file); throw new Error('sign-in is being submitted'); }
  return () => fs.unlinkSync(file);
}
export function accountPane(sock, session, dir, join = true) {
  const release = accountPaneLease(dir, sock, session);
  try { return tmux(sock, 'capture-pane', '-p', ...(join ? ['-J'] : []), '-t', `=${session}:`); }
  finally { release(); }
}
const noticed = new Set();
export function accountLoginNotice(row, env = process.env) {
  const key = `${row.sock}/${row.session}`;
  if (noticed.has(key)) return;
  const dir = env.GHOSTFLEET_TELEGRAM_DIR || path.join(env.HOME || os.homedir(), '.config/ghostfleet/telegram');
  try {
    if (!JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).link) return;
    fs.mkdirSync(path.join(dir, 'outbox'), { recursive: true, mode: 0o700 });
    // No pane, URL, config path, or caller-supplied string becomes notice text.
    fs.writeFileSync(path.join(dir, 'outbox', `account-${row.sock}-${row.session}.json`), JSON.stringify({
      event: 'asks', sock: row.sock, session: row.session, at: Math.floor(Date.now() / 1000),
      text: `${row.session} · ${row.profile}: Claude account sign-in needs you. Open the fleet app.`,
    }), { mode: 0o600 });
    noticed.add(key);
  } catch {}
}

// EVERY SCREEN OF A CLAUDE WITH NO ACCOUNT is a sign-in to offer (claudeSigninReason): the sign-in
// screens, the signed-out footer under a ready prompt, and the first run's theme picker. Offered
// only on the first of these, a Claude that had never run, or one that came up signed out at its
// prompt, was a dead end nobody could sign in from without a terminal.
//
// AND EVERY SESSION STOPPED ON THE OTHER-ORGANIZATION DIALOG (lib/org-dialog.mjs), off the same
// capture, as one row per PROFILE: the login belongs to the profile, so a change of organization
// stops all its sessions for one reason, and one row listing them is what the owner acts on.
// `unread` marks a profile with a session that could not be read just now: its row may be short,
// and its being empty is not news (fleet-serve orgEventsFrom). Each session carries the row to pick
// and the two accounts its own dialog names, which need not be the login the profile is on now.
export const accountLoginNeeds = (projects) => accountScan(projects).needs;
export function accountScan(projects) {
  const out = [], byProfile = new Map();
  const org = (t) => {
    const profile = t.profile || path.basename(t.cfg);
    if (!byProfile.has(profile)) byProfile.set(profile, { id: `org-${profile}`, profile, sessions: [], unread: false });
    return byProfile.get(profile);
  };
  for (const t of projects) {
    const dir = path.join(t.cfg, 'fleet');
    let sessions;
    try { sessions = tmux(t.sock, 'list-sessions', '-F', '#{session_name}').trim().split('\n'); } catch { continue; }
    for (const session of sessions) {
      if (!/^[A-Za-z0-9_-]+$/.test(session)) continue;
      try {
        let agent = 'claude';
        try { agent = fs.readFileSync(path.join(dir, `${t.sock}.${session}.agent`), 'utf8').trim(); } catch {}
        if (agent !== 'claude') continue;
        let pane;
        try { pane = accountPane(t.sock, session, dir); } catch { org(t).unread = true; continue; }
        const ask = orgAsk(pane);
        if (ask) { noticed.delete(`${t.sock}/${session}`); org(t).sessions.push({ project: t.name, session, sock: t.sock, ...ask }); continue; }
        if (!claudeSigninReason(pane)) { noticed.delete(`${t.sock}/${session}`); continue; }
        const authorize = accountLoginURL(pane);
        const row = { id: `account-${t.sock}-${session}`, kind: 'account', status: 'needs-login',
          provider: 'Claude account sign-in', server: 'Claude account', profile: t.profile || path.basename(t.cfg),
          project: t.name, sock: t.sock, session, expires: 0, first_site: false,
          ...(authorize ? { attempt: crypto.createHash('sha256').update(authorize).digest('hex') } : {}) };
        out.push(row); accountLoginNotice(row);
      } catch {}
    }
  }
  return { needs: out, stopped: [...byProfile.values()] };
}

const reply = (text, status = 400, more = {}) => ({ status, json: { ok: status === 200, text, ...more } });
// HOW LONG /login MAY TAKE TO DRAW ITS LINK. It was 6 s, and Claude alone spends most of that on a
// machine with nothing else to do: measured on 2.1.332 and 2.1.352, the chooser 1.1-1.4 s after
// /login and the link 4.2 s after Enter on it, every width, since Claude waits for the browser it
// opened before it prints "Browser didn't open?" and the link. 5.3-5.6 s of 6, with a machine's
// first Claude, a cold disk, or a slow network still to come. So it is a deadline, polled.
export const LOGIN_URL_WAIT = 45000;
// A screen that has not changed for this long is where Claude stopped, not a frame on its way.
export const SCREEN_SETTLED = 5000;
export function accountBusy(pane) {
  const source = execFileSync(fileURLToPath(new URL('../bin/fleet-agent', import.meta.url)), ['field', 'claude', 'busy_re_js'],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (!source.trim()) throw new Error('busy detector unavailable');
  const re = new RegExp(source, 'i');
  return pane.split('\n').some(line => re.test(line));
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForAccountReaders(dir, sock, session) {
  for (let i = 0; i < 100; i++) {
    let readers = [];
    try { readers = fs.readdirSync(readerDir(dir, sock, session)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!readers.length) return true;
    await pause(25);
  }
  return false;
}

export async function startAccountLogin(projects, args, { wait = LOGIN_URL_WAIT } = {}) {
  const matches = projects.filter(t => t.name === args.project && (!args.sock || t.sock === args.sock));
  if (matches.length > 1) return reply('choose the session\'s fleet before signing in');
  const t = matches[0];
  if (!t || !/^[A-Za-z0-9_-]+$/.test(args.session || '')) return reply('session not found in shared project');
  const dir = path.join(t.cfg, 'fleet');
  try {
    let agent = 'claude';
    try { agent = fs.readFileSync(path.join(dir, `${t.sock}.${args.session}.agent`), 'utf8').trim(); } catch {}
    if (agent !== 'claude') return reply('this session is not Claude Code');
    let pane = accountPane(t.sock, args.session, dir);
    if (accountBusy(pane)) return reply('session is busy; wait for its turn to end, then Sign in again', 400, { reason: 'busy' });
    const why = claudeSigninReason(pane);
    if (!why) return reply('session is not asking for an account sign-in', 400, { reason: 'not-asking', screen: screenSaid(pane) });
    const target = tmux(t.sock, 'display-message', '-p', '-t', `=${args.session}:`, '#{pane_id}').trim();
    // NEVER SET UP: the theme picker, answered with its default. Enter takes the choice it opens
    // on, and (measured, 2.1.336) Claude goes straight on to its login method, read below. /login
    // typed there would be typed into a list.
    if (why === FIRST_RUN) tmux(t.sock, 'send-keys', '-t', target, 'Enter');
    // A session already showing the paste prompt must keep its existing PKCE attempt.
    else if (!accountLoginPrompt(pane) && !/^\s*Select login method:\s*$/m.test(pane)) {
      tmux(t.sock, 'send-keys', '-t', target, '-l', '/login');
      tmux(t.sock, 'send-keys', '-t', target, 'Enter');
    }
    let selected = false, seen = null, since = Date.now();
    const until = Date.now() + wait;
    for (;;) {
      pane = accountPane(t.sock, args.session, dir);
      if (pane !== seen) { seen = pane; since = Date.now(); }
      const authorize = accountLoginURL(pane);
      if (authorize) {
        const created = Date.now(), id = crypto.randomBytes(16).toString('hex');
        const row = { id, kind: 'account', session: args.session, sock: t.sock, pane: target,
          server_pid: tmux(t.sock, 'display-message', '-p', '#{pid}').trim(),
          profile: t.profile || path.basename(t.cfg), provider: 'Claude account sign-in', server: 'Claude account',
          project: t.name, authorize, attempt: crypto.createHash('sha256').update(authorize).digest('hex'), created, expires: created + 600000, used: false };
        fs.mkdirSync(path.join(dir, 'logins'), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dir, 'logins', `${id}.json`), JSON.stringify(row), { mode: 0o600, flag: 'wx' });
        return { status: 200, json: { ok: true, text: 'sign-in ready', id } };
      }
      // Measured /login opens the account-method chooser before it issues its URL.
      if (!selected && /Select login method:/.test(pane) && /Claude account with subscription/.test(pane)) {
        tmux(t.sock, 'send-keys', '-t', target, 'Enter'); selected = true;
      }
      if (Date.now() >= until) break;
      await pause(250);
    }
    // WHAT IT STOPPED ON, said: the refusal and its audit row are what a report from a machine nobody
    // here can see comes back with, and "check the session" named nothing to check.
    const screen = screenSaid(pane);
    return reply(`no account sign-in URL appeared in ${Math.round(wait / 1000)} s${screen ? `; Claude is showing: ${screen}` : ''}`, 400,
      { reason: 'no-link', screen, settled: Date.now() - since });
  } catch (e) {
    if (/being submitted/.test(e?.message || '')) return reply('a code is being sent to this session\'s sign-in already', 409, { reason: 'elsewhere' });
    return reply('could not start account sign-in; check the session');
  }
}

export async function finishAccountLogin(projects, args, records) {
  const r = records.find(r => r.id === args.id && r.project === args.project && r.kind === 'account');
  if (!r) return reply('login not found');
  if (r.used) return reply('login already used');
  if (r.expires <= Date.now()) return reply('login expired');
  let code = args.code;
  // Validate without quoting any of the paste in a refusal or an exception.
  //   A link that carries its state is checked against the code here: the code is "code#state", and
  // a state that is not this link's belongs to another attempt. The short link (accountLoginURL)
  // carries none, so there is nothing here to check one against, and the code goes to the Claude
  // that drew the link, which holds the state and checks it. Asked for a state that the link never
  // had, every code for a short link was "from another sign-in attempt", the right one included.
  const state = new URL(r.authorize).searchParams.get('state');
  const shape = state ? /^[A-Za-z0-9_-]+#[A-Za-z0-9_-]+$/ : /^[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?$/;
  if (typeof code !== 'string' || code.length > 4096 || !shape.test(code)) return reply('paste the full code from the sign-in page');
  if (state && code.split('#')[1] !== state) return reply('code belongs to another sign-in attempt');
  const t = projects.find(t => t.name === r.project && t.sock === r.sock);
  if (!t) return reply('session not found in shared project');
  const dir = path.join(t.cfg, 'fleet'), privacy = accountPrivacyFile(dir, r.sock, r.session);
  let locked = false, typed = false;
  try {
    const pane = accountPane(r.sock, r.session, dir);
    if (accountBusy(pane)) return reply('session is busy; restart sign-in when its turn ends');
    if (!accountLoginPrompt(pane) || accountLoginURL(pane) !== r.authorize) return reply('session is no longer at this login prompt');
    const current = tmux(r.sock, 'display-message', '-p', '-t', `=${r.session}:`, '#{pane_id} #{pid} #{pane_pipe} #{pane_in_mode} #{pane_dead}').trim();
    if (current !== `${r.pane} ${r.server_pid} 0 0 0`) return reply('login pane changed or is being recorded; restart sign-in');
    const fd = fs.openSync(privacy, 'wx', 0o600); fs.closeSync(fd); locked = true;
    if (!await waitForAccountReaders(dir, r.sock, r.session)) return reply('pane reader still active; retry sign-in');
    if (r.expires <= Date.now()) return reply('login expired');
    try { const fd = fs.openSync(`${r.file}.used`, 'wx', 0o600); fs.closeSync(fd); }
    catch { return reply('login already used'); }
    const { authorize, state, file, ...clean } = r;
    const save = result => fs.writeFileSync(file, JSON.stringify({ ...clean, used: true, result }), { mode: 0o600 });
    save('used');
    // No fleet-answer, shell interpolation, transcript, buffer file, or post-send
    // capture. tmux receives literal characters followed by one Enter.
    typed = true;
    tmux(r.sock, 'send-keys', '-t', r.pane, '-l', '--', code);
    tmux(r.sock, 'send-keys', '-t', r.pane, 'Enter');
    // The widget retains its masked input while exchanging the code. Clear that
    // value as well: a later terminal resize must not repaint the revealed suffix.
    tmux(r.sock, 'send-keys', '-t', r.pane, 'C-u');
    code = ''; args.code = '';
    await pause(1000);
    // Ctrl-U clears the measured widget's visible suffix. Free history while
    // preserving the accepted prompt: a terminal reset would leave the phone blind.
    tmux(r.sock, 'clear-history', '-t', r.pane);
    save('done');
    fs.unlinkSync(privacy); locked = false;
    return reply('code sent to Claude; sign-in may still need a policy or organization choice', 200);
  } catch { return reply('could not submit sign-in; restart sign-in in the session'); }
  finally {
    code = ''; args.code = '';
    // On uncertain delivery keep the pane private. An operator can restart sign-in
    // at the desk; a daemon restart must never uncover a possibly retained code.
    if (locked && !typed) { try { fs.unlinkSync(privacy); } catch {} }
  }
}
