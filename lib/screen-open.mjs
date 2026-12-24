// lib/screen-open.mjs — an address opened in the owner's own browser, in a window of the ghost's own.
//
// WHY A TOOL OF ITS OWN. A browser's address bar offers no Enter to accessibility, so a ghost that
// typed an address there had to ask for the person's keyboard, for that and for nothing else; and it
// typed it over a tab of the window the person was using. The browser's own command does neither:
// `--profile-directory=<folder> --new-window <address>` goes to the browser that is already running
// (it hands the command line over and exits) and opens a window in that profile.
//
// WHAT IS READ OF A PROFILE is its name, its folder and the domain of its account, out of the one file
// that lists them (`Local State`, profile.info_cache). Never a cookie, a password, the history or a
// whole address: a profile named after an email is said by its domain.
//
// Which profile is the person's to say. One profile is used as it is; with more, the ghost is given the
// list to ask them once, and the answer is kept beside its looks (<ghost dir>/.screen/browser.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnChild, execFileSync } from 'node:child_process';

// Chrome and Brave, the two this was measured on. `app` is also the name the windows list says.
export const BROWSERS = [
  { key: 'chrome', name: 'Chrome', app: 'Google Chrome', data: 'Google/Chrome' },
  { key: 'brave', name: 'Brave', app: 'Brave Browser', data: 'BraveSoftware/Brave-Browser' },
];
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const domainOf = (mail) => { const m = /@([a-z0-9.-]+\.[a-z]{2,})\s*$/i.exec(String(mail ?? '')); return m ? m[1].toLowerCase() : ''; };
// No email whole, wherever it was written: "sam@acme.example" is said as "acme.example".
const noMail = (s) => clean(s, 200).replace(/[^\s@()<>"]+@([a-z0-9.-]+)/gi, '$1').slice(0, 60);

export function profileWords(p) { return `${p.name} profile "${p.profile}"${p.domain ? ` (${p.domain})` : ''}`; }

export class Opener {
  constructor({ home = os.homedir(), keep = null, apps = ['/Applications', path.join(home, 'Applications')], spawn = spawnChild, run = execFileSync, alive = null } = {}) {
    this.home = home; this.keep = keep; this.apps = apps; this.spawn = spawn; this.run = run; this.alive = alive;
  }
  appPath(b) { return this.apps.map(d => path.join(d, `${b.app}.app`)).find(p => fs.existsSync(p)) || null; }
  dataDir(b) { return path.join(this.home, 'Library', 'Application Support', b.data); }
  profiles() {
    const out = [];
    for (const b of BROWSERS) {
      const app = this.appPath(b);
      if (!app) continue;
      let cache = {};
      try { cache = JSON.parse(fs.readFileSync(path.join(this.dataDir(b), 'Local State'), 'utf8'))?.profile?.info_cache || {}; } catch {}
      for (const [dir, p] of Object.entries(cache)) {
        // A folder's name goes on a command line, so only one the browser itself would have made.
        if (!/^(Default|Profile \d{1,4})$/.test(dir) || !p || typeof p !== 'object') continue;
        out.push({ browser: b.key, name: b.name, app: b.app, path: app, dir, profile: noMail(p.name) || dir, domain: domainOf(p.user_name) });
      }
    }
    return out;
  }
  kept() { try { const k = JSON.parse(fs.readFileSync(this.keep, 'utf8')); return k && typeof k === 'object' ? k : null; } catch { return null; } }
  remember(p) {
    if (!this.keep) return;
    try { fs.mkdirSync(path.dirname(this.keep), { recursive: true }); fs.writeFileSync(this.keep, `${JSON.stringify({ browser: p.browser, dir: p.dir })}\n`); } catch {}
  }
  // One profile, or the words that say why not: { one } or { text }.
  choose({ browser = '', profile = '' } = {}) {
    const all = this.profiles();
    if (!all.length) return { text: 'neither Chrome nor Brave is set up on this Mac, and those are the browsers this can open. Tell the owner in one line' };
    const list = (ps) => ps.map(p => `- ${profileWords(p)}, folder "${p.dir}"`).join('\n');
    const b = fold(browser), q = fold(profile);
    let left = b ? all.filter(p => fold(p.name) === b || fold(p.app) === b) : all;
    if (b && !left.length) return { text: `there is no such browser here. These are:\n${list(all)}` };
    if (q) {
      const exact = left.filter(p => [p.profile, p.dir].some(x => fold(x) === q));
      const hit = exact.length ? exact : left.filter(p => p.domain && p.domain === q);
      if (!hit.length) return { text: `no profile is called that. These are:\n${list(left)}` };
      left = hit;
    }
    if (left.length > 1 && !b && !q) {
      const k = this.kept();
      const was = k && left.find(p => p.browser === k.browser && p.dir === k.dir);
      if (was) return { one: was };
    }
    if (left.length === 1) return { one: left[0] };
    return { text: `more than one browser profile could be meant, and nothing was opened:\n${list(left)}\nAsk the person once which one, in one line, and end your turn. Then call open again with browser and profile (its name, or its folder if two share a name): it is kept for next time. Never choose for them` };
  }
  // The running browser's pid, from the lock it keeps on its own folder, and only if that pid is it.
  running(p) {
    if (this.alive) return this.alive(p);
    try {
      const b = BROWSERS.find(x => x.key === p.browser);
      const pid = Number(/-(\d+)$/.exec(fs.readlinkSync(path.join(this.dataDir(b), 'SingletonLock')))?.[1] || 0);
      const is = pid && String(this.run('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 5000 })).trim();
      return is && is.startsWith(`${p.path}/`) ? pid : 0;
    } catch { return 0; }
  }
  // The command, whole: an argument list and never a shell, with the address last and already an http
  // or https URL (Screen.open), so it can be neither a switch nor a file.
  command(p, url) {
    const args = [`--profile-directory=${p.dir}`, '--new-window', url];
    return this.running(p) ? { file: path.join(p.path, 'Contents', 'MacOS', p.app), args }
      : { file: '/usr/bin/open', args: ['-g', '-a', p.path, '--args', ...args] };
  }
  start(p, url) {
    const { file, args } = this.command(p, url);
    // The browser needs who and where it is, and nothing else of the ghost's session.
    const env = Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
    return new Promise((resolve) => {
      let c;
      try { c = this.spawn(file, args, { stdio: 'ignore', detached: true, env }); } catch (e) { return resolve(e.message); }
      c.once('error', e => resolve(e.message));
      c.once('spawn', () => { c.unref(); resolve(null); });
    });
  }
}
