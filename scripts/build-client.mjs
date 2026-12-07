#!/usr/bin/env node
// scripts/build-client.mjs — THE phone client's build: `pnpm run build` (package.json) runs this.
//
//     node scripts/build-client.mjs                 # build, check, stamp, then replace web/'s copy
//     node scripts/build-client.mjs --out <dir>     # the same, left in <dir>; web/ is not touched
//     node scripts/build-client.mjs --config <f>    # with another vite config (the suite's red rows)
//
// 1. vite builds web/src/phone.jsx (vite.config.mjs) into a scratch directory, never into web/.
// 2. The emitted set has to be lib/client-build.mjs's VITE_OUTPUTS, exactly, and carry the names the
//    source defines (buildProblems): a build that exits 0 having emitted nothing is refused HERE.
// 3. web/src/sw.js is written beside them with its version stamped from the bytes it precaches
//    (stampOf), and the stamp is checked back against those bytes (stampProblems).
// 4. Only then do the four files replace web/'s, sw.js last, each by a rename on one filesystem.
// A failure at any step exits non-zero, says which, and leaves web/ exactly as it was: the last good
// build stays served by anything serving this checkout, and cf-sync, which runs this, stages nothing.
//
// The output is not committed (.gitignore says why). No PR edits web/sw.js's version either: a
// deploy whose client changed gets a new name from its own bytes, and one that did not gets the
// same bytes it had, so an installed phone refetches only when there is something to fetch.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VITE_OUTPUTS, OUTPUTS, SW_SOURCE, buildProblems, stampProblems, stampOf, stamp, overlayReader,
} from '../lib/client-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const outArg = opt('--out');
const config = path.resolve(opt('--config') || path.join(ROOT, 'vite.config.mjs'));

const fail = (lines, tmp) => {
  for (const l of [].concat(lines)) process.stderr.write(`build-client: ${l}\n`);
  process.stderr.write(outArg ? `build-client: REFUSED — what was built is left in ${tmp} to read\n`
                              : 'build-client: REFUSED — web/ was not touched\n');
  if (!outArg && tmp) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
};

// The scratch directory is INSIDE the checkout so that step 4 is a rename and not a copy: a rename
// on one filesystem is atomic, so a server reading web/ mid-build sees the old file or the new one,
// never half of either. Git-ignored (/.client-build-*/), and removed on every exit path here.
const tmp = outArg ? path.resolve(outArg) : fs.mkdtempSync(path.join(ROOT, '.client-build-'));
fs.mkdirSync(tmp, { recursive: true });

let vite;
try { vite = await import('vite'); } catch (e) {
  fail([`cannot load vite (${e.code || e.message}): the build's dependencies are not installed`,
        `run: pnpm install --dir ${ROOT}   (or: npm install --prefix ${ROOT})`], tmp);
}

let res;
try {
  res = await vite.build({
    configFile: config,
    logLevel: 'warn',
    // vite.config.mjs says web/ and keeps it from being emptied; the scratch directory is ours.
    build: { outDir: tmp, emptyOutDir: true },
  });
} catch (e) {
  fail(`vite failed: ${String(e && e.message || e).split('\n')[0]}`, tmp);
}

const emitted = [...new Set((Array.isArray(res) ? res : [res]).flatMap(r => (r && r.output || []).map(o => o.fileName)))].sort();
const want = [...VITE_OUTPUTS].sort();
if (emitted.join(',') !== want.join(',')) {
  fail([`vite emitted [${emitted.join(', ') || 'nothing'}], and the client is [${want.join(', ')}]`,
        'a file the build adds or drops has to be named in lib/client-build.mjs VITE_OUTPUTS (and so in .gitignore and sw.js SHELL)',
        ...buildProblems(WEB, tmp)], tmp);
}
const built = buildProblems(WEB, tmp);
if (built.length) fail(built, tmp);

let template, worker;
try {
  template = fs.readFileSync(path.join(WEB, SW_SOURCE), 'utf8');
  worker = stamp(template, stampOf(template, overlayReader(WEB, tmp)));
} catch (e) { fail(e.message, tmp); }
fs.writeFileSync(path.join(tmp, 'sw.js'), worker);
const held = stampProblems(WEB, { read: overlayReader(WEB, tmp), source: path.join(WEB, SW_SOURCE) });
if (held.length) fail(held, tmp);

const version = /const VERSION = '([^']+)'/.exec(worker)[1];
if (outArg) {
  process.stdout.write(`built the phone client into ${tmp}: ${version}\n`);
  process.exit(0);
}
// sw.js LAST: it is what tells a phone there is something new, and by the time it is in place
// everything it names is too.
for (const f of OUTPUTS) fs.renameSync(path.join(tmp, f), path.join(WEB, f));
fs.rmSync(tmp, { recursive: true, force: true });
// And once more where it now lives: two builds racing in one checkout, or a file changed under us,
// would leave web/ holding a stamp its bytes do not hash to.
const after = [...buildProblems(WEB), ...stampProblems(WEB)];
if (after.length) {
  for (const l of after) process.stderr.write(`build-client: ${l}\n`);
  process.stderr.write('build-client: web/ changed under the build; run it again\n');
  process.exit(1);
}
process.stdout.write(`built the phone client: ${version}\n`);
