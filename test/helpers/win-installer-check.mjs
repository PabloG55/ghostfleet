#!/usr/bin/env node
// win-installer-check.mjs: the Windows installer (installer/windows/), as far as a Mac or a Linux
// box can take it. Rows for test/run.sh, `name\x1fwant\x1fgot`, or `#SKIP\x1fname\x1freason`;
// always the same number of rows, so a helper that died halfway is a red count, not a short list.
//
// The Windows half runs on Windows, in installer-windows.yml. What runs here is what does not need
// Windows to be wrong:
//   - pins.json: every download pinned to a version, a size and a SHA-256, from https addresses
//     that name the version; and nothing in the installer downloads by any other road;
//   - the Linux half (setup/linux), which runs inside the installer's Ubuntu: every file it edits,
//     against a temporary root (gf-root.sh) and a temporary home (gf-user.sh), each command's
//     check form before and after, and twice over to show it changes nothing the second time;
//   - the keepalive, with a stand-in fleet-serve: started, started again when it exits, one copy
//     at a time, and gone when fleet-serve is;
//   - the PowerShell and the .iss are ASCII (Windows PowerShell 5.1 reads a BOM-less file as the
//     ANSI code page, so a UTF-8 dash is three wrong characters, and one in a string is a parse
//     error), and the .iss ships every file setup needs;
//   - the engine against its pretend PC (installer/windows/test/engine-check.ps1), when pwsh is
//     installed, as it is on GitHub's runners.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const F = {
  pins: 'installer/windows/pins.json',
  iss: 'installer/windows/ghostfleet.iss',
  engine: 'installer/windows/setup/Engine.psm1',
  words: 'installer/windows/setup/Words.psm1',
  run: 'installer/windows/setup/Run.ps1',
  ui: 'installer/windows/setup/Ui.ps1',
  uninstall: 'installer/windows/setup/Uninstall.ps1',
  root: 'installer/windows/setup/linux/gf-root.sh',
  user: 'installer/windows/setup/linux/gf-user.sh',
  keepalive: 'installer/windows/setup/linux/keepalive',
  pairQr: 'installer/windows/setup/linux/pair-qr.mjs',
  engineCheck: 'installer/windows/test/engine-check.ps1',
  openLink: 'installer/windows/test/open-link-check.ps1',
  screens: 'installer/windows/test/screens.ps1',
  hidden: 'installer/windows/test/hidden-task-check.ps1',
  pinsCheck: 'installer/windows/test/pins-check.ps1',
};
const abs = (f) => path.join(ROOT, f);
const read = (f) => fs.readFileSync(abs(f), 'utf8');
const US = '\x1f';
const one = (s) => String(s).replace(/[\r\n\x1f]+/g, ' | ').trim();
const row = (name, want, got) => process.stdout.write(`${name}${US}${one(want)}${US}${one(got)}\n`);
const skipRow = (name, why) => process.stdout.write(`#SKIP${US}${name}${US}${why}\n`);
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// The run's own directory when test/run.sh hands one over, so a killed run leaves nothing behind.
const TMP = fs.mkdtempSync(path.join(process.argv[2] || os.tmpdir(), 'win-installer.'));
const sh = (script, args, env = {}) => spawnSync('bash', [abs(script), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const yes = (b, detail = '') => (b ? 'yes' : `no${detail ? `: ${detail}` : ''}`);

try {
  // ── the pins ─────────────────────────────────────────────────────────────────────────────────
  const pins = JSON.parse(read(F.pins));
  const names = pins.pins.map((p) => p.name).sort().join(',');
  row('pins.json: every download the installer makes is pinned', 'claude,node,tailscale,ubuntu,wsl', names);
  const problems = [];
  for (const p of [...pins.pins, ...pins.build]) {
    for (const k of ['name', 'title', 'version', 'file', 'from']) if (typeof p[k] !== 'string' || !p[k]) problems.push(`${p.name}: no ${k}`);
    if (!/^[0-9a-f]{64}$/.test(p.sha256 || '')) problems.push(`${p.name}: sha256 is not 64 hex`);
    if (!Number.isInteger(p.size) || p.size <= 0) problems.push(`${p.name}: size`);
    if (!String(p.file).includes(p.version)) problems.push(`${p.name}: file does not name ${p.version}`);
    if (!Array.isArray(p.urls) || !p.urls.length) problems.push(`${p.name}: no urls`);
    for (const u of p.urls || []) {
      if (!u.startsWith('https://')) problems.push(`${p.name}: ${u} is not https`);
      if (!u.includes(p.version)) problems.push(`${p.name}: ${u} does not name ${p.version}`);
    }
  }
  row('pins.json: each pin has a version, a size, a SHA-256 and https addresses naming the version', '', problems.join('; '));
  row('pins.json: Inno Setup, which builds the .exe in CI, is pinned too', 'yes', yes(pins.build.some((p) => p.name === 'innosetup')));

  // Nothing downloads by any road but Get-PinnedFile: one web request in the whole of setup, in the
  // real machine's Download, and that is called from one place.
  const ps = [F.engine, F.run, F.ui, F.uninstall].map((f) => [f, read(f)]);
  const roads = [];
  for (const [f, t] of ps) {
    for (const m of t.matchAll(/Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|bitsadmin|Net\.WebClient|DownloadFile|DownloadString|curl\.exe|wget/gi)) roads.push(`${path.basename(f)}: ${m[0]}`);
  }
  row('setup downloads nothing outside the pinned downloader', '', roads.join(', '));
  const eng = read(F.engine);
  // The health check (HttpOk) makes a request too, and reads its status and nothing else.
  const bodies = ps.reduce((n, [, t]) => n + (t.match(/GetResponseStream\(/g) || []).length, 0);
  row('one place in setup reads anything off the network: the real machine\'s Download', '1', bodies);
  row('and the Download is called from one place, Get-PinnedFile', '1', (eng.match(/\$Ctx\.Sys\.Download\b/g) || []).length);
  const linuxDl = [F.root, F.user, F.keepalive].flatMap((f) => read(f).split('\n').filter((l) => !/^\s*#/.test(l) && /\b(curl|wget)\s+-/.test(l)).map((l) => `${path.basename(f)}: ${l.trim()}`));
  row('the Linux half downloads nothing (apt is the one stated exception)', '', linuxDl.join('; '));

  // ── ASCII, and what the .exe carries ─────────────────────────────────────────────────────────
  const nonAscii = [];
  for (const f of [F.engine, F.words, F.run, F.ui, F.uninstall, F.iss, F.engineCheck, F.screens, F.hidden, F.pinsCheck, F.openLink]) {
    const b = fs.readFileSync(abs(f));
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) nonAscii.push(`${path.basename(f)}: BOM`);
    const i = b.findIndex((c) => c > 0x7e || (c < 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09));
    if (i >= 0) nonAscii.push(`${path.basename(f)}: byte ${b[i]} at ${i}`);
  }
  row('the PowerShell and the .iss are plain ASCII, as Windows PowerShell 5.1 reads them', '', nonAscii.join('; '));
  const uiCode = read(F.ui).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  row('Ui.ps1 makes no closures (a GetNewClosure block cannot see the window\'s functions)', '0', (uiCode.match(/GetNewClosure/g) || []).length);
  // The window's buttons are not run here (WinForms): that both go through Get-ReopenUrl is read.
  row('both "Open ghostfleet" buttons ask whether the code can still be used', '2 asking, 0 direct',
    `${(uiCode.match(/Open-PcPage [$(]/g) || []).length} asking, ${(uiCode.match(/Open-InBrowser[^\n]*(PcLink|OpenLink)/g) || []).length} direct`);
  const iss = read(F.iss);
  const shipped = [...iss.matchAll(/^Source:\s*"(?:\{#Payload\}\\)?(setup\\[^"]+|pins\.json)"/gm)].map((m) => m[1].replace(/\\/g, '/')).sort();
  const onDisk = ['pins.json', ...fs.readdirSync(abs('installer/windows/setup')).filter((n) => /\.(ps1|psm1)$/.test(n)).map((n) => `setup/${n}`),
    ...fs.readdirSync(abs('installer/windows/setup/linux')).map((n) => `setup/linux/${n}`)].sort();
  row('the .exe carries every file of setup/, and names none that is not there', onDisk.join(','), shipped.join(','));
  row('the .exe has ghostfleet\'s icon, the payload\'s icon.ico', '{#Payload}\\icon.ico', (iss.match(/^SetupIconFile=(.*?)\r?$/m) || [])[1] || 'none');
  const attr = spawnSync('git', ['-C', ROOT, 'check-attr', 'eol', '--', F.root, F.user, F.keepalive], { encoding: 'utf8' });
  if (attr.status === 0) row('.gitattributes keeps the Linux scripts LF on a Windows checkout', 'lf,lf,lf', attr.stdout.trim().split('\n').map((l) => l.split(': ').pop()).join(','));
  else skipRow('.gitattributes keeps the Linux scripts LF on a Windows checkout', `git not available on this checkout: ${one(attr.stderr).slice(0, 120)}`);
  for (const f of [F.root, F.user, F.keepalive]) {
    const r = spawnSync('bash', ['-n', abs(f)], { encoding: 'utf8' });
    row(`bash -n ${path.basename(f)}`, '0', `${r.status}${r.stderr ? ` ${r.stderr}` : ''}`);
  }

  // ── gf-root.sh, against a temporary root ─────────────────────────────────────────────────────
  const R = path.join(TMP, 'root');
  fs.mkdirSync(path.join(R, 'etc'), { recursive: true });
  const root = (...a) => sh(F.root, a, { GF_ROOT: R });
  const conf = path.join(R, 'etc/wsl-distribution.conf');
  fs.writeFileSync(conf, '[oobe]\ncommand = /usr/lib/wsl/wsl-setup\ndefaultUid = 1000\ndefaultName = Ubuntu-24.04\n\n[shortcut]\nicon = /usr/share/wslu/ubuntu.ico\n');
  row('gf-root oobe: the check sees the first-launch prompt on', '1', root('check', 'oobe').status);
  row('gf-root oobe: turned off', '0', root('oobe').status);
  const conf1 = fs.readFileSync(conf, 'utf8');
  row('gf-root oobe: the check sees it off', '0', root('check', 'oobe').status);
  root('oobe');
  row('gf-root oobe: a second run changes nothing', 'yes', yes(fs.readFileSync(conf, 'utf8') === conf1));
  row('gf-root oobe: only the command line changes', 'defaultUid = 1000 kept, command commented', `${conf1.includes('\ndefaultUid = 1000\n') ? 'defaultUid = 1000 kept' : 'defaultUid lost'}, ${/^# ghostfleet-setup: .*command = \/usr\/lib\/wsl\/wsl-setup$/m.test(conf1) ? 'command commented' : conf1}`);

  const wslconf = path.join(R, 'etc/wsl.conf');
  fs.writeFileSync(wslconf, '[boot]\nsystemd=true\n\n[user]\n# who opens a terminal\ndefault=root\n');
  row('gf-root wslconf: the check sees root as the default', '1', root('check', 'wslconf', 'pat').status);
  row('gf-root wslconf: set', '0', root('wslconf', 'pat').status);
  const w1 = fs.readFileSync(wslconf, 'utf8');
  row('gf-root wslconf: the default is the person, once', 'default=pat', w1.split('\n').filter((l) => l.startsWith('default=')).join(','));
  row('gf-root wslconf: systemd and the comment are kept', 'yes', yes(w1.includes('[boot]\nsystemd=true') && w1.includes('# who opens a terminal'), w1));
  row('gf-root wslconf: interop is on, in its own section', 'yes', yes(/\[interop\]\nenabled=true\nappendWindowsPath=true/.test(w1), w1));
  root('wslconf', 'pat');
  row('gf-root wslconf: a second run changes nothing', 'yes', yes(fs.readFileSync(wslconf, 'utf8') === w1));
  row('gf-root wslconf: a name that is not one is refused', '2', root('wslconf', 'Pat Doe').status);

  row('gf-root binfmt: the check sees it missing', '1', root('check', 'binfmt').status);
  root('binfmt');
  row('gf-root binfmt: WSL\'s own interop entry, as WSL registers it', ':WSLInterop:M::MZ::/init:PF\n', fs.readFileSync(path.join(R, 'etc/binfmt.d/WSLInterop.conf'), 'utf8'));
  row('gf-root binfmt: the check sees it', '0', root('check', 'binfmt').status);

  fs.writeFileSync(path.join(R, 'etc/passwd'), 'root:x:0:0::/root:/bin/bash\ndaemon:x:1:1::/usr/sbin:/usr/sbin/nologin\npat:x:1000:1000::/home/pat:/bin/bash\n');
  fs.mkdirSync(path.join(R, 'home/pat'), { recursive: true });
  row('gf-root user: an account that is there is found', '0', root('check', 'user', 'pat').status);
  row('gf-root user: one that is not, is not', '1', root('check', 'user', 'newbie').status);
  row('gf-root user: a system account by that name says so (exit 3), so Windows picks another', '3', root('check', 'user', 'daemon').status);

  const src = path.join(TMP, 'keepalive-src');
  fs.writeFileSync(src, '#!/bin/bash\r\necho hi\r\n');
  row('gf-root keepalive: the check sees it missing', '1', root('check', 'keepalive', src).status);
  root('keepalive', src);
  const ka = path.join(R, 'usr/local/lib/ghostfleet-windows/keepalive');
  row('gf-root keepalive: installed with no CR in it, executable', 'no CR, 755', `${fs.readFileSync(ka, 'utf8').includes('\r') ? 'CR' : 'no CR'}, ${(fs.statSync(ka).mode & 0o777).toString(8)}`);
  row('gf-root keepalive: the check matches a source that had CRs (or the step runs on every pass)', '0', root('check', 'keepalive', src).status);
  fs.writeFileSync(src, '#!/bin/bash\necho changed\n');
  row('gf-root keepalive: a changed source is seen', '1', root('check', 'keepalive', src).status);

  const shim = path.join(R, 'usr/local/bin/tailscale');
  row('gf-root tailscale-shim: the check sees it missing', '1', root('check', 'tailscale-shim').status);
  root('tailscale-shim');
  row('gf-root tailscale-shim: hands tailscale to Windows\' tailscale.exe', 'yes', yes(fs.readFileSync(shim, 'utf8').includes('exec "/mnt/c/Program Files/Tailscale/tailscale.exe" "$@"')));
  row('gf-root tailscale-shim: the check sees it', '0', root('check', 'tailscale-shim').status);
  row('gf-root remove: the check sees what to take out', '1', root('check', 'remove').status);
  root('remove');
  row('gf-root remove: the keepalive and the shim are gone', 'no,no', `${fs.existsSync(ka) ? 'yes' : 'no'},${fs.existsSync(shim) ? 'yes' : 'no'}`);
  row('gf-root remove: and what stays stays (wsl.conf, the binfmt entry)', 'yes', yes(fs.existsSync(wslconf) && fs.existsSync(path.join(R, 'etc/binfmt.d/WSLInterop.conf'))));
  fs.writeFileSync(shim, '#!/bin/sh\necho mine\n');
  root('tailscale-shim'); root('remove');
  row('gf-root: a tailscale command that is somebody else\'s is never written over or removed', '#!/bin/sh\necho mine\n', fs.readFileSync(shim, 'utf8'));

  // node, from a pinned tarball: a stand-in with the layout of nodejs.org's.
  if (has('sha256sum') && has('xz')) {
    const ver = '22.23.5';
    const nt = path.join(TMP, 'nodetar');
    fs.mkdirSync(path.join(nt, `node-v${ver}-linux-x64/bin`), { recursive: true });
    for (const b of ['node', 'npm', 'npx', 'corepack']) fs.writeFileSync(path.join(nt, `node-v${ver}-linux-x64/bin`, b), `#!/bin/sh\necho v${ver}\n`, { mode: 0o755 });
    const tar = path.join(TMP, `node-v${ver}-linux-x64.tar.xz`);
    spawnSync('tar', ['-cJf', tar, '-C', nt, `node-v${ver}-linux-x64`]);
    const sum = sha(fs.readFileSync(tar));
    row('gf-root node: a tarball that does not match its pin is refused', '2', root('node', tar, '0'.repeat(64), ver).status);
    row('gf-root node: and nothing is put on the PATH', 'no', fs.existsSync(path.join(R, 'usr/local/bin/node')) ? 'yes' : 'no');
    fs.mkdirSync(path.join(R, 'usr/local/bin'), { recursive: true });
    row('gf-root node: the pinned tarball is unpacked and linked', '0', root('node', tar, sum, ver).status);
    row('gf-root node: the check runs it and reads its version', '0', root('check', 'node', tar, sum, ver).status);
    row('gf-root node: another version is not this one', '1', root('check', 'node', tar, sum, '22.0.0').status);
  } else {
    for (const n of ['a tarball that does not match its pin is refused', 'and nothing is put on the PATH', 'the pinned tarball is unpacked and linked', 'the check runs it and reads its version', 'another version is not this one']) skipRow(`gf-root node: ${n}`, 'sha256sum or xz not installed');
  }

  // ── the shortcuts' icon: the payload's PNG behind an .ico header ────────────────────────────
  {
    const src = path.join(ROOT, 'web/icons/icon-192.png');
    const ico = path.join(TMP, 'icon.ico');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'installer/windows/png-to-ico.mjs'), src, ico], { encoding: 'utf8' });
    const b = r.status === 0 ? fs.readFileSync(ico) : Buffer.alloc(0);
    const png = fs.readFileSync(src);
    const got = b.length >= 22 ? [b.readUInt16LE(2), b.readUInt16LE(4), b[6], b[7], b.readUInt32LE(14) === png.length, b.readUInt32LE(18), b.subarray(22).equals(png)].join(' ') : `status ${r.status} ${r.stderr}`;
    row('png-to-ico: one icon entry, 192x192, its size and offset right, the PNG unchanged after it', '1 1 192 192 true 22 true', got);
    fs.writeFileSync(path.join(TMP, 'not.png'), 'GIF89a not a png at all');
    // The installed pins.json: setup's pins as they are, and an EMPTY build list, not none, since
    // the engine reads `build` under StrictMode and a missing key throws before the first step.
    const shippedPins = path.join(TMP, 'pins-shipped.json');
    const ps = spawnSync(process.execPath, [abs('installer/windows/pins-shipped.mjs'), abs(F.pins), shippedPins], { encoding: 'utf8' });
    let sp = {}; try { sp = JSON.parse(fs.readFileSync(shippedPins, 'utf8')); } catch {}
    const repoPins = JSON.parse(read(F.pins));
    row('pins-shipped: the installed pins.json has setup\'s pins unchanged and an empty build list',
      `${JSON.stringify(repoPins.pins)}/0`, `${JSON.stringify(sp.pins)}/${Array.isArray(sp.build) ? sp.build.length : `no build key (exit ${ps.status})`}`);
    fs.writeFileSync(path.join(TMP, 'no-pins.json'), JSON.stringify({ build: repoPins.build }));
    row('pins-shipped: a pins.json with no pins to ship is refused', '2', spawnSync(process.execPath, [abs('installer/windows/pins-shipped.mjs'), path.join(TMP, 'no-pins.json'), path.join(TMP, 'x.json')]).status);
    row('png-to-ico: a file that is not a PNG is refused', '2', spawnSync(process.execPath, [path.join(ROOT, 'installer/windows/png-to-ico.mjs'), path.join(TMP, 'not.png'), path.join(TMP, 'bad.ico')]).status);
  }

  // ── gf-user.sh, against a temporary home ─────────────────────────────────────────────────────
  const H = path.join(TMP, 'home');
  const FH = path.join(H, '.local/libexec/ghostfleet');
  fs.mkdirSync(path.join(H, '.local/bin'), { recursive: true });
  fs.mkdirSync(path.join(H, '.config/ghostfleet'), { recursive: true });
  // gf-user.sh sets a PATH of its own (/usr/local/bin:/usr/bin:/bin); jq may live elsewhere here.
  if (has('jq')) fs.symlinkSync(spawnSync('sh', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim(), path.join(H, '.local/bin/jq'));
  const user = (...a) => sh(F.user, a, { HOME: H });
  const cfg = path.join(H, '.config/ghostfleet/serve.json');
  row('gf-user serve-local: the check sees no config', '1', user('check', 'serve-local').status);
  fs.writeFileSync(cfg, JSON.stringify({ bind: '127.0.0.1', port: 8787, rp_id: 'pat-pc.example.ts.net', origins: ['https://pat-pc.example.ts.net'] }));
  row('gf-user serve-local: a config that is there is left alone (it may be the phone\'s)', '0', user('check', 'serve-local').status);
  row('gf-user serve-phone: the tailnet name and https 443 are seen as set', '0', user('check', 'serve-phone', 'pat-pc.example.ts.net', '443').status);
  row('gf-user serve-phone: on 8443 the origin carries the port, so it is not set yet', '1', user('check', 'serve-phone', 'pat-pc.example.ts.net', '8443').status);
  row('gf-user serve-phone: a name that is not a tailnet name is refused', '2', user('check', 'serve-phone', 'pat pc;rm', '443').status);
  row('gf-user enroll: a client id that is not one is refused', '2', user('enroll', 'a b').status);
  // The PC's own passkey, after Yes: only one for the tailnet address counts. The localhost one a
  // "Not now" run made does not sign the PC in there, so setup must still ask it to make one.
  const HP = ['pc', 'pat-pc.example.ts.net'];
  const hp = [
    ['a PC with a passkey for the tailnet address is enrolled', '0', [{ id: 'pc', revoked: false, creds: [{ id: 'k1', rp_id: 'localhost' }, { id: 'k2', rp_id: 'pat-pc.example.ts.net' }] }]],
    ['a PC with only its localhost passkey is not', '1', [{ id: 'pc', revoked: false, creds: [{ id: 'k1', rp_id: 'localhost' }] }]],
    ['a revoked PC is not', '1', [{ id: 'pc', revoked: true, creds: [{ id: 'k2', rp_id: 'pat-pc.example.ts.net' }] }]],
    ['the phone\'s passkey is not the PC\'s', '1', [{ id: 'phone', revoked: false, creds: [{ id: 'k3', rp_id: 'pat-pc.example.ts.net' }] }]],
  ];
  if (has('jq')) {
    const keep = fs.readFileSync(cfg, 'utf8');
    for (const [name, want, clients] of hp) {
      fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(keep), clients }));
      row(`gf-user has-passkey: ${name}`, want, user('has-passkey', ...HP).status);
    }
    fs.writeFileSync(cfg, keep);
  } else for (const [name] of hp) skipRow(`gf-user has-passkey: ${name}`, 'jq not installed');
  row('gf-user has-passkey: with no config at all, no', '1', sh(F.user, ['has-passkey', ...HP], { HOME: path.join(TMP, 'no-home-yet') }).status);

  // The phone's pairing QR on the Done screen. pair-qr.mjs must give the payload fleet-serve's own
  // pairLink() gives for this config, and its rows must READ BACK as that link in jsQR, a decoder
  // that shares no code with lib/qr.mjs: a QR that only agrees with its own encoder proves nothing.
  {
    const { pairLink } = await import(path.join(ROOT, 'lib/pair-qr.mjs'));
    const want = pairLink({ kind: 'tailnet', url: 'https://pat-pc.example.ts.net' }, 'K7QX2-M9PLR');
    const qr = (conf, code = 'K7QX2-M9PLR') => {
      const r = spawnSync(process.execPath, [abs(F.pairQr), abs('lib'), conf, code], { encoding: 'utf8' });
      let j = {}; try { j = JSON.parse(r.stdout); } catch {}
      return { status: r.status, j };
    };
    const local = path.join(TMP, 'serve-local.json');
    fs.writeFileSync(local, JSON.stringify({ bind: '127.0.0.1', port: 8787, rp_id: 'localhost', origins: ['http://localhost:8787'] }));
    const got = qr(cfg);
    row('pair-qr.mjs: the link is fleet-serve\'s pairLink() for its own address and the code', want, got.j.link);
    let jsQR = null;
    try { jsQR = createRequire(import.meta.url)('jsqr'); } catch {}
    if (jsQR && Array.isArray(got.j.rows)) {
      const q = got.j.quiet, s = 4, n = (got.j.rows.length + 2 * q) * s, px = new Uint8ClampedArray(n * n * 4);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const v = got.j.rows[Math.floor(y / s) - q]?.[Math.floor(x / s) - q] === '1' ? 0 : 255;
        px.set([v, v, v, 255], (y * n + x) * 4);
      }
      row('pair-qr.mjs: its rows, drawn with their quiet zone, read back as that link (jsQR)', want, jsQR(px, n, n)?.data ?? 'nothing read');
    } else skipRow('pair-qr.mjs: its rows, drawn with their quiet zone, read back as that link (jsQR)', jsQR ? 'no rows' : 'jsqr not installed (npm ci)');
    // jsQR reads a mirrored QR as readily as a straight one, so the decode above cannot see the
    // rows transposed: compare them with the matrix fleet-serve's own encoder makes of the link.
    const { qrMatrix } = await import(path.join(ROOT, 'lib/qr.mjs'));
    const same = JSON.stringify(qrMatrix(want).map((r) => r.map((d) => (d ? '1' : '0')).join(''))) === JSON.stringify(got.j.rows);
    row('pair-qr.mjs: its rows are qrMatrix() of that link, the right way round', 'yes', yes(same));
    const linkFor = (url) => {
      const r = spawnSync(process.execPath, [abs(F.pairQr), abs('lib'), local, 'K7QX2-M9PLR', url], { encoding: 'utf8' });
      return r.stdout.trim() || `${r.status} ${r.stderr}`;
    };
    const atLocal = JSON.stringify({ link: pairLink({ url: 'http://localhost:8787' }, 'K7QX2-M9PLR') });
    row('pair-qr.mjs with an address: pairLink() for it and the code, and no rows', atLocal, linkFor('http://localhost:8787'));
    const none = qr(local);
    row('pair-qr.mjs: no https name a phone can open: no QR, and fleet-serve\'s reason', '3/name', `${none.status}/${none.j.missing}`);
    row('pair-qr.mjs: not a one-time code: refused', '2', qr(cfg, 'K7QX2;rm').status);
    // Through gf-user.sh, as the engine runs it: on the installed runtime's lib/ and serve.json.
    // gf-user.sh sets its own PATH, so node is linked where that PATH looks.
    const err = (r) => `${r.status} ${String(r.stderr).split(':')[0]}`;
    row('gf-user pair-qr: a runtime with no lib/pair-qr.mjs says so', '2 gf-user', err(user('pair-qr', 'K7QX2-M9PLR')));
    fs.mkdirSync(path.join(FH, 'lib'), { recursive: true });
    for (const f of ['pair-qr.mjs', 'qr.mjs']) fs.copyFileSync(abs(`lib/${f}`), path.join(FH, 'lib', f));
    const node = path.join(H, '.local/bin/node');
    fs.symlinkSync(process.execPath, node);
    const via = user('pair-qr', 'K7QX2-M9PLR');
    let link = ''; try { link = JSON.parse(via.stdout).link; } catch { link = `${via.status} ${via.stderr}`; }
    row('gf-user pair-qr: runs pair-qr.mjs on the installed runtime and fleet-serve\'s config', want, link);
    row('gf-user pair-qr: a code that is not one is refused before node runs', '2 gf-user', err(user('pair-qr', 'K7QX2;rm')));
    const pl = user('pair-link', 'K7QX2-M9PLR', 'http://localhost:8787');
    row('gf-user pair-link: the installed runtime\'s pairLink() for the address setup names', atLocal, pl.stdout.trim() || `${pl.status} ${pl.stderr}`);
    const bad = user('pair-link', 'K7QX2;rm', 'http://localhost:8787');
    row('gf-user pair-link: a code that is not one is refused, and not quoted back', '2 false', `${bad.status} ${String(bad.stderr).includes('K7QX2')}`);
    row('gf-user pair-link: an address that is not one is refused', '2 gf-user', err(user('pair-link', 'K7QX2-M9PLR', 'http://localhost:8787/#x y')));
    fs.unlinkSync(node);
  }

  if (has('jq')) {
    // The uninstall: a runtime, its commands, two Claude Code profiles wired to it, and things that
    // are not its own beside each.
    fs.mkdirSync(path.join(FH, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(FH, 'skill'), { recursive: true });
    fs.writeFileSync(path.join(FH, 'bin/fleet-mod'), `#!/bin/sh\necho "$@" > "${TMP}/fleet-mod-called"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(FH, 'bin/ghostfleet'), '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(path.join(FH, 'bin/ghostfleet'), path.join(H, '.local/bin/ghostfleet'));
    fs.writeFileSync(path.join(TMP, 'other-tool'), '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(path.join(TMP, 'other-tool'), path.join(H, '.local/bin/other-tool'));
    const wired = (extra) => ({
      model: 'opus', permissions: { allow: ['Bash(ls:*)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${FH}/hooks/guard.sh` }, { type: 'command', command: '/usr/local/bin/my-own-hook' }] }],
        Stop: [{ hooks: [{ type: 'command', command: `${FH}/hooks/stop.sh` }] }],
        ...extra,
      },
    });
    for (const d of ['.claude', '.claude-work']) {
      fs.mkdirSync(path.join(H, d, 'skills'), { recursive: true });
      fs.symlinkSync(path.join(FH, 'skill'), path.join(H, d, 'skills/ghostfleet-orchestrate'));
    }
    fs.writeFileSync(path.join(H, '.claude/settings.json'), JSON.stringify(wired({}), null, 2));
    fs.writeFileSync(path.join(H, '.claude-work/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `${FH}/hooks/stop.sh` }] }] } }));
    fs.mkdirSync(path.join(H, '.local/state/ghostfleet-windows'), { recursive: true });
    row('gf-user remove: the check sees ghostfleet installed', '1', user('check', 'remove').status);
    const rm = user('remove');
    row('gf-user remove: runs', '0', `${rm.status}${rm.stderr ? ` ${rm.stderr}` : ''}`);
    const s1 = JSON.parse(fs.readFileSync(path.join(H, '.claude/settings.json'), 'utf8'));
    row('gf-user remove: ghostfleet\'s hooks leave Claude Code, the person\'s own stay', JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/my-own-hook' }] }] }), JSON.stringify(s1.hooks));
    row('gf-user remove: everything else in settings.json is as it was', 'opus Bash(ls:*)', `${s1.model} ${s1.permissions.allow.join(',')}`);
    row('gf-user remove: a second profile is unwired too, and an empty hooks block goes', 'no hooks', 'hooks' in JSON.parse(fs.readFileSync(path.join(H, '.claude-work/settings.json'), 'utf8')) ? 'hooks left' : 'no hooks');
    row('gf-user remove: a copy of each settings.json is kept first', '2', fs.readdirSync(path.join(H, '.claude')).filter((n) => n.startsWith('settings.json.bak.')).length + fs.readdirSync(path.join(H, '.claude-work')).filter((n) => n.startsWith('settings.json.bak.')).length);
    row('gf-user remove: the skill link into the runtime is gone', 'gone', fs.lstatSync(path.join(H, '.claude/skills/ghostfleet-orchestrate'), { throwIfNoEntry: false }) ? 'still there' : 'gone');
    row('gf-user remove: the Claude Code mod was taken out while the runtime was there', 'uninstall', fs.existsSync(path.join(TMP, 'fleet-mod-called')) ? fs.readFileSync(path.join(TMP, 'fleet-mod-called'), 'utf8').trim() : 'not called');
    row('gf-user remove: its commands go, a command that points elsewhere stays', 'ghostfleet gone, other-tool kept', `${fs.lstatSync(path.join(H, '.local/bin/ghostfleet'), { throwIfNoEntry: false }) ? 'ghostfleet kept' : 'ghostfleet gone'}, ${fs.lstatSync(path.join(H, '.local/bin/other-tool'), { throwIfNoEntry: false }) ? 'other-tool kept' : 'other-tool gone'}`);
    row('gf-user remove: the runtime and setup\'s state go; fleet-serve\'s config stays', 'gone, gone, kept', `${fs.existsSync(FH) ? 'kept' : 'gone'}, ${fs.existsSync(path.join(H, '.local/state/ghostfleet-windows')) ? 'kept' : 'gone'}, ${fs.existsSync(cfg) ? 'kept' : 'gone'}`);
    row('gf-user remove: the check sees it done', '0', user('check', 'remove').status);
  } else {
    for (const n of ['the check sees ghostfleet installed', 'runs', 'ghostfleet\'s hooks leave Claude Code, the person\'s own stay', 'everything else in settings.json is as it was', 'a second profile is unwired too, and an empty hooks block goes', 'a copy of each settings.json is kept first', 'the skill link into the runtime is gone', 'the Claude Code mod was taken out while the runtime was there', 'its commands go, a command that points elsewhere stays', 'the runtime and setup\'s state go; fleet-serve\'s config stays', 'the check sees it done']) skipRow(`gf-user remove: ${n}`, 'jq not installed');
  }

  // ── the keepalive, with a stand-in fleet-serve ───────────────────────────────────────────────
  const KA_ROWS = ['starts fleet-serve and records its pid', 'a second copy leaves at once', 'and says why, in the log', 'fleet-serve started again after it exits', 'the log says when and why', 'with no fleet-serve installed, it leaves (so the distro can stop)'];
  if (has('flock') && process.platform === 'linux') {
    const KH = path.join(TMP, 'kahome');
    const st = path.join(KH, '.local/state/ghostfleet-windows');
    fs.mkdirSync(path.join(KH, '.local/bin'), { recursive: true });
    fs.writeFileSync(path.join(KH, '.local/bin/fleet-serve'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    const env = { ...process.env, HOME: KH };
    const k1 = spawn('bash', [abs(F.keepalive)], { env, stdio: 'ignore' });
    const until = async (f, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return f(); };
    const pidOf = () => { try { return fs.readFileSync(path.join(st, 'fleet-serve.pid'), 'utf8').trim(); } catch { return ''; } };
    const alive = (p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } };
    const p1 = await until(pidOf);
    row(`keepalive: ${KA_ROWS[0]}`, 'yes', yes(p1 && alive(p1), `pid file '${p1}'`));
    const k2 = spawnSync('bash', [abs(F.keepalive)], { env, encoding: 'utf8', timeout: 5000 });
    row(`keepalive: ${KA_ROWS[1]}`, '0', k2.status);
    const logf = path.join(st, 'fleet-serve.log');
    const logText = () => { try { return fs.readFileSync(logf, 'utf8'); } catch { return ''; } };
    row(`keepalive: ${KA_ROWS[2]}`, 'yes', yes(logText().includes('already running, leaving')));
    if (p1) process.kill(Number(p1), 'SIGTERM');
    const p2 = await until(() => { const p = pidOf(); return p && p !== p1 ? p : ''; }, 9000);
    row(`keepalive: ${KA_ROWS[3]}`, 'yes', yes(p2 && alive(p2), `pid file '${pidOf()}'`));
    row(`keepalive: ${KA_ROWS[4]}`, 'yes', yes(/fleet-serve exited 143 after \d+s; starting it again in 4s/.test(logText()), logText()));
    try { process.kill(k1.pid, 'SIGTERM'); } catch { /* gone */ }
    if (p2) try { process.kill(Number(p2), 'SIGTERM'); } catch { /* gone */ }
    // Uninstalled: a fresh home with nothing in it.
    const KH2 = path.join(TMP, 'kahome2');
    fs.mkdirSync(KH2, { recursive: true });
    const k3 = spawnSync('bash', [abs(F.keepalive)], { env: { ...process.env, HOME: KH2 }, encoding: 'utf8', timeout: 5000 });
    let l3 = ''; try { l3 = fs.readFileSync(path.join(KH2, '.local/state/ghostfleet-windows/fleet-serve.log'), 'utf8'); } catch { /* none */ }
    row(`keepalive: ${KA_ROWS[5]}`, '0 leaving', `${k3.status} ${l3.includes('no fleet-serve at') ? 'leaving' : l3}`);
  } else {
    for (const n of KA_ROWS) skipRow(`keepalive: ${n}`, process.platform === 'linux' ? 'flock not installed' : 'flock not installed (it runs in Ubuntu, and macOS has none)');
  }

  // ── the engine, against its pretend PC ───────────────────────────────────────────────────────
  if (has('pwsh')) {
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', abs(F.engineCheck)], { encoding: 'utf8', timeout: 300000 });
    const rows = r.stdout.split('\n').filter(Boolean).map((l) => l.split(US));
    const failed = rows.filter((x) => x[1] !== x[2]).map((x) => `${x[0]} (want ${x[1]}, got ${x[2]})`);
    row('engine-check: it ran to the end and printed its rows', 'yes', yes(r.status === 0 && rows.length >= 140 && !rows.some((x) => x[0] === 'engine-check ran to the end'), `exit ${r.status}, ${rows.length} rows ${r.stderr.slice(0, 400)}`));
    row('engine-check: every row passes (fresh PC, restart, resume, rerun, repair, tampered download, the three phone answers, uninstall)', '0 failed', `${failed.length} failed${failed.length ? `: ${failed.slice(0, 5).join('; ')}` : ''}`);
  } else {
    skipRow('engine-check: it ran to the end and printed its rows', 'pwsh not installed');
    skipRow('engine-check: every row passes (fresh PC, restart, resume, rerun, repair, tampered download, the three phone answers, uninstall)', 'pwsh not installed');
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
