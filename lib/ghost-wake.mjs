#!/usr/bin/env node
// Is there memory to wake this ghost? Asked by bin/fleet-hibernate before it wakes a session whose
// folder is a ghost's (it holds .ghost.json), with that fleet's socket; lib/ghosts.mjs wakeRoom has
// the rule and why a wake takes it.
//
//     node lib/ghost-wake.mjs <sock>      exit 0: room, or nothing measured to refuse on
//                                         exit 3: full; the reason on stdout, one line
//
// Run with CLAUDE_FLEET_GHOSTS_HOME set to the folder the ghosts live in, so the ghosts it counts
// are that fleet's. Anything that goes wrong here is not a refusal: a wake that cannot be measured
// goes ahead, as a start does (lib/ghost-capacity.mjs, "a machine that says nothing").
import { wakeRoom } from './ghosts.mjs';

const sock = process.argv[2];
if (!sock) { process.stderr.write('usage: ghost-wake.mjs <sock>\n'); process.exit(2); }
let r = { ok: true };
try { r = wakeRoom({ sock }); } catch { r = { ok: true }; }
if (!r.ok) { process.stdout.write(`${r.en}\n`); process.exit(3); }
