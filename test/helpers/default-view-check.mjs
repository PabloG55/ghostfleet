#!/usr/bin/env node
// test/helpers/default-view-check.mjs — what somebody who has chosen nothing opens on, and the ways between the two apps:
// a real fleet-serve and the real client, in a real browser, at 390 and at 1280, in English and in Spanish.
//
//     node test/helpers/default-view-check.mjs                  # one "name <US> want <US> got" row per check
//     node test/helpers/default-view-check.mjs --source <dir>   # another checkout, server and client (how each row was seen red)
//     node test/helpers/default-view-check.mjs --shots <dir>    # a picture of each screen
//     node test/helpers/default-view-check.mjs --only 390-es    # one width in one language
//
// The machine is a throwaway: its own HOME, its own fleet folder, and stand-ins for the two commands that start and stop a
// session. The owner's choice is a file there (ui-mode), so "nothing was written" is read off the disk and not off the app.
//   A person with ghosts and nothing else has one project in the list all the same, the one the ghosts live in: it is
// registered by the first ghost, a moment after the first open. So "no projects" is asked again once that ghost is there.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request } from './serve-client.mjs';
import { serveUp, stopChild } from './serve-up.mjs';
import { launch, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const SOURCE = path.resolve(opt('--source') || ROOT), SHOTS = opt('--shots'), ONLY = opt('--only');
const US = '\x1f', rows = [];
const is = (n, want, got) => rows.push(n + US + JSON.stringify(want) + US + JSON.stringify(got));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-default-')));
reapTmux(tmp);
const RT = path.join(tmp, 'rt'), HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts');
const CFG = path.join(HOME, '.config/ghostfleet'), CHOICE = path.join(CFG, 'ui-mode');
const env = { ...process.env, HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '' };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN;
Object.assign(env, { GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl'),
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_MEMORY_ROOT: path.join(ROOT, 'test/fixtures/memory/linux-host') });

const choice = () => { try { return fs.readFileSync(CHOICE, 'utf8').trim(); } catch { return null; } };
// The machine as each part finds it: these projects, this choice, no ghosts.
const machine = ({ projects = [], chose = null }) => {
  fs.rmSync(GH, { recursive: true, force: true });
  fs.writeFileSync(path.join(CFG, 'projects'), projects.map(p => `${p}\t${tmp}/${p}\twork\n`).join(''));
  if (chose) fs.writeFileSync(CHOICE, `${chose}\n`); else fs.rmSync(CHOICE, { force: true });
};

let server, b;
try {
  fs.mkdirSync(CFG, { recursive: true }); fs.mkdirSync(path.join(HOME, '.claude/fleet'), { recursive: true });
  for (const p of ['acme-api', 'acme-web']) fs.mkdirSync(path.join(tmp, p));
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
  for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(SOURCE, d), path.join(RT, d), { recursive: true });
  fs.copyFileSync(path.join(SOURCE, 'install.sh'), path.join(RT, 'install.sh'));
  for (const cmd of ['fleet-companion', 'fleet-stop']) fs.writeFileSync(path.join(RT, 'bin', cmd), '#!/bin/sh\necho ok\n', { mode: 0o755 });

  let base = '', origin = '';
  const daemon = path.join(RT, 'bin/fleet-serve.mjs');
  await serveUp({ log: path.join(tmp, 'server.log'),
    configure: (port) => {
      base = `http://127.0.0.1:${port}`; origin = `http://localhost:${port}`;
      fs.rmSync(env.GHOSTFLEET_SERVE_CONFIG, { force: true });
      execFileSync(process.execPath, [daemon, 'init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', origin], { env, stdio: 'pipe' });
      const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG));
      c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
      fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
    },
    start: (_port, out) => (server = spawn(process.execPath, [daemon], { env, stdio: ['ignore', out, out] })),
    up: () => request(base, 'GET', '/healthz').then(r => r.status === 200, () => false) });
  const says = async () => { const j = (await request(base, 'GET', '/api/ui-mode', { headers: { host: origin.slice(7), origin } })).json; return [j?.mode ?? null, j?.chosen ?? null]; };

  // ── the server says which of the two it is, and a read writes nothing ──
  machine({ projects: ['acme-api'] });
  is('the server, nothing chosen: Ghosts, and that nobody chose it; asking wrote nothing', [['ghosts', false], null], [await says(), choice()]);
  for (const m of ['ghosts', 'ghostfleet']) { machine({ chose: m }); is(`the server, ${m} chosen: that one, and that it was chosen`, [m, true], await says()); }
  machine({}); fs.writeFileSync(CHOICE, 'something-else\n');
  is('the server, a choice it does not know: nobody has chosen', ['ghosts', false], await says());

  try { b = await launch({ width: 1280, height: 800, scale: 1, mobile: false }); }
  catch (e) { if (!/no chrome/i.test(String(e?.message))) throw e; rows.push(`#SKIP${US}the default view in a browser${US}no chrome`); }
  if (b) {
    await b.call('Network.enable'); await b.call('Network.setBypassServiceWorker', { bypass: true });
    const ev = (fn, ...a) => b.evaluate(fn, ...a);
    const until = async (fn, ms = 10000, ...a) => { const end = Date.now() + ms; for (;;) { const v = await ev(fn, ...a).catch(() => null); if (v || Date.now() > end) return v; await sleep(80); } };
    const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await sleep(500); const r = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };
    let script = null, n = 0;
    // A browser that has never been here: nothing kept, but the language.
    const open = async (lang, hash = '/') => {
      if (script) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
      ({ identifier: script } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `if (!sessionStorage.getItem('here')) { localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('here', '1'); localStorage.setItem('gfw.lang', ${JSON.stringify(lang)}); }` }));
      await ev(() => { try { sessionStorage.clear(); } catch {} return null; });
      await b.call('Page.navigate', { url: `${origin}/?n=${++n}#${hash}` });
      await until(() => !!document.querySelector('.app .main, .mode-opt'));
      await until(() => !document.querySelector('.app.ghosts-only') || /^#\/(ghosts|settings)/.test(location.hash), 3000);      // written a moment after it is drawn
    };
    const screen = () => ev(() => ({ app: document.querySelector('.app.ghosts-only') ? 'ghosts' : document.querySelector('.app .main') ? 'fleet' : 'no app',
      asked: document.querySelectorAll('.mode-opt').length > 0, at: location.hash.replace(/^#/, '').split('/')[1] || '' }));
    const drawn = (w) => until((x) => document.body.textContent.includes(x), 8000, w);
    // The way to the rest, where this width keeps the menu: the roster at a desk, the drawer on a phone.
    const menu = async (phone) => { if (phone) { await until(() => !!document.querySelector('.menu-btn')); await ev(() => { document.querySelector('.menu-btn')?.click(); return null; }); await sleep(450); } };
    const way = (phone) => ev((p) => {
      const x = document.querySelector(p ? '.side .to-fleet' : '.ghost-roster .to-fleet');
      const r = x?.getBoundingClientRect();
      if (!r || !r.width) return null;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), s = x.querySelector('.ellipsis');
      return { says: s.textContent, tall: r.height >= 44, reached: x.contains(hit), whole: s.scrollWidth <= s.clientWidth, low: r.top > innerHeight / 2 };
    }, phone);
    const settings = async () => { await ev(() => { location.hash = '#/settings'; return null; }); return until(() => { const g = [...document.querySelectorAll('[role=radio]')].filter(x => x.closest('.seg')); const o = g.map(x => [x.textContent.trim(), x.getAttribute('aria-checked') === 'true']); return o.length ? o : null; }); };
    const press = (sel) => ev((s) => { document.querySelector(s)?.click(); return null; }, sel);

    for (const [w, h] of [[390, 844], [1280, 800]]) {
      const phone = w < 900;
      await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: phone });
      for (const [lang, W] of [['en', en], ['es', es]]) {
        const at = `${w} ${lang} · `, pic = `${w}-${lang}`;
        if (ONLY && ONLY !== pic) continue;
        // ── somebody with projects, who has chosen nothing ──
        machine({ projects: ['acme-api', 'acme-web'] });
        await open(lang);
        await until(() => !!document.querySelector('.ghosts .ghost-roster, .mode-opt'));
        await drawn(W['ghosts.new']);
        const s = await screen();
        is(`${at}with projects and no choice: Ghosts, and no question`, ['ghosts', false, 'ghosts'], [s.app, s.asked, s.at]);
        await shot(`${pic}-first-open-with-projects`);
        await menu(phone);
        await until((p) => !!document.querySelector(p ? '.side .to-fleet' : '.ghost-roster .to-fleet'), 6000, phone);
        is(`${at}...at the foot of its menu, that the projects are here too: whole, in reach and a finger tall`,
           { says: W['mode.toFleet'], tall: true, reached: true, whole: true, low: true }, await way(phone));
        await shot(`${pic}-the-way-to-the-rest`);
        is(`${at}...and nothing is written until the person switches`, [null, ['ghosts', false]], [choice(), await says()]);

        await press(phone ? '.side .to-fleet' : '.ghost-roster .to-fleet');
        await until(() => !!document.querySelector('.app .main') && !document.querySelector('.app.ghosts-only'));
        const said = await until((x) => [...document.querySelectorAll('.toast')].some(t => t.textContent.includes(x)), 4000, W['mode.wayBack']);
        is(`${at}one press: the whole app, on its first page, saying that Settings leads back`, ['fleet', '', true], [(await screen()).app, (await screen()).at, !!said]);
        await until(() => document.body.textContent.includes('acme-api')); await shot(`${pic}-after-the-press`);
        is(`${at}...and it is that person's choice, on the machine`, ['ghostfleet', ['ghostfleet', true]], [choice(), await says()]);

        const both = await settings();
        is(`${at}Settings has both, by name, and which one is on`, [[W['mode.ghosts'], false], [W['mode.ghostfleet'], true]], both);
        await shot(`${pic}-settings`);
        await ev((x) => { [...document.querySelectorAll('.seg [role=radio]')].find(o => o.textContent.trim() === x)?.click(); return null; }, W['mode.ghosts']);
        await until(() => !!document.querySelector('.app.ghosts-only'));
        is(`${at}...and Settings leads back to only the ghosts`, ['ghosts', 'ghosts'], [(await screen()).app, choice()]);

        // ── who has chosen keeps it, on a browser that has never been here ──
        machine({ projects: ['acme-api', 'acme-web'], chose: 'ghostfleet' });
        await open(lang, '/p/acme-api');
        await sleep(600);
        const own = await screen();
        is(`${at}Ghostfleet chosen before: the whole app, at the address asked for, and the choice as it was`, ['fleet', false, 'p', 'ghostfleet'], [own.app, own.asked, own.at, choice()]);
        machine({ projects: ['acme-api', 'acme-web'], chose: 'ghosts' });
        await open(lang, '/p/acme-api');
        await until(() => location.hash.startsWith('#/ghosts'));
        const g = await screen();
        is(`${at}Ghosts chosen before: Ghosts, and the choice as it was`, ['ghosts', false, 'ghosts', 'ghosts'], [g.app, g.asked, g.at, choice()]);
        const inChat = () => until(() => /^#\/ghosts\/./.test(location.hash), 6000);
        await inChat();                                 // its own first ghost made, before the folder goes: one made after would be the next person's

        // ── somebody with nothing yet ──
        machine({});
        await open(lang);
        await drawn(W['ghosts.new']);
        const made = await (async () => { for (let i = 0; i < 100; i++) { if (/^ghosts\t/m.test(fs.readFileSync(path.join(CFG, 'projects'), 'utf8'))) return true; await sleep(100); } return false; })();
        const f = await screen();
        is(`${at}with no projects and no choice: Ghosts, no question, its first ghost made and its chat open, and nothing written`, ['ghosts', false, true, true, null], [f.app, f.asked, made, !!await inChat(), choice()]);
        await shot(`${pic}-first-open-with-none`);
        // Read again from the start, with the ghosts' own project in the list.
        await open(lang); await drawn(W['ghosts.new']);
        await menu(phone); await sleep(1200);
        is(`${at}...who has nothing over there is not sent there, the project the ghosts live in included`, null, await way(phone));
        await shot(`${pic}-menu-with-none`);
        is(`${at}...and Settings has the switch all the same`, [[W['mode.ghosts'], true], [W['mode.ghostfleet'], false]], await settings());
      }
    }
  }
} catch (e) {
  is('ran to the end', 'yes', String((e && e.stack) || e).split('\n').slice(0, 2).join(' ').slice(0, 300));
} finally {
  try { await b?.close(); } catch {}
  await stopChild(server);
  rmDir(tmp);
}
console.log(rows.join('\n'));
process.exit(0);
