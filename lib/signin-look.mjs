// lib/signin-look.mjs — which Claude sessions wait for a sign-in, or stand on the other-organization
// dialog (lib/org-dialog.mjs), for fleet-serve: its push watch, its clients, and a paired machine that
// asks every three seconds, all day.
//
// It was one tmux process for each fleet and one for each live session, on every ask, and synchronous:
// with 40 sessions 1020 processes a minute, and a server that answered nobody for 0.3 to 0.5 s of every 3.
//
// A PANE THAT PRINTED NOTHING IS THE SAME PANE. One list-sessions gives each session's front pane, that
// pane's process and the second its window last printed, so a pane is read again only when one of the
// three is another, or when it printed in the second it was last read in: the time has no finer grain, and
// what came after the reading would not show. tmux moves that time for output, not for a capture.
//
// WHEN A FLEET IS LOOKED AT. Every nine seconds, which keeps an account that ran out inside 15 s of being
// told. One with a session that waits, or that had one in the last half minute, is looked at on every ask of a
// push watch: only that tells an account that recovered and ran out again from one that never did. A write to a fleet makes it due, and so
// does somebody opening a screen.
//
// NOBODY WAITS LONG, AND NOT READ IS NOT NOTHING. A tmux server that does not answer costs an ask 1.5 s until
// its first five are over, and nothing after that. What was known of its sessions stands, and their profile is `unread`
// (fleet-serve orgEventsFrom). One that is gone has answered: its sessions are gone with it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { accountLoginNotice, accountLoginSettled, accountPanePrivate } from './account-logins.mjs';
import { claudeSigninReason, accountLoginURL, RAN_OUT } from './account-login-shape.mjs';
import { orgAsk } from './org-dialog.mjs';
import { captureJoined } from './pane-capture.mjs';

const FIELDS = ['session_name', 'pane_id', 'pane_pid', 'window_activity'].map(f => `#{${f}}`).join('\t');
const LATELY = 30000;                      // how long a fleet where nobody waits any more is still watched as closely
const OPENED = 15000;                      // no screen asked for this long: the next one has just been opened

// `most` at a time, whoever asks and however many fleets there are.
function turns(most) {
  let busy = 0;
  const line = [];
  const next = () => { if (busy < most && line.length) { busy++; line.shift()(); } };
  return (job) => new Promise((resolve, reject) => {
    line.push(() => job().then(resolve, reject).finally(() => { busy--; next(); }));
    next();
  });
}
const run = (sock, args) => new Promise((resolve) => {
  execFile('tmux', ['-u', '-L', sock, ...args], { encoding: 'utf8', timeout: 5000, maxBuffer: 64 << 20 },
    (err, out) => resolve({ err, out: String(out || '') }));
});

