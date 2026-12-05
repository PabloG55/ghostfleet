#!/usr/bin/env node
// A recording stand-in for the docker CLI, for the provisioner's rows. The provisioner runs it
// with a scrubbed environment (PATH and LANG only), so everything it needs sits beside it:
// each call appends its argv as one JSON line to `docker.log` in this file's directory, and a
// `fail-on` file there, if present, makes any call whose argv joined by spaces contains its
// text exit 1.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.dirname(fs.realpathSync(process.argv[1]));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'docker.log'), JSON.stringify(args) + '\n');
let failOn = '';
try { failOn = fs.readFileSync(path.join(dir, 'fail-on'), 'utf8').trim(); } catch {}
if (failOn && args.join(' ').includes(failOn)) { process.stderr.write(`fake docker: told to fail on "${failOn}"\n`); process.exit(1); }
if (args[0] === 'inspect') process.stdout.write('true 172.30.0.2\n');
else if (args[0] === 'run') process.stdout.write('0123456789ab\n');
