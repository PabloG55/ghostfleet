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
// `slow` is a text as `fail-on` is: a call with it is answered, after 600 ms, as on a busy machine.
// `dead` names a container Docker answers nothing about, as one whose gVisor is dead: the call hangs.
// `gone` names a container that is not there: a start of it fails in Docker's words.
// `unhealthy` and `running` are what `docker ps` finds; a kill with a `zombie` file there fails as Docker's does, and
// the container is still seen running that many times more.
const file = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
if (file('slow') && args.join(' ').includes(file('slow'))) await new Promise((r) => setTimeout(r, 600));
if (args[0] !== 'ps' && file('dead') && args.includes(file('dead'))) await new Promise((r) => setTimeout(r, 60000));
if (args[0] === 'start' && file('gone') && args.includes(file('gone'))) { process.stderr.write(`Error response from daemon: No such container: ${file('gone')}\n`); process.exit(1); }
// `there` names a network Docker has already, `ip` is where a space's gate is (nowhere), `cid` its container's id.
if (args[0] === 'network' && args[1] === 'create' && file('there') && args.at(-1) === file('there')) { process.stderr.write(`Error response from daemon: network with name ${file('there')} already exists\n`); process.exit(1); }
if (args[0] === 'network' && args[1] === 'inspect') process.stdout.write(file('ip') ? `${file('ip')}/28\n` : '\n');
else if (args[0] === 'ps' && args.includes('--no-trunc')) process.stdout.write(file('cid'));
else if (args[0] === 'ps') process.stdout.write(args.includes('health=unhealthy') ? file('unhealthy') : file('running'));
else if (['kill', 'stop', 'rm'].includes(args[0]) && Number(file('zombie'))) { process.stderr.write('PID 1380 is zombie and can not be killed\n'); process.exit(1); }
else if (args[2] === '{{.State.Running}}') { const n = Number(file('zombie')) || 0; if (n) fs.writeFileSync(path.join(dir, 'zombie'), String(n - 1)); process.stdout.write(`${n > 0}\n`); }
else if (args[0] === 'inspect') process.stdout.write('true 172.30.0.2\n');
else if (args[0] === 'run') process.stdout.write('0123456789ab\n');