export function createLook({ every = 8500, waiting = 2500, patience = 1500, most = 4, now = () => performance.now(), clock = Date.now, tmux = run } = {}) {
  const turn = turns(most);
  const fleets = new Map();                // sock -> { at, due, silent, waited, panes: Map(session -> pane), run }
  let screenAt = -Infinity;
  const fleet = (sock) => { if (!fleets.has(sock)) fleets.set(sock, { at: -Infinity, due: false, silent: false, waited: -Infinity, panes: new Map(), run: null }); return fleets.get(sock); };
  const asks = (p) => !!(p.org || p.signin);

  // What a pane says, and nothing of its text: a sign-in's link has a state in it.
  function said(text) {
    const org = orgAsk(text), why = org ? null : claudeSigninReason(text), signin = !!why, url = signin ? accountLoginURL(text) : null;
    return { org, signin, ran: why === RAN_OUT, attempt: url ? crypto.createHash('sha256').update(url).digest('hex') : '' };
  }

  async function look(t, f) {
    f.at = now(); f.due = false;
    const dir = path.join(t.cfg, 'fleet'), { err, out } = await turn(() => tmux(t.sock, ['list-sessions', '-F', FIELDS]));
    // An exit code is tmux's own answer: no server. Anything else is no answer.
    f.silent = !!err && typeof err.code !== 'number';
    if (f.silent) return;
    const was = f.panes, read = new Map();
    f.panes = new Map();
    for (const line of err ? [] : out.split('\n')) {
      const [session, pane, pid, printed] = line.split('\t');
      if (!printed || !/^[A-Za-z0-9_-]+$/.test(session)) continue;
      let agent = 'claude';
      try { agent = fs.readFileSync(path.join(dir, `${t.sock}.${session}.agent`), 'utf8').trim(); } catch {}
      if (agent !== 'claude') continue;
      const p = was.get(session) || { readAt: -1 };
      f.panes.set(session, p);
      if (accountPanePrivate(dir, t.sock, session)) p.unread = true;
      if (p.pane !== pane || p.pid !== pid || p.printed !== printed || Number(printed) >= p.readAt || p.unread) read.set(session, { pane, pid, printed });
    }
    if (!read.size) return;
    // READ ONLY ONCE IT HAS BEEN: what a pane was read at is written with what it said. One that went away,
    // one whose sign-in is being submitted (accountPaneLease) and a call that failed are read next time.
    for (const session of read.keys()) f.panes.get(session).unread = true;
    // One turn for all of it, so the leases are taken when it comes: taken in line behind servers that hang,
    // they would keep a sign-in on a healthy pane from being submitted (waitForAccountReaders).
    let readAt = 0;
    const shots = await turn(() => { readAt = Math.floor(clock() / 1000); return captureJoined(t.sock, [...read.keys()], dir, tmux); });
    for (const [session, text] of shots) {
      const p = Object.assign(f.panes.get(session), read.get(session), said(text), { readAt, unread: false });
      if (!p.signin) accountLoginSettled(t.sock, session);
    }
  }

  // One look at a fleet at a time, shared by whoever asks meanwhile. One that was out already when a write
  // came may have read the fleet before it, and `due` makes the next.
  async function visit(t, { fresh, opened }) {
    const f = fleet(t.sock), slow = f.silent;
    if (f.run && !slow) { await f.run; if (!f.due) return; }
    const age = now() - f.at;
    if ([...f.panes.values()].some(asks)) f.waited = now();
    if (!f.run && (f.due || opened || age >= every || (now() - f.waited < LATELY && (fresh || age >= waiting))))
      f.run = look(t, f).catch(() => { f.silent = true; }).finally(() => { f.run = null; });
    if (!slow) await f.run;
  }

  // { needs, stopped } for these projects and no other: the rows are made from what is known of each fleet
  // for the reader that asks, so one shown fewer projects is never handed another's.
  function rows(projects) {
    const needs = [], profiles = new Map();
    for (const t of projects) {
      const f = fleet(t.sock), profile = t.profile || path.basename(t.cfg);
      const org = () => { if (!profiles.has(profile)) profiles.set(profile, { id: `org-${profile}`, profile, sessions: [], unread: false }); return profiles.get(profile); };
      if (f.silent || f.run) org().unread = true;
      for (const [session, p] of f.panes) {
        if (p.unread) org().unread = true;
        if (p.org) org().sessions.push({ project: t.name, session, sock: t.sock, ...p.org });
        if (!p.signin) continue;
        const row = { id: `account-${t.sock}-${session}`, kind: 'account', status: 'needs-login',
          provider: 'Claude account sign-in', server: 'Claude account', profile, project: t.name, sock: t.sock, session,
          expires: 0, first_site: false, ...(p.attempt ? { attempt: p.attempt } : {}), ...(p.ran ? { ran: true } : {}) };
        needs.push(row); accountLoginNotice(row);
      }
    }
    return { needs, stopped: [...profiles.values()] };
  }

  return {
    // `fresh` is a push watch, this machine's or a paired one's. Anybody else is a screen.
    async ask(projects, { fresh = false } = {}) {
      const opened = !fresh && now() - screenAt >= OPENED;
      if (!fresh) screenAt = now();
      let timer;
      await Promise.race([Promise.all(projects.map(t => visit(t, { fresh, opened }))), new Promise(r => { timer = setTimeout(r, patience); })]);
      clearTimeout(timer);
      return rows(projects);
    },
    // A write changed something: in this fleet, or in one that cannot be told ('').
    due(sock = '') { for (const [k, f] of fleets) if (!sock || k === sock) f.due = true; },
  };
}
