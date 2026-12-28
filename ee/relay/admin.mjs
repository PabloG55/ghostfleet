#!/usr/bin/env node
// ee/relay/admin.mjs — relay-admin: who may link to this relay (docs/relay.md §5.1, §13).
//
//   invite --label <name> [--ttl <hours>] [--url <relay URL>] [--client <origin>]
//                                           print a one-use invite for `fleet-serve relay join`,
//                                           and the join code that carries it (below)
//   list                                    the machines, and the invites not yet used
//   disable <machine> | enable <machine>    refuse a machine's link, or allow it again
//   remove <machine>                        forget a machine; it must be invited again
//   caps <machine> [--streams N] [--new-per-min N] [--rate-mbps N] [--burst-mb N]
//                  [--month-gb N] [--reset]  one machine's limits (no flag: print them)
//   signup [open | close | clear [--all]]   whether a computer may join with no invite, which none
//                                           may until this says so. close: no new ones, and those
//                                           that joined stay. clear: forget those no phone has
//                                           used, --all: every one that joined by itself
//
// The data directory is --data, else GFR_DATA, else the installed one. A machine is named by
// its id or by a label that only it has.
//
// THE JOIN CODE (lib/relay/join-code.mjs) is the invite with the relay's URL and the phone page's
// origin beside it, as one string a person pastes into Connect a phone on their machine. The URL
// is --url, else GFR_URL: the one the relay signs machines in at, so a code always names the relay
// that made its invite. The origin is --client, else GFR_CLIENT, else the published bootstrap.
// Without a URL there is no code, and the invite is printed as before.
//
// AN INVITE IS PRINTED ONCE AND STORED AS ITS HASH. Whoever holds the code can enrol one
// machine within 24 hours, and a copy of the relay's files cannot (§5.1). The running relay
// reads every change here within a second: a disabled or removed machine's live link is cut
// then, not at its next sign-in.
import { isMain } from '../../lib/is-main.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as S from './store.mjs';
import { LIMITS, CAPS, capsFor } from './server.mjs';
import { joinCode, DEFAULT_CLIENT_ORIGIN } from '../../lib/relay/join-code.mjs';

export const DEFAULT_DATA = '/var/lib/ghostfleet/relay';
const USAGE = `usage: relay-admin [--data <dir>] <command>
  invite --label <name> [--ttl <hours>] [--url <relay URL>] [--client <origin>]
  list
  disable <machine>
  enable <machine>
  remove <machine>
  caps <machine> [--streams N] [--new-per-min N] [--rate-mbps N] [--burst-mb N] [--month-gb N] [--reset]
  signup [open | close | clear [--all]]`;

// Flag -> [cap, multiplier]: the CLI speaks in the units a person thinks in.
const CAP_FLAGS = {
  '--streams': ['streams', 1], '--new-per-min': ['newPerMin', 1], '--rate-mbps': ['rate', 2 ** 20],
  '--burst-mb': ['burst', 2 ** 20], '--month-gb': ['month', 2 ** 30],
};
const fmtCaps = (c) => `streams ${c.streams} · new ${c.newPerMin}/min · rate ${(c.rate / 2 ** 20).toFixed(1)} MB/s · burst ${(c.burst / 2 ** 20).toFixed(0)} MB · month ${(c.month / 2 ** 30).toFixed(0)} GB`;

function findMachine(db, name) {
  if (db.machines[name]) return name;
  const hits = Object.entries(db.machines).filter(([, m]) => m.label === name).map(([id]) => id);
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `${hits.length} machines are labelled "${name}": name one by its id (relay-admin list)` : `no machine "${name}" (relay-admin list)`);
}

// One invite, stored as its hash: { code, join }, the only time either exists. `join` is '' without a
// URL. The relay's door makes them too (door.mjs), for spaces that join on their own.
export function makeInvite(dir, { label, url = '', client = DEFAULT_CLIENT_ORIGIN, ttl = S.INVITE_TTL, now = () => Date.now() }) {
  const code = S.newInviteCode();
  // Made before the invite is stored, so a URL or an origin that does not parse leaves no
  // invite behind that nobody was shown a way to use.
  const join = url ? joinCode({ url, invite: code, client }) : '';
  S.updateDb(dir, (db) => {
    // Used and expired invites are kept a day for `list`, then dropped.
    db.invites = db.invites.filter((i) => Date.parse(i.expires) + 24 * 3600 * 1000 > now());
    db.invites.push({ hash: S.inviteHash(code), label, created: new Date(now()).toISOString(), expires: new Date(now() + ttl).toISOString() });
  });
  return { code, join };
}

