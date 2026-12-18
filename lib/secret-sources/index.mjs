// WHERE A SIGN-IN'S SECRETS ARE KEPT (docs/ghosts/browser.md §6): the ghostfleet store, or the
// owner's own password manager, read by the owner's own command. One file per source, in a static
// list: a source is code that ships, never a name a record can add.
//
// THE OWNER'S COMMANDS, AND ONLY THOSE. A source that reads a password manager runs a program, and
// the program is the one thing here a ghost would most like to choose. So:
//   - the command is an absolute path the OWNER saved in `<fleet dir>/secret-sources.json`
//     (source-save, an owner-only route). A ghost names a sign-in id and nothing else: a record or
//     a request that carries a command, or names another path, is refused before anything runs;
//   - it is checked when saved AND when run: a regular executable file, not writable by group or
//     others, owned by this user or root, in a folder that is not writable by others either, and
//     nowhere under the ghosts' home, where a ghost may write;
//   - it runs through execFile with an argv array (no shell, so a word is never re-read), a
//     timeout, a closed stdin and an environment of exactly what the step needs: no PATH a ghost
//     set, no HOME of the owner's (each source keeps its own folder under the fleet dir);
//   - its stderr is never read: a password manager's error can quote the item, the account or the
//     token's own prefix, and an error here ends in an audit row. A failure says which command and
//     its exit status, and nothing it printed.
// The file itself is under the profile's config folder (~/.claude*), which the ghost guard refuses
// any ghost's write to (lib/ghost-guard.mjs protectedRoots).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import ghostfleet from './ghostfleet.mjs';
import onepassword from './onepassword.mjs';
import bitwarden from './bitwarden.mjs';

export const SOURCES = [ghostfleet, onepassword, bitwarden];
export const sourceById = (id) => SOURCES.find(s => s.id === id) || null;
export const CONFIG_FILE = 'secret-sources.json';
const fail = (status, text) => Object.assign(new Error(text), { status });

// A source's own token, under a name the server makes: SOURCE_1PASSWORD_TOKEN and the like. The
// store refuses these names to `fleet-secret run` (lib/secrets.mjs RESERVED).
export const secretName = (src, field) => `SOURCE_${src.id.toUpperCase().replace(/[^A-Z0-9]/g, '')}_${field.toUpperCase()}`;

export function readConfig(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
export function saveConfig(dir, all) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, CONFIG_FILE), tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root + path.sep);
// A folder or file a ghost could swap, by its mode or its owner. Root's and this user's only.
function loose(st) {
  const uid = process.getuid ? process.getuid() : 0;
  return (st.mode & 0o022) !== 0 || (st.uid !== uid && st.uid !== 0);
}
// The command the owner names, checked. `ghostsHome` is where a ghost may write.
export function checkCommand(cmd, { ghostsHome = null } = {}) {
  if (typeof cmd !== 'string' || !cmd || cmd.length > 4096 || /[\0\r\n]/.test(cmd)) throw fail(400, 'the command is an absolute path to a program');
  if (!path.isAbsolute(cmd) || path.normalize(cmd) !== cmd) throw fail(400, 'the command is an absolute path to a program, with no .. or // in it');
  let file, st;
  try { file = fs.realpathSync(cmd); st = fs.statSync(file); } catch { throw fail(400, `there is no program at ${cmd}`); }
  if (!st.isFile() || (st.mode & 0o111) === 0) throw fail(400, `${cmd} is not a program this user can run`);
  const home = ghostsHome ? real(ghostsHome) : null;
  for (const p of new Set([file, path.dirname(file), path.dirname(cmd)])) {
    if (home && inside(real(p), home)) throw fail(400, `${cmd} is in the ghosts' folder, where a ghost can change it: name a program installed outside it`);
    let s;
    try { s = fs.statSync(p); } catch { throw fail(400, `there is no program at ${cmd}`); }
    if (loose(s)) throw fail(400, `${p} can be changed by another user, so it is not run: name a program only you or root can change`);
  }
  return cmd;
}

// THE RUN. `conf.command` is the only program that ever starts, and it is checked again first:
// the file can have changed since it was saved. stdout is the answer, less one trailing newline.
export function runner(src, conf, { ghostsHome = null, home } = {}) {
  const run = (argv, env = {}, { timeout = 20000 } = {}) => new Promise((resolve, reject) => {
    let cmd;
    try { cmd = checkCommand(conf && conf.command, { ghostsHome }); }
    catch (e) { reject(fail(409, `${src.label} is not set up: ${e.message}`)); return; }
    if (!Array.isArray(argv) || argv.some(a => typeof a !== 'string' || a.includes('\0'))) { reject(fail(500, 'bad arguments')); return; }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const child = execFile(cmd, argv, {
      env: { PATH: [path.dirname(cmd), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, LANG: 'C.UTF-8', ...env },
      cwd: home, timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true, shell: false,
    }, (e, out) => {
      if (e) {
        const why = e.killed || e.signal ? 'took too long' : `failed (exit ${typeof e.code === 'number' ? e.code : 'unknown'})`;
        reject(fail(502, `the ${src.label} command ${why}`));
        return;
      }
      resolve(String(out).replace(/\r?\n$/, ''));
    });
    child.stdin && child.stdin.end();
  });
  // The source's own folder, which a step can name (Bitwarden's app data lives there).
  run.home = home;
  return run;
}

// What one ref answers, for `want` (password | username | seed): the source, its config, the
// store's read for its own named secrets, and the runner. Nothing here takes a command from the
// record: a ref is `{ source, item }` and the item is checked by its source.
export async function resolveRef(ref, want, { dir, ghostsHome, fill }) {
  const src = sourceById(ref && ref.source);
  if (!src) throw fail(409, 'that sign-in names a source there is not');
  if (!src.validItem(ref.item)) throw fail(409, `that sign-in names an item ${src.label} cannot read`);
  const conf = readConfig(dir)[src.id] || {};
  const secret = (field) => {
    if (src.id === 'ghostfleet') return fill(field);
    if (!src.fields.includes(field)) throw fail(500, 'not a field of this source');
    try { return fill(secretName(src, field)); } catch { throw fail(409, `${src.label} is not set up: its ${field} is not saved`); }
  };
  const run = src.command ? runner(src, conf, { ghostsHome, home: path.join(dir, src.id) }) : null;
  const value = await src.resolve(ref.item, conf, { secret, want, run });
  if (typeof value !== 'string' || !value) throw fail(502, `${src.label} gave nothing for that sign-in`);
  return value;
}

// THE OWNER'S VIEW of every source: whether it is ready, its command, and which of its own secrets
// are saved. A name and a yes or no, never a value.
export function sourcesView(dir, { has, ghostsHome }) {
  const all = readConfig(dir);
  return SOURCES.map(src => {
    const conf = all[src.id] || {};
    const secrets = Object.fromEntries(src.fields.map(f => [f, { name: secretName(src, f), set: !!has(secretName(src, f)) }]));
    let commandOk = !src.command;
    if (src.command && conf.command) { try { checkCommand(conf.command, { ghostsHome }); commandOk = true; } catch {} }
    const ready = commandOk && Object.values(secrets).every(s => s.set);
    return { id: src.id, label: src.label, ready, command: src.command ? (conf.command || null) : null,
             ...(src.id === 'bitwarden' ? { server: conf.server || null } : {}), secrets };
  });
}
