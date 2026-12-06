#!/usr/bin/env node
// vm-rig stub: `invite-admin` until it lands in admin-cli.mjs; every other verb is the real
// admin-cli, moved beside this file. It writes into GFW_DATA so the rig sees it ran as the Team
// server's user with team.env, the way the real one has to.
import fs from 'node:fs';
import crypto from 'node:crypto';

if (process.argv[2] === 'invite-admin') {
  const name = process.argv[3];
  fs.writeFileSync(`${process.env.GFW_DATA}/rig-invite.json`, JSON.stringify({ name, uid: process.getuid() }));
  console.log(`Invite for ${name} (admin): ${process.env.GFW_PUBLIC_ORIGIN}/join#${crypto.randomBytes(16).toString('base64url')}`);
} else {
  await import('./admin-cli.real.mjs');
}
