#!/usr/bin/env node
// server/admin-cli.mjs — the operator's console for an instance (§1). The first admin of a
// company is created here, never from the web: whoever reaches the port must not be able to
// make themselves admin. Writes the same users.json the server reads (and re-reads on change).
//
//   node server/admin-cli.mjs create-admin <name> [--demo]
//   node server/admin-cli.mjs reset-password <name> [--demo]
//   node server/admin-cli.mjs list [--demo]
//   node server/admin-cli.mjs invite-admin <name> [--another] [--demo]     (spaces mode)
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
const [cmd, ...rest] = argv.filter(a => a !== '--demo' && a !== '--another');
const name = rest.join(' ').trim();
const dir = dataDir(mode);
const store = createUsers(dir);

function usage(code = 2) {
  console.error('usage: node server/admin-cli.mjs create-admin <name> | reset-password <name> | list | invite-admin <name> [--another]   [--demo]');
  process.exit(code);
}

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
    const origin = String(process.env.GFW_PUBLIC_ORIGIN || '').replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+$/.test(origin)) throw new Error('GFW_PUBLIC_ORIGIN is not set to this server\'s address (https://ghosts.acme.example): the link is made from it');
    // The console makes the FIRST admin. Once there is one, more come from Administration → Users,
    // where an admin is answerable for them; --another is the operator saying they mean it.
    const admins = store.list.filter(u => u.role === 'admin' && !u.disabled);
    if (admins.length && !another) throw new Error(`there is already an admin (${admins.map(u => u.name).join(', ')}): invite from Administration → Users, or pass --another`);
    const gate = seatGate({ dir, users: store.list, demo: mode === 'demo' });
    if (!gate.allowed) throw new Error(refusalText(gate));
    const { createInvite, inviteLink, INVITE_TTL } = await import('./people.mjs');
    const now = Math.floor(Date.now() / 1000);
    const { token, invite } = createInvite(dir, { name, role: 'admin', by: 'console', now });
    fs.appendFileSync(path.join(dir, 'activity.jsonl'), JSON.stringify({ ts: now, user: 'console', verb: 'invite', subject: invite.name, args: { role: 'admin' }, result: 'ran' }) + '\n', { mode: 0o600 });
    console.log(`admin invite for ${invite.name}, valid ${INVITE_TTL / 86400} days, usable once:`);
    console.log(inviteLink(origin, token));
    console.log('It is shown only this once: hand it over in private.');
  } else if (cmd === 'list') {
    for (const u of store.list)
      console.log(`${u.id}\t${u.role || '(no role)'}${u.disabled ? '\tdisabled' : ''}\t${Object.entries(u.projects || {}).map(([p, r]) => `${p}:${r}`).join(' ')}`);
  } else usage(cmd ? 2 : 0);
} catch (e) {
  console.error(`admin-cli: ${e.message}`);
  process.exit(1);
}
