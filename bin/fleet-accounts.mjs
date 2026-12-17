#!/usr/bin/env node
// fleet-accounts — several Claude logins for one profile, spending what expires first.
//
//   fleet-accounts [list] [<profile>]       accounts, which is active, 5h/7d, how old each figure is,
//                                           and the organization each saved login answers as
//   fleet-accounts add <profile> <name>     save the login the profile's config dir holds NOW
//   fleet-accounts login <profile> <name>   log another account in, in the browser, WITHOUT
//                                           touching the login the profile's sessions run on
//   fleet-accounts remove <profile> <name>  forget a saved login
//   fleet-accounts use <profile> <name>     switch the profile to it now, and hold it there
//   fleet-accounts auto <profile>           end a choice by hand: the planner picks again
//   fleet-accounts exclude <profile> <name> keep it out of rotation (its login stays saved)
//   fleet-accounts include <profile> <name> put it back
//   fleet-accounts reset <profile> <name>   forget its figures: after a usage reset nobody saw
//   fleet-accounts models <profile> <name> [--without <model>]… [--with <model>]…
//                                           the models it lacks (fable, opus, sonnet, haiku)
//   fleet-accounts threshold [<pct>]        show or set the switch point (default 97)
//
// Of the accounts under the threshold on BOTH the 5h and 7d windows, the profile runs on the
// one whose 7d window resets soonest (its unspent allowance is the next to be lost); weeks
// ending within 5h of each other are a tie, won by more 7d room. It leaves an account at the
// threshold, and comes back once that account's 5h window resets. A planned switch waits 15
// minutes after the last one, needs a week ending more than 5h sooner, stays inside the
// organization in use, and is never made onto an account last read over 6h ago (`stale` in
// the list) — that one is only a failover. A failover tries the same organization first (a
// session moved to another loses its earlier thinking), and an account lacking a model a
// running session uses last of all. A choice by hand — `use`, or a /login — is a PIN: the
// profile leaves it only while it is spent (at the threshold, or out), says so in the inbox,
// and goes back to it once it has room; it ends with `use` of another, `exclude`, or `auto`.
// The threshold is the one line for "spent" everywhere, the governor's own ceiling included,
// and a window that crossed it counts as spent until it is 5 points under it or resets.
// Who a login is comes from its token (the provider's own profile request), never from
// .claude.json: a /login is filed under the account it answers as, or saved as a new slot.
// Figures come only from real turns on the login in use, so an inactive account's are as old
// as `list` says. A turn refused with Claude's "You've hit your … limit · resets …" marks
// that account OUT until the reset it names; it is left at once and never chosen before then.
// A turn refused for a model the account lacks teaches it that (see `models`).
// An account its organization has disabled for Claude Code is BLOCKED and skipped: a /login
// cannot fix that, only an admin of that organization can.
// With every account spent, the profile's workers are parked until the earliest reset —
// except in a project whose budget limit is `ignored` (the grid's settings, <sock>.governor-off):
// its workers keep running until Claude itself refuses, and are never parked for this.
// One project can run on an account of its own, beside the profile's, with
// `fleet-project set <project> account <name|default>`. That account leaves the rotation
// while the project holds it (docs/OPERATIONS.md, "A project on its own account").
//
// [experimental] off on a new install — enable with: fleet-experimental enable accounts
//
// HOW AN ACCOUNT GETS IN. ghostfleet never sees a password. Either way the login is Claude
// Code's own, in the browser:
//   - `login` runs it into a side store, so the profile's own login, and every session running
//     on it, is never touched, not even for a moment. The account is saved, not switched to:
//         fleet-accounts login work backup
//   - or /login in a session of that profile, then `add` copies the login the config dir now
//     holds into the OS secret store. That replaces the profile's login for every session on
//     it, which is what makes it the way to change the account the profile itself is on:
//         /login as A   ->  fleet-accounts add work main
// The order they are added in only breaks ties.
// A PROJECT ON ITS OWN ACCOUNT: `fleet-project set acme-web account backup` runs that project's
// sessions (master, workers and all) on `backup` while the profile's other projects stay on
// the profile's login; settings, history and the fleet stay the profile's. The account leaves
// the profile's rotation while a project runs on it (`list` says which). The governor of each of the profile's fleets
// then reads the 5h and 7d figures and swaps in the login the rule above picks — what a
// /login by hand does, and like one it restarts no session: each running Claude moves onto
// it by itself within half a minute (lib/accounts.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from '../lib/accounts.mjs';
import * as X from '../lib/experimental.mjs';
import { cfgFor } from '../lib/projects.mjs';

