#!/usr/bin/env node
// hooks/fleet-ghost-owner.mjs — when the owner themselves last wrote to a ghost: a UserPromptSubmit
// hook on a ghost's own session (wired by lib/ghosts.mjs guardSettings), which dates an empty file,
// <ghost>/.claude/ghost-owner.
//
// A note of ghostfleet's, a routine, another agent's request and a plugin's prompt all come in as the
// person's own turn, and none of them is the person. What tells them apart is the mark each delivery
// puts first (lib/ghosts-model.mjs ownerTyped). Read here, at the session, so words typed into its
// terminal count as much as the app's.
//   Nothing they wrote is kept. What a UserPromptSubmit hook prints is added to the conversation, and
// one thing is: in a space that is almost full, that it is (lib/space-room.mjs). It never stands in
// the way of a prompt, whatever goes wrong here.
import fs from 'node:fs';
import { ownerTyped } from '../lib/ghosts-model.mjs';
import { markOwner } from '../lib/ghost-watch.mjs';
import { spaceRoom, roomNote } from '../lib/space-room.mjs';

const i = process.argv.indexOf('--dir');
const dir = i > 0 ? process.argv[i + 1] : null;
try {
  const j = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (dir && typeof j.prompt === 'string' && ownerTyped(j.prompt)) markOwner(dir);
} catch {}
try { const r = spaceRoom(); if (r && r.low) process.stdout.write(`${roomNote(r)}\n`); } catch {}
process.exit(0);
