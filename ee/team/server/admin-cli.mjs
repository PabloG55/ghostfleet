#!/usr/bin/env node
// server/admin-cli.mjs — the operator's console for an instance (§1). The first admin of a
// company is created here, never from the web: whoever reaches the port must not be able to
// make themselves admin. Writes the same users.json the server reads (and re-reads on change).
//
//   node server/admin-cli.mjs create-admin <name> [--demo]
//   node server/admin-cli.mjs reset-password <name> [--demo]
//   node server/admin-cli.mjs list [--demo]
//   node server/admin-cli.mjs invite-admin <name> [--another] [--demo]     (spaces mode)
//   node server/admin-cli.mjs make-code <label> [--people N] [--days N]    (spaces mode)
//   node server/admin-cli.mjs make-code --for <id>                         (spaces mode) a lost phone
//   node server/admin-cli.mjs codes                                        (spaces mode)
//   node server/admin-cli.mjs code-off <id>                                (spaces mode)
//
// In spaces mode (GFW_SPACES=1) nobody has a password, so the first admin is an INVITE: a link
// the operator hands over, opened once, where they make a passkey. Only its hash is written.
import fs from 'node:fs';
import path from 'node:path';
import { createUsers, dataDir, slug, hashPw, tempPassword } from './users.mjs';
import { seatGate, refusalText } from './license.mjs';

const argv = process.argv.slice(2);
const mode = argv.includes('--demo') || process.env.GFW_MODE === 'demo' ? 'demo' : 'real';
const another = argv.includes('--another');
// --people 3 and --people=3 both. A number that is missing or not one is NaN, which make-code
// refuses: read as the default it would hand out a code that is not the one that was asked for.
const numbers = {};
let person = null;      // --for: whose code it is
const words = [];
for (let i = 0; i < argv.length; i++) {
  const m = /^--(people|days|for)(?:=(.*))?$/.exec(argv[i]);
  if (m?.[1] === 'for') person = (m[2] ?? argv[++i]) || '';
  else if (m) numbers[m[1]] = Number((m[2] ?? argv[++i]) || NaN);
  else if (argv[i] !== '--demo' && argv[i] !== '--another') words.push(argv[i]);
}
const [cmd, ...rest] = words;
const name = rest.join(' ').trim();
const dir = dataDir(mode);
const store = createUsers(dir);

function usage(code = 2) {
  console.error('usage: node server/admin-cli.mjs create-admin <name> | reset-password <name> | list | invite-admin <name> [--another] | make-code <label> [--people N] [--days N] | make-code --for <id> [--days N] | codes | code-off <id>   [--demo]');
  process.exit(code);
}

const publicOrigin = () => {
  const origin = String(process.env.GFW_PUBLIC_ORIGIN || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(origin)) throw new Error('GFW_PUBLIC_ORIGIN is not set to this server\'s address (https://ghosts.acme.example): the link is made from it');
  return origin;
};
const nowSec = () => Math.floor(Date.now() / 1000);
const note = (row) => fs.appendFileSync(path.join(dir, 'activity.jsonl'), JSON.stringify({ ts: nowSec(), user: 'console', ...row, result: 'ran' }) + '\n', { mode: 0o600 });
const dayOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

