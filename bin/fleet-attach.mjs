#!/usr/bin/env node
// fleet-attach — what this machine can do with a photo handed to a session.
//
//   fleet-attach heic                whether a photo from an iPhone (HEIC) can be read here;
//                                    exit 0 when it can, 1 when it cannot, with what to run
//   fleet-attach heic --can-install  exit 0 when --install has a way through here, printing the
//                                    command it would run; otherwise 3 and one line saying what
//                                    stands in the way
//   fleet-attach heic --install      install libheif's converter and its HEVC decoder with this
//                                    Linux's package manager (apt-get, dnf with RPM Fusion,
//                                    pacman), through sudo when not root, printing the command
//                                    before it runs. Nothing is run when one already reads HEIC.
//
// WHY A COMMAND OF ITS OWN. The photo store is lib/attach.mjs, and three doors use it: the
// phone's /api/attach, Telegram, and a connected app. A HEIC that none of them can read is the
// store's problem, so its fix is named after the store rather than after one door — under
// fleet-serve the owner of a Telegram-only machine would never look for it, and fleet-phone
// only ever reports. It is shaped like `fleet-jarvis voice` (status, --can-install, --install)
// because install.sh asks about both the same way.
//
// NEVER RUN SILENTLY. --install runs a privileged package manager: install.sh runs it only after
// a yes typed at a terminal, and it prints the command it is about to run before running it.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as H from '../lib/heic.mjs';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const usage = () => fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 13)
  .map((l) => l.replace(/^\/\/ ?/, '')).join('\n');

function heic() {
  if (has('--can-install')) {
    const p = H.heicPlan();
    if (p.ok) { console.log(p.line); return 0; }
    console.log(`photos from an iPhone (HEIC) cannot be opened here yet: ${p.why}`);
    return 3;
  }
  if (has('--install')) {
    const r = H.installHeic();
    if (r.ok) {
      console.log(r.already ? `photos from an iPhone (HEIC) are already read here, with ${r.bin} — nothing to install`
                            : `✓ photos from an iPhone (HEIC) are read here now, with ${r.bin}`);
      return 0;
    }
    process.stderr.write(`fleet-attach: ${r.why}\n`);
    return r.code || 1;
  }
  const s = H.heicStatus();
  if (s.ok) { console.log(`photos from an iPhone (HEIC) are read here, with ${s.bin}`); return 0; }
  console.log(`photos from an iPhone (HEIC) cannot be read here: ${s.why}\n  ${H.heicFix()}`);
  return 1;
}

switch (argv[0]) {
  case 'heic': process.exitCode = heic(); break;
  case undefined: case '-h': case '--help': case 'help': console.log(usage()); break;
  default: process.stderr.write(`fleet-attach: unknown command '${argv[0]}' (fleet-attach --help)\n`); process.exitCode = 2;
}
