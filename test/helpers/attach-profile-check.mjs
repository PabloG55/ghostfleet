#!/usr/bin/env node
// test/helpers/attach-profile-check.mjs — a file sent to a session is stored under the fleet dir of
// THAT SESSION'S profile, whichever profile the server itself would default to.
//
//     node test/helpers/attach-profile-check.mjs [--list]
//
// One "name <US> want <US> got" row per check; test/run.sh does the comparing. --list prints, on
// stderr, every file the run left under each profile, for a person to read.
//
// fleet-serve is one process for every profile on the machine, and it stored every upload under its
// own default fleet dir. A file for a session of a second profile landed in the first one's folder:
// across the line people keep between two accounts, where the session's rename does not look and its
// quota counts them apart from what is in the session's own folder. Every row about one profile has
// its twin about the other, because a server that put everything in the SECOND profile would pass
// half of them.
//
// A real bin/fleet-serve.mjs, on its own port, HOME and projects file; fleet-send is a stub that
// writes down what it was handed. No tmux: nothing here needs a live session.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'attprof.')));
const HOME = path.join(T, 'home'), RT = path.join(T, 'rt'), RAN = path.join(T, 'ran');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const freePort = () => new Promise((done) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let kid = null;
async function stop() {
  if (!kid) return;
  const k = kid; kid = null;
  const gone = new Promise(r => k.once('exit', r));
  try { process.kill(k.pid, 'SIGTERM'); } catch { return; }
  const hard = setTimeout(() => { try { process.kill(k.pid, 'SIGKILL'); } catch {} }, 3000);
  await gone; clearTimeout(hard);
}

const WORK = path.join(HOME, '.claude', 'fleet'), PERSONAL = path.join(HOME, '.claude-personal', 'fleet');
// Every file under a fleet dir's attach folder, relative to it. A photo's store and a file's.
const under = (fleet) => { try { return fs.readdirSync(path.join(fleet, 'attach'), { recursive: true }).map(String)
  .filter(n => fs.statSync(path.join(fleet, 'attach', n)).isFile()).sort(); } catch { return []; } };
const count = () => `${under(WORK).length} ${under(PERSONAL).length}`;

let failed = '';
try {
  for (const d of ['bin', 'mcp', 'lib']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
  fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
  fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
  // The prompt it was handed, as JSON, so a prompt with a line break is still one line here.
  fs.writeFileSync(path.join(RT, 'bin', 'fleet-send'), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(RAN)}, JSON.stringify({ sock: process.env.CLAUDE_FLEET_SOCK, prompt: process.argv[process.argv.length - 1] }) + '\\n');
console.log('sent');
`, { mode: 0o755 });
  const cfg = path.join(HOME, '.config', 'ghostfleet');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'local-trust'), 'off\n');
  // acme-web is a project of BOTH profiles: the name alone does not say whose session it is.
  const lines = [];
  for (const [name, profile] of [['acme-api', 'work'], ['toolbox', 'personal'], ['acme-web', 'work'], ['acme-web', 'personal']]) {
    const d = path.join(T, 'repos', profile, name); fs.mkdirSync(d, { recursive: true }); lines.push(`${name}\t${d}\t${profile}`);
  }
  fs.writeFileSync(path.join(cfg, 'projects'), lines.join('\n') + '\n');

  const env = { ...process.env, HOME, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_NOTIFIER: 'off',
    GHOSTFLEET_SERVE_CONFIG: path.join(T, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(T, 'audit.jsonl') };
  // The server of a machine is started by launchd or systemd, with neither set: its default is ~/.claude.
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_PROFILE']) delete env[k];
  const SERVE = path.join(RT, 'bin', 'fleet-serve.mjs'), port = await freePort(), base = `http://localhost:${port}`;
  const cli = (...a) => execFileSync(process.execPath, [SERVE, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  cli('init', '--bind', '127.0.0.1', '--port', String(port));
  const start = async (extra = {}) => {
    const fd = fs.openSync(path.join(T, 'log'), 'a');
    kid = spawn(process.execPath, [SERVE], { env: { ...env, ...extra }, stdio: ['ignore', fd, fd] }); fs.closeSync(fd);
    for (let i = 0; i < 100; i++) { if ((await request(base, 'GET', '/healthz').catch(() => ({}))).status === 200) return; await sleep(100); }
    throw new Error(`fleet-serve did not start: ${fs.readFileSync(path.join(T, 'log'), 'utf8').slice(0, 400)}`);
  };
  await start();
  const phone = new Authenticator({ rpId: 'localhost', origin: base });
  const enrolled = await phone.enroll(base, cli('enroll', 'phone').match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)?.[0]);
  if (enrolled.status !== 200) throw new Error(`enrolment refused: ${enrolled.status} ${enrolled.text}`);
  const attach = async (body) => (await phone.api(base, 'POST', '/api/attach', body));
  const photo = (project, session, extra = {}) => attach({ project, session, data: PNG.toString('base64'), ...extra });
  const file = (project, session, extra = {}) => photo(project, session, { kind: 'file', name: 'report.pdf', ...extra });
  const dirOf = (r) => (r.json?.path ? path.dirname(r.json.path) : `${r.status} ${r.json?.text || r.text}`);

  // ── where each lands ──
  const pw = await photo('acme-api', 'master');
  is("a photo for a session of the first profile is stored under that profile's fleet dir", path.join(WORK, 'attach', 'cf-acme-api.master'), dirOf(pw));
  is('...and nothing of it is in the other profile', '1 0', count());
  const pp = await photo('toolbox', 'master');
  is("a photo for a session of a second profile is stored under ITS fleet dir", path.join(PERSONAL, 'attach', 'cf-personal-toolbox.master'), dirOf(pp));
  is('...and nothing of it is in the first profile', '1 1', count());
  is('...byte for byte what was sent, readable by the owner alone', [true, '600'],
     pp.json?.path && fs.existsSync(pp.json.path) ? [fs.readFileSync(pp.json.path).equals(PNG), (fs.statSync(pp.json.path).mode & 0o777).toString(8)] : 'no file');
  const fw = await file('acme-api', 'master');
  is("a file for a session of the first profile is in that profile's file store", path.join(WORK, 'attach', 'cf-acme-api.master', 'files'), dirOf(fw));
  const fp = await file('toolbox', 'master');
  is("a file for a session of a second profile is in ITS file store", path.join(PERSONAL, 'attach', 'cf-personal-toolbox.master', 'files'), dirOf(fp));
  is('...two files in each profile, and none crossed', '2 2', count());
  // One name, two profiles: the socket says which, and the folder follows the project it resolved to.
  is('a project both profiles have, named by its socket, is stored under the profile that socket is of',
     [path.join(WORK, 'attach', 'cf-acme-web.w1'), path.join(PERSONAL, 'attach', 'cf-personal-acme-web.w1')],
     [dirOf(await photo('cf-acme-web', 'w1')), dirOf(await photo('cf-personal-acme-web', 'w1'))]);

  // ── the client does not choose ──
  const claim = { fleetDir: WORK, fleet_dir: WORK, profile: 'work', cfg: path.dirname(WORK), sock: 'cf-acme-api', path: WORK, dir: WORK };
  const n0 = under(WORK).length;
  is('a request that names another profile, dir or socket is stored where its project says all the same',
     [path.join(PERSONAL, 'attach', 'cf-personal-toolbox.master'), path.join(PERSONAL, 'attach', 'cf-personal-toolbox.master', 'files')],
     [dirOf(await photo('toolbox', 'master', claim)), dirOf(await file('toolbox', 'master', claim))]);
  is('...and wrote nothing in the profile it named', n0, under(WORK).length);
  const all0 = count();
  is('a session name that walks to the other profile is refused, photo and file', [400, 400],
     [(await photo('toolbox', '../../../.claude/fleet/attach/cf-acme-api.master')).status, (await file('toolbox', '../../../.claude/fleet/attach/cf-acme-api.master')).status]);
  is('...and wrote nothing in either', all0, count());

  // ── the quota is the session's own folder's, and the old place is left alone ──
  // What an earlier server stored for this session, in the first profile: 3 sparse files, 18 MB.
  const OLD = path.join(WORK, 'attach', 'cf-personal-toolbox.master'), OWN = path.join(PERSONAL, 'attach', 'cf-personal-toolbox.master');
  const put = (dir, name, at, mb) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name);
    fs.closeSync(fs.openSync(f, 'w')); fs.truncateSync(f, mb * 1024 * 1024); fs.utimesSync(f, at, at); return f; };
  const past = Date.now() / 1000 - 7200;
  const olds = [1, 2, 3].map(i => put(OLD, `00000000000000a${i}.png`, past + i, 6));
  const own = Array.from({ length: 11 }, (_, i) => put(OWN, `00000000000000b${i.toString(16)}.png`, past + 100 + i, 6));
  await photo('toolbox', 'master');
  is("the quota is held on the session's own folder: its oldest went, its newest stayed", [false, true],
     [fs.existsSync(own[0]), fs.existsSync(own[10])]);
  is('...and what an earlier version stored in the first profile is still there', [true, true, true], olds.map(f => fs.existsSync(f)));

  // ── a prompt that opens with one of our own paths is not a slash command ──
  const sent = async (project, prompt) => {
    fs.rmSync(RAN, { force: true });
    const r = await phone.verb(base, 'fleet_send', { project, session: 'master', prompt });
    try { return JSON.parse(fs.readFileSync(RAN, 'utf8').trim().split('\n').pop()).prompt; } catch { return `not sent: ${r.status} ${r.text}`; }
  };
  const [mine, before, theirs] = [path.join(OWN, 'a.png'), path.join(OLD, 'a.png'), path.join(PERSONAL, 'attach', 'x', 'a.png')];
  is("a prompt opening with a path in the session's own profile gets a word in front", `photo: ${mine} what is this`, await sent('toolbox', `${mine} what is this`));
  is('...and so does one stored before, in the old place', `photo: ${before} and this`, await sent('toolbox', `${before} and this`));
  is("...while a path in a profile that is not the session's is passed on as typed", `${theirs} hello`, await sent('acme-api', `${theirs} hello`));
  is('...and a command the owner typed is still a command', '/clear', await sent('toolbox', '/clear'));

  // ── a server started from inside a fleet has another default, and that changes nothing ──
  // The same daemon run by hand from a session of the second profile carries that profile's dirs.
  await stop();
  await start({ CLAUDE_CONFIG_DIR: path.dirname(PERSONAL), CLAUDE_FLEET_DIR: PERSONAL });
  is("a server whose own environment is the second profile's stores each under its session's all the same",
     [path.join(WORK, 'attach', 'cf-acme-api.w2'), path.join(PERSONAL, 'attach', 'cf-personal-toolbox.w2')],
     [dirOf(await photo('acme-api', 'w2')), dirOf(await photo('toolbox', 'w2'))]);
  if (process.argv.includes('--list'))
    for (const [who, d] of [['first profile ', WORK], ['second profile', PERSONAL]]) for (const n of under(d)) console.error(`${who} ${path.relative(HOME, d)}/attach/${n}`);
} catch (e) { failed = String(e && e.stack || e); }
await stop();
console.log(rows.join('\n'));
fs.rmSync(T, { recursive: true, force: true });
if (failed) { console.error(failed); process.exit(1); }