export function run(argv, { env = process.env, out = (s) => process.stdout.write(s + '\n'), now = () => Date.now() } = {}) {
  const args = [...argv];
  let dir = env.GFR_DATA || DEFAULT_DATA;
  const di = args.indexOf('--data');
  if (di >= 0) { dir = args[di + 1]; if (!dir) throw new Error('--data needs a directory'); args.splice(di, 2); }
  const [cmd, ...rest] = args;
  const log = () => new S.Log(dir, { days: LIMITS.logDays });
  const flag = (name) => { const i = rest.indexOf(name); if (i < 0) return undefined; const v = rest[i + 1]; if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`); rest.splice(i, 2); return v; };

  if (cmd === 'invite') {
    const label = flag('--label');
    const ttlH = flag('--ttl');
    const url = flag('--url') || env.GFR_URL || '';
    const client = flag('--client') || env.GFR_CLIENT || DEFAULT_CLIENT_ORIGIN;
    if (!label || !label.trim()) throw new Error('invite needs --label <name>: the name the machine is listed under');
    if (label.length > 64) throw new Error('a label is at most 64 characters');
    const ttl = ttlH === undefined ? S.INVITE_TTL : Number(ttlH) * 3600 * 1000;
    if (!(ttl > 0 && ttl <= S.INVITE_TTL)) throw new Error('--ttl is a number of hours, at most 24');
    if (rest.length) throw new Error(`unexpected: ${rest.join(' ')}`);
    const { code, join } = makeInvite(dir, { label: label.trim(), url, client, ttl, now });
    log().write('admin', { verb: 'invite', label: label.trim() });
    const hours = Math.round(ttl / 3600000);
    // The invite stays the first line: scripts read it there.
    out(code);
    if (!join) {
      out(`One machine may join with it, within ${hours} hours:  fleet-serve relay join <relay URL> ${code} --client <client origin>`);
      out('No join code: give --url https://<host>/relay (or set GFR_URL) to print one.');
      return 0;
    }
    out('');
    out(`Join code (one machine, within ${hours} hours):`);
    out('');
    out(`    ${join}`);
    out('');
    out('On that machine, open ghostfleet, choose Connect a phone, then Use it from anywhere, and paste it.');
    out(`Or in its terminal:  fleet-serve relay join ${join}`);
    return 0;
  }
  if (cmd === 'list') {
    const db = S.readDb(dir), usage = S.readUsage(dir);
    const ids = Object.keys(db.machines);
    if (!ids.length) out('no machines');
    for (const id of ids) {
      const m = db.machines[id];
      const gb = ((usage.bytes[id] || 0) / 2 ** 30).toFixed(2);
      out(`${id}  ${m.self ? `(joined by itself${m.phone ? '' : ', no phone yet'})` : m.label || '(no label)'}${m.disabled ? '  DISABLED' : ''}${m.held ? '  held' : ''}  joined ${m.created?.slice(0, 10) || '?'}  last seen ${m.last_seen?.slice(0, 16).replace('T', ' ') || 'never'}  ${gb} GB this month${m.caps ? `  caps: ${fmtCaps(capsFor(m))}` : ''}`);
    }
    const open = db.invites.filter((i) => !i.used && Date.parse(i.expires) > now());
    for (const i of open) out(`invite  ${i.label}  expires ${i.expires.slice(0, 16).replace('T', ' ')}`);
    return 0;
  }
  if (cmd === 'disable' || cmd === 'enable' || cmd === 'remove') {
    if (rest.length !== 1) throw new Error(`${cmd} <machine>`);
    const id = S.updateDb(dir, (db) => {
      const id = findMachine(db, rest[0]);
      if (cmd === 'remove') delete db.machines[id];
      else if (cmd === 'disable') db.machines[id].disabled = new Date(now()).toISOString();
      else delete db.machines[id].disabled;
      return id;
    }).value;
    log().write('admin', { verb: cmd, machine: id });
    out(`${cmd === 'remove' ? 'removed' : cmd + 'd'} ${id}`);
    return 0;
  }
  if (cmd === 'signup') {
    const [verb, ...more] = rest, all = verb === 'clear' && more[0] === '--all';
    if ((verb && !['open', 'close', 'clear'].includes(verb)) || more.length > (all ? 1 : 0)) throw new Error('signup [open | close | clear [--all]]');
    let gone = 0;
    if (verb) {
      S.updateDb(dir, (db) => {
        db.signup ||= {};
        if (verb === 'open') db.signup.open ||= new Date(now()).toISOString();
        if (verb === 'close') delete db.signup.open;
        // A blocked one stays: forgotten, it could join again.
        if (verb === 'clear') for (const [id, m] of S.byThemselves(db)) if (!m.disabled && (all || !m.phone)) { delete db.machines[id]; gone++; }
      });
      log().write('admin', { verb: `signup ${verb}${all ? ' --all' : ''}` });
    }
    const db = S.readDb(dir), theirs = S.byThemselves(db).map(([, m]) => m);
    if (verb === 'clear') out(`forgot ${gone}`);
    out(`Computers may join by themselves: ${db.signup?.open ? `YES, since ${db.signup.open.slice(0, 16).replace('T', ' ')}` : 'no'}`);
    out(`${theirs.length} joined that way (${theirs.filter((m) => !m.phone).length} with no phone yet, ${theirs.filter((m) => m.disabled).length} disabled)`);
    return 0;
  }
  if (cmd === 'caps') {
    const name = rest.shift();
    if (!name) throw new Error('caps <machine> [flags]');
    const reset = rest.includes('--reset');
    if (reset) rest.splice(rest.indexOf('--reset'), 1);
    const set = {};
    for (const [f, [k, mul]] of Object.entries(CAP_FLAGS)) {
      const v = flag(f);
      if (v === undefined) continue;
      const n = Number(v);
      if (!(n > 0) || !Number.isFinite(n)) throw new Error(`${f} is a positive number`);
      set[k] = Math.round(n * mul);
    }
    if (rest.length) throw new Error(`unexpected: ${rest.join(' ')}`);
    const { value } = S.updateDb(dir, (db) => {
      const id = findMachine(db, name), m = db.machines[id];
      if (reset) delete m.caps;
      if (Object.keys(set).length) m.caps = { ...(m.caps || {}), ...set };
      for (const k of Object.keys(m.caps || {})) if (!CAPS.includes(k)) delete m.caps[k];
      return { id, caps: capsFor(m) };
    });
    if (reset || Object.keys(set).length) log().write('admin', { verb: 'caps', machine: value.id });
    out(`${value.id}  ${fmtCaps(value.caps)}`);
    return 0;
  }
  out(USAGE);
  return cmd ? 2 : 0;
}

if (isMain(import.meta.url)) {
  try { process.exit(run(process.argv.slice(2))); }
  catch (e) { process.stderr.write(`relay-admin: ${e.message}\n`); process.exit(1); }
}