const die = (msg, code = 1) => { process.stderr.write(`fleet-accounts: ${msg}\n`); process.exit(code); };
const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'fleet-event.sh');
const PROFILE_RE = /^[A-Za-z0-9_-]+$/;
const prof = (p) => { if (!p || !PROFILE_RE.test(p)) die(`'${p || ''}' is not a profile name`, 2); return p === 'default' ? 'work' : p; };

// The figure, when its window resets, and how long ago it was read: an inactive account's
// figures are only as fresh as its last turn, and nothing here asks for newer ones. The words
// are A.describe()'s, which is also what the phone is shown (/api/usage); this is only columns.
function fmtWin(w, label) {
  if (!w) return `${label} —`.padEnd(44);
  return `${label} ${String(w.pct).padStart(3)}% (resets ${w.resets_at}, read ${w.read})`.padEnd(44);
}
// `ran opus, sonnet · refused fable · untried haiku`: what a turn on it has shown, never a guess.
function modelsLine(m) {
  if (!m) return 'models unknown';
  const parts = [m.ran.length ? `ran ${m.ran.join(', ')}` : 'ran nothing yet',
                 m.lacks.length ? `REFUSED ${m.lacks.join(', ')}` : '',
                 m.untried.length ? `untried ${m.untried.join(', ')}` : ''].filter(Boolean);
  return `models: ${parts.join(' · ')}`;
}
async function list(only) {
  const thr = A.threshold();
  const profs = only ? [prof(only)] : A.profiles();
  if (X.enabled('accounts')) for (const p of profs) { try { await A.checkSlots(p); } catch {} }
  console.log(`accounts${X.enabled('accounts') ? '' : ' — DISABLED: ' + X.howToEnable('accounts')}; switch at ${thr}% of the 5h or 7d limit, spending the week that ends first`);
  if (!profs.length) { console.log('  no profile has an account yet — fleet-accounts add <profile> <name>'); return; }
  for (const p of profs) {
    const d = A.describe(p, thr, A.nowS(), { detail: true });
    console.log(`\n${p}  (${cfgFor(p).replace(process.env.HOME || '\0', '~')})${d.unsaved ? '  — ON A LOGIN IT CANNOT IDENTIFY, failover paused until it can' : d.exhausted ? `  — ALL EXHAUSTED${d.exhausted.until_at ? ' until ' + d.exhausted.until_at : ''}, ${A.WORKERS[d.exhausted.workers] || A.WORKERS.paused}` : ''}`);
    if (!d.accounts.length) { console.log('  (no accounts)'); continue; }
    if (d.accounts.length < 2) console.log('  one account: nothing to fail over to yet — add another');
    if (d.pin && d.pin.away) console.log(`  pinned to '${d.pin.account}' by hand, which is spent — on '${d.active}' until it has room, then back (fleet-accounts auto ${p} ends the pin)`);
    else if (d.pin) console.log(`  on '${d.pin.account}' by hand — held there: left only while it is spent, and gone back to once it has room (fleet-accounts auto ${p} hands it back to the planner)`);
    const w = Math.max(...d.accounts.map(a => a.name.length));
    for (const a of d.accounts) {
      console.log(`  ${a.active ? '*' : ' '} ${a.name.padEnd(w)}  ${fmtWin(a.five_hour, '5h')} ${fmtWin(a.seven_day, '7d')} ${a.state}${a.active && a.state !== 'active' ? ' (active)' : ''}`);
      if (a.fix) console.log(`    ${a.fix}`);
      const more = [a.org ? `org ${a.org}` : 'org unknown', a.answers,
                    a.auto ? 'saved from a /login (fleet-accounts add names it)' : '',
                    a.projects && a.projects.length ? `used by project ${a.projects.join(', ')} (fleet-project set <p> account default gives it back)` : ''].filter(Boolean);
      console.log(`      ${more.join(' · ')}`);
      // Which account is which: what it has run and been refused, and how old its last word is.
      console.log(`      ${modelsLine(a.models)} · last reading ${a.last_read}`);
    }
  }
}