try {
  if (cmd === 'create-admin') {
    if (!name) usage();
    // The same seat check as the panel, from the same license.json: the console is where the
    // first admin comes from, not a way around the limit for the third account.
    const gate = seatGate({ dir, users: store.list, demo: mode === 'demo' });
    if (!gate.allowed) throw new Error(refusalText(gate));
    const pw = tempPassword();
    const u = store.add(name, pw, { role: 'admin' });
    u.mustChange = true; store.save();
    console.log(`admin created: ${u.name} (signs in as "${u.id}")`);
    console.log(`temporary password: ${pw}`);
    console.log(`they will be asked to change it on first sign-in · data: ${dir}`);
  } else if (cmd === 'reset-password') {
    if (!name) usage();
    const u = store.find(slug(name));
    if (!u) throw new Error(`no such user: ${name}`);
    const pw = tempPassword();
    Object.assign(u, hashPw(pw), { mustChange: true }); store.save();
    console.log(`temporary password for ${u.name}: ${pw}`);
  } else if (cmd === 'invite-admin') {
    if (!name) usage();
    const origin = publicOrigin();
    // The console makes the FIRST admin. Once there is one, more come from Administration → Users,
    // where an admin is answerable for them; --another is the operator saying they mean it.
    const admins = store.list.filter(u => u.role === 'admin' && !u.disabled);
    if (admins.length && !another) throw new Error(`there is already an admin (${admins.map(u => u.name).join(', ')}): ${process.env.GFW_HOSTED === '1' ? 'pass --another if you mean one more' : 'invite from Administration → Users, or pass --another'}`);
    const gate = seatGate({ dir, users: store.list, demo: mode === 'demo' });
    if (!gate.allowed) throw new Error(refusalText(gate));
    const { createInvite, inviteLink, INVITE_TTL } = await import('./people.mjs');
    const now = nowSec();
    const { token, invite } = createInvite(dir, { name, role: 'admin', by: 'console', now });
    note({ verb: 'invite', subject: invite.name, about: invite.id, args: { role: 'admin' } });
    console.log(`admin invite for ${invite.name}, valid ${INVITE_TTL / 86400} days, usable once:`);
    console.log(inviteLink(origin, token));
    console.log('It is shown only this once: hand it over in private.');
  } else if (cmd === 'make-code') {
    // A code for whoever it is given to (codes.mjs): the console's way for the first time, and for
    // a day when Administration cannot be opened. It makes members and never an admin.
    const { cleanName } = await import('./people.mjs');
    const { createCode, codeLink, PEOPLE_MAX, DAYS_MAX } = await import('./codes.mjs');
    const origin = publicOrigin(), back = person === null ? null : store.find(person);
    if (person !== null && !back) throw new Error(`no person with the id ${person}: node server/admin-cli.mjs list has them`);
    if (back?.disabled) throw new Error(`the account of ${back.name} is closed: reactivate it first, in Administration`);
    if (back && (name || numbers.people !== undefined)) throw new Error('--for makes a code for one person who is here already: it takes no label and no --people');
    const label = back ? back.name : cleanName(name);
    if (!label) usage();
    let made;
    try { made = await createCode(dir, { label, ...numbers, by: 'console', now: nowSec(), person: back?.id ?? null }); }
    catch (e) {
      const say = { people: `--people is how many people it lets in: 1 to ${PEOPLE_MAX}`, days: `--days is how long it works: 1 to ${DAYS_MAX}` };
      throw say[e.message] ? new Error(say[e.message]) : e;
    }
    note({ verb: 'code', subject: label, about: made.row.id, args: { people: made.row.max, until: made.row.expires } });
    console.log(back ? `code for ${label} alone (${back.id}), until ${dayOf(made.row.expires)}:` : `code "${label}", for ${made.row.max} ${made.row.max === 1 ? 'person' : 'people'}, until ${dayOf(made.row.expires)}:`);
    console.log(made.code);
    console.log(codeLink(origin, made.code));
    if (back) console.log('Whoever has it opens their space, and once it is used the phone and the passkeys they had stop working.');
    console.log('It is shown only this once. Whoever has it can come in: give it only to who it is for.');
  } else if (cmd === 'codes') {
    const { readCodes, stateOf } = await import('./codes.mjs');
    for (const c of readCodes(dir).codes)
      console.log(`${c.id}\t${stateOf(c, nowSec())}\t${c.used.length} of ${c.max}\tuntil ${dayOf(c.expires)}\t${c.label}`);
  } else if (cmd === 'code-off') {
    if (!name) usage();
    const { turnOff } = await import('./codes.mjs');
    const c = turnOff(dir, name, nowSec());
    if (!c) throw new Error(`no code with the id ${name}: node server/admin-cli.mjs codes lists them`);
    note({ verb: 'code_off', subject: c.label, about: c.id });
    console.log(`the code "${c.label}" is off: nobody else gets in with it, and whoever came in stays`);
  } else if (cmd === 'list') {
    for (const u of store.list)
      console.log(`${u.id}\t${u.role || '(no role)'}${u.disabled ? '\tdisabled' : ''}\t${Object.entries(u.projects || {}).map(([p, r]) => `${p}:${r}`).join(' ')}`);
  } else usage(cmd ? 2 : 0);
} catch (e) {
  console.error(`admin-cli: ${e.message}`);
  process.exit(1);
}
