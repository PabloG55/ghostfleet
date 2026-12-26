// What the launchd and systemd units ghostfleet writes for itself have in common: a PATH that
// outlives the session that installed them, and a launchd reload that waits for the job it
// replaces.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A daemon and the sessions it starts look these up by name. One that the installer's PATH
// found is still found by the unit's, whatever the filter below thought of its directory.
const TOOLS = ['node', 'tmux', 'git', 'jq', 'claude', 'fleet-list', 'npx', 'gh', 'codex', 'cursor-agent', 'agy', 'opencode', 'ffmpeg', 'whisper-cli'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inside = (d, root) => d === root || d.startsWith(root + path.sep);
const runs = (dir, name) => {
  try { const f = path.join(dir, name); fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; }
};

// THE PATH A UNIT IS WRITTEN WITH. A unit file is compared with the one already there, and a
// PATH copied from the installing session carries directories that are that session's alone:
// an agent CLI puts its own shim and plugin directories in front, under its state directory,
// with a hash or a version in the name. The next install from another session then writes a
// different unit and restarts a daemon nothing had changed for. So what goes is decided by
// what a directory IS, not by one name:
//   - relative: it means whatever the working directory is;
//   - inside an agent CLI's state directory (claude's or codex's);
//   - temporary;
//   - a package runner's, there for one run (node_modules/.bin, npx's cache);
//   - a shell's own link to a node version (fnm): replaced by what it points at.
export function durablePath({ env = process.env, home = env.HOME || os.homedir(), execPath = process.execPath } = {}) {
  const clean = (d) => (d ? path.resolve(d) : '');
  const h = clean(home);
  const state = [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, path.join(h, '.codex')].map(clean).filter((d) => d && !inside(h, d));
  // What is under the home is never counted temporary: a scratch install's home is itself
  // under one of these, and keeps its own directories.
  const temp = ['/tmp', '/private/tmp', '/var/tmp', '/var/folders', '/private/var/folders', env.TMPDIR, env.XDG_RUNTIME_DIR]
    .map(clean).filter((d) => d && d !== path.sep);
  const passing = (d) => state.some((r) => inside(d, r))
    || (inside(d, h) && /^\.claude(-[^/]*)?(\/|$)/.test(path.relative(h, d)))
    || (!inside(d, h) && temp.some((r) => inside(d, r)))
    || /\/node_modules\/\.bin$|\/_npx\/|\/node-gyp-bin$/.test(d);
  const raw = String(env.PATH || '/usr/bin:/bin').split(path.delimiter).filter((d) => path.isAbsolute(d)).map(clean);
  const followed = (d) => {
    if (!/\/fnm_multishells\//.test(d)) return d;
    try { return fs.realpathSync(d); } catch { return ''; }
  };
  const kept = raw.map(followed).filter((d) => d && !passing(d));
  for (const tool of TOOLS) {
    if (kept.some((d) => runs(d, tool))) continue;
    const from = raw.find((d) => runs(d, tool));
    if (from) kept.push(followed(from) || from);
    else if (tool === 'node') kept.push(path.dirname(execPath));
  }
  return [...new Set(kept)].join(path.delimiter) || '/usr/bin:/bin';
}

// (RE)LOADING A LAUNCHD JOB. `launchctl bootout` returns before the job has gone, a daemon
// takes a moment to stop, and `bootstrap` is refused for as long as the old job is there. One
// try left the job unloaded and nothing listening. So: wait until it has gone, then try, and
// try again, all inside one limit. Returns '' when loaded, else why not.
export async function launchdLoad({ label, plist, limit = 15000, answers = null }) {
  const dom = `gui/${process.getuid()}`, job = `${dom}/${label}`;
  const loaded = () => spawnSync('launchctl', ['print', job], { stdio: 'ignore' }).status === 0;
  const end = Date.now() + limit;
  if (loaded()) {
    spawnSync('launchctl', ['bootout', job], { stdio: 'ignore' });
    while (loaded()) {
      if (Date.now() >= end) return 'launchctl bootout: the old job has not gone';
      await sleep(200);
    }
  }
  for (let wait = 500; ; wait = Math.min(wait * 2, 4000)) {
    const r = spawnSync('launchctl', ['bootstrap', dom, plist], { encoding: 'utf8' });
    if (r.status === 0) return '';
    // Refused because somebody else loaded it meanwhile (a hook's `ensure`) is not a failure.
    if (answers && loaded() && await answers()) return '';
    if (Date.now() + wait > end) return `launchctl bootstrap: ${String(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`}`;
    await sleep(wait);
  }
}