async function main() {
  const [cmd = 'list', a1, a2] = process.argv.slice(2);
  if (['-h', '--help', 'help'].includes(cmd)) {
    const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
    return console.log(src.slice(1, src.findIndex(l => l.startsWith('// [experimental]')) + 1).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
  if (cmd === 'list') return await list(a1);
  if (!X.enabled('accounts')) die(X.disabledWhy('accounts', 'fleet-accounts'));
  switch (cmd) {
    case 'add': {
      const p = prof(a1); if (!a2) die('add needs <profile> <name>', 2);
      let r; try { r = await A.add(p, a2); } catch (e) { die(e.message); }
      if (!r) die('another fleet-accounts is holding the profile — try again in a moment');
      const wired = A.wireStopFailure(cfgFor(p), HOOK);
      console.log(`${p}/${a2}: ${r.renamed ? `the login saved as '${r.renamed}' is now '${a2}'` : r.readded ? 'login saved again (any NEEDS-LOGIN mark is cleared)' : 'login saved'}${r.org ? `, in ${r.org}` : ''} — ${r.st.order.length} account${r.st.order.length === 1 ? '' : 's'}: ${r.st.order.join(' → ')}`);
      console.log(`  ${p} is now running on '${a2}' (it is the login the config dir holds).`);
      if (wired) console.log(`  wired the StopFailure hook into ${cfgFor(p)}/settings.json, so a login refused mid-turn is seen`);
      if (r.st.order[0] !== a2 && r.st.order.length > 1) console.log(`  to go back to '${r.st.order[0]}' now: fleet-accounts use ${p} ${r.st.order[0]}`);
      console.log(`  next account, without logging ${p} out: ${A.sideLoginCmd(p, '<name>')}`);
      return;
    }
    case 'login': {
      const p = prof(a1); if (!a2) die('login needs <profile> <name>', 2);
      console.log(`${p}/${a2}: logging in with Claude Code's own browser login; ${p}'s own login and its running sessions are left alone`);
      let r; try { r = await A.login(p, a2); } catch (e) { die(e.message); }
      const wired = A.wireStopFailure(cfgFor(p), HOOK);
      const projs = (r.st.own[a2] || { projects: [] }).projects;
      const where = r.own ? (projs.length ? `project ${projs.join(', ')} takes it on each session's next start` : 'its project store holds it')
                          : `${p} stays on '${r.st.active || '?'}'`;
      console.log(`${p}/${a2}: ${r.readded ? 'logged in again (any NEEDS-LOGIN mark is cleared)' : 'login saved'}${r.org ? `, in ${r.org}` : ''}; ${where}`);
      if (wired) console.log(`  wired the StopFailure hook into ${cfgFor(p)}/settings.json, so a login refused mid-turn is seen`);
      if (!r.own) console.log(`  to run a project on it: fleet-project set <project> account ${a2}  ·  to put ${p} itself on it: fleet-accounts use ${p} ${a2}`);
      return;
    }
    case 'remove': {
      const p = prof(a1); if (!a2) die('remove needs <profile> <name>', 2);
      let st; try { st = A.remove(p, a2); } catch (e) { die(e.message); }
      return console.log(`${p}/${a2}: removed — ${st.order.length ? st.order.join(' → ') : 'no accounts left'}`);
    }
    case 'use': {
      const p = prof(a1); if (!a2) die('use needs <profile> <name>', 2);
      let r; try { r = await A.use(p, a2); } catch (e) { die(e.message); }
      if (!r) die('another fleet-accounts is holding the profile — try again in a moment');
      const held = `held there: left only while it is spent, and gone back to once it has room (fleet-accounts auto ${p} hands it back to the planner)`;
      if (r.made) console.log(`${p}: the login the config dir held is no slot's — saved as '${r.made}' first, so it is not lost`);
      if (r.wasOut) console.log(`${p}/${a2} hit its ${r.wasOut.why} (Claude said until ${A.hhmm(r.wasOut.until)}) — using it anyway, by hand; a turn refused at the limit again marks it out and moves on`);
      if (r.same) return console.log(`${p} is already on '${a2}' — ${held}`);
      return console.log(`${p}: switched to '${a2}' — running sessions move onto it by themselves within half a minute, as after a /login; nothing is restarted. ${held[0].toUpperCase()}${held.slice(1)}`);
    }
    case 'auto': {
      const p = prof(a1);
      let was; try { was = A.auto(p); } catch (e) { die(e.message); }
      return console.log(was ? `${p}: no longer held on '${was}' — the planner picks from the next tick` : `${p}: nothing was held by hand — the planner already picks`);
    }
    case 'exclude': case 'include': {
      const p = prof(a1); if (!a2) die(`${cmd} needs <profile> <name>`, 2);
      try { A.setExcluded(p, a2, cmd === 'exclude'); } catch (e) { die(e.message); }
      return console.log(cmd === 'exclude'
        ? `${p}/${a2}: excluded — never chosen, and left at the next tick when another account can run; its login stays saved (fleet-accounts include ${p} ${a2})`
        : `${p}/${a2}: back in rotation`);
    }
    case 'reset': {
      const p = prof(a1); if (!a2) die('reset needs <profile> <name>', 2);
      try { A.resetUsage(p, a2); } catch (e) { die(e.message); }
      return console.log(`${p}/${a2}: figures cleared — nothing read before now is believed for it again; its next turn reads the real ones`);
    }
    case 'models': {
      const p = prof(a1); if (!a2) die('models needs <profile> <name> [--without <model>] [--with <model>]', 2);
      const rest = process.argv.slice(5), without = [], have = [];
      for (let i = 0; i < rest.length; i++) {
        const f = rest[i], v = rest[i + 1];
        if ((f === '--without' || f === '--with') && v && /^[A-Za-z0-9._\[\]-]{1,80}$/.test(v)) { (f === '--without' ? without : have).push(v); i++; }
        else die(`models: '${f}' is not --without <model> or --with <model>`, 2);
      }
      let lacks; try { lacks = A.setModels(p, a2, { without, with: have }); } catch (e) { die(e.message); }
      return console.log(lacks.length ? `${p}/${a2} lacks ${lacks.join(', ')} — the last resort while a session runs ${lacks.length === 1 ? 'it' : 'one of them'}` : `${p}/${a2}: lacks no model it knows of`);
    }
    case 'threshold': {
      if (a1 === undefined) return console.log(`${A.threshold()}`);
      const v = Number(a1);
      if (!Number.isInteger(v) || v < 1 || v > 100) die(`threshold is a whole percentage, 1-100 (got '${a1}')`, 2);
      A.setThreshold(v);
      return console.log(`accounts switch at ${v}% of the 5h or 7d limit`);
    }
    default: die(`unknown command '${cmd}' (fleet-accounts --help)`, 2);
  }
}
main().catch((e) => die(String((e && e.stack) || e)));
