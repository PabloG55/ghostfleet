#!/usr/bin/env node
// test/helpers/screen-chromium-probe.mjs — MEASURES, does not assert: which ways of pressing Enter
// reach a page in a Chromium window that is behind the person's window, on a real Windows desktop.
// Run by .github/workflows/screen-windows.yml; the table goes to the job's summary and its log.
//
// The stand-in chat page (screen-chat.html) is opened in a Chromium browser's app window and, when
// CHAT_ELECTRON names an electron.exe, in an Electron window too; the stand-in's -Cover window
// (screen-standin.ps1) is opened over it and keeps the foreground. screen-chromium-probe.ps1 then
// tries each way, and the page's own title says whether it sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const H = path.join(ROOT, 'test/helpers');
if (process.platform !== 'win32') { console.log('this probe runs on Windows only'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-probe-'));
const OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
const PAGE = path.join(H, 'screen-chat.html');
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(f, ms) { for (let t = 0; t < ms; t += 200) { if (f()) return true; await wait(200); } return f(); }
const PS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
const kill = (p) => { if (p?.pid) spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(p.pid)], { stdio: 'ignore' }); };

const targets = [];
const browser = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(f => fs.existsSync(f));
if (browser) {
  targets.push({ name: 'a Chromium browser\'s app window (--app)', start: () => spawn(browser, [`--app=${pathToFileURL(PAGE).href}`,
    `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--window-position=400,200', '--window-size=520,420'],
    { stdio: 'ignore' }) });
}
const electron = process.env.CHAT_ELECTRON;
if (electron && fs.existsSync(electron)) {
  targets.push({ name: 'an Electron window', start: () => spawn(electron, [path.join(H, 'screen-chat-electron.cjs')],
    { stdio: 'ignore', env: { ...process.env, CHAT_PAGE: PAGE, CHAT_X: '400', CHAT_Y: '200', CHAT_W: '520', CHAT_H: '420' } }) });
}

const lines = [`### Enter in a Chromium window behind the person's window`, ''];
if (!targets.length) lines.push('No Chromium browser and no Electron on this runner: nothing was measured.');
for (const t of targets) {
  let app = null, cover = null;
  try {
    app = t.start();
    await wait(4000);
    fs.rmSync(path.join(OUT, 'cover-ready.txt'), { force: true });
    cover = spawn('powershell.exe', [...PS, path.join(H, 'screen-standin.ps1'), '-Out', OUT, '-Cover'], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (!await until(() => fs.existsSync(path.join(OUT, 'cover-ready.txt')), 60000)) { lines.push(`**${t.name}**: the covering window did not open`, ''); continue; }
    await wait(800);
    const r = spawnSync('powershell.exe', [...PS, path.join(H, 'screen-chromium-probe.ps1'), '-Target', t.name], { encoding: 'utf8', timeout: 8 * 60000 });
    lines.push((r.stdout || '').trim() || `**${t.name}**: the probe printed nothing`);
    if (r.status !== 0 || r.error) lines.push('', `(the probe ended with ${r.error ? r.error.message : `exit ${r.status}`}: ${(r.stderr || '').trim().slice(-1500)})`);
    lines.push('');
  } finally {
    kill(cover);
    kill(app);
    await wait(1500);
  }
}
const md = lines.join('\n');
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); } catch {} }
process.exit(0);
