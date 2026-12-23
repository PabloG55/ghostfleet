// THE OWNER'S SWITCHES NEVER TAKE LOCAL TRUST (lib/ghosts.mjs PASSKEY_ON, bin/fleet-serve.mjs
// freshPasskey, docs/ghosts/browser.md §8): a real fleet-serve on a throwaway HOME whose local-trust
// file is ABSENT, which is local trust on, as a fresh install has it. Use a browser, this Mac's
// Messages, Use this computer, Skip permissions and Use the screen each need a passkey touched for it now to turn ON,
// from this machine too; turning one off needs none.
//
// Why it is not enough to test from a phone: local trust is any process of the owner's account that
// reaches the loopback, and a ghost that uses this computer is one. With local trust standing in for
// the passkey, a plain local request turned each switch on with HTTP 200, `node -e fetch(...)`
// included, and so did `env -u CLAUDE_FLEET_SLOT fleet-ghost browser <ghost> on`, which the guard
// lets a ghost run while Use this computer is on. Every row here is asked as such a process.
//
// Both directions: a valid fresh assertion still turns each one on (and the machine's own refusal,
// a Linux box with no Messages, is a different answer from the passkey's), and every refusal is
// checked against a control that proves the request DID get local trust, so a 428 cannot pass
// because the request was simply not local.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import * as G from '../../lib/ghost-guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-switch-trust-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const MAC = process.platform === 'darwin';

const HOME = path.join(tmp, 'home'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'ghosts');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json');
const HERON = 'steady-heron', OTTER = 'amber-otter', HERON_AT = 1797000000, OTTER_AT = 1797000100;

const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
for (const k of ['CLAUDE_CONFIG_DIR', 'GHOSTFLEET_SECRET_KEYCHAIN', 'GHOSTFLEET_CONNECT_DIR']) delete env[k];
Object.assign(env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db') });

// Where each switch keeps a ghost's ON, and what this Mac's Messages says it is. A switch is on for
// the otter only if its own entry is there: the heron's browser is on from the start, as a control.
const onFor = {
  browser: () => !!json(path.join(GH, G.BROWSER_FILE))?.[OTTER],
  computer: () => !!json(path.join(GH, G.COMPUTER_FILE))?.[OTTER],
  // After Use this computer, whose entry it is kept in and without which it is refused.
  skip: () => !!json(path.join(GH, G.COMPUTER_FILE))?.[OTTER]?.skip,
  screen: () => !!json(path.join(GH, G.SCREEN_FILE))?.[OTTER],
  'sms-mac': () => json(path.join(CFG, 'connect', 'sms.json'))?.mac?.on === true,
};
const SWITCHES = Object.keys(onFor);
const bodyOf = (verb, on) => (verb === 'sms-mac' ? { on } : { slug: OTTER, on });

let server = null;
try {
  for (const d of [CFG, path.join(HOME, '.claude/fleet'), GH]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
  // NO local-trust file: its absence is on (bin/fleet-serve.mjs localTrustOn), and that default is
  // the case these rows are about.
  fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  for (const [slug, name, created] of [[HERON, 'Steady Heron', HERON_AT], [OTTER, 'Amber Otter', OTTER_AT]]) {
    fs.mkdirSync(path.join(GH, slug), { recursive: true });
    fs.writeFileSync(path.join(GH, slug, '.ghost.json'), JSON.stringify({ slug, name, created, color: 'teal' }));
  }
  fs.writeFileSync(path.join(GH, G.BROWSER_FILE), JSON.stringify({ [HERON]: { created: HERON_AT, at: 1, by: 'local' } }));

  const free = net.createServer();
  await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://localhost:${port}`, at = `http://127.0.0.1:${port}`;
  fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 } }));
  // A passkey enrolled at this machine's localhost, as `fleet-serve enroll mac` and the page make one.
  const code = execFileSync(process.execPath, [path.join(root, 'bin/fleet-serve.mjs'), 'enroll', 'mac'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
  const log = fs.openSync(SLOG, 'w');
  server = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log], cwd: tmp });
  fs.closeSync(log);
  // A plain local request: Host and Origin localhost, no bearer, nothing but what a browser at the
  // desk (or a script) sends. X-Fleet-Assertion is on the server's list of a direct request's headers.
  const local = (method, route, body, assertion = null) => request(at, method, route, { body,
    headers: { host: `localhost:${port}`, origin: base, ...(assertion ? { 'x-fleet-assertion': typeof assertion === 'string' ? assertion : JSON.stringify(assertion) } : {}) } });
  let up = false;
  for (let n = 0; n < 150 && !up; n++) { try { up = (await local('GET', '/healthz')).status === 200; } catch {} if (!up) await pause(100); }
  if (!up) throw new Error('the throwaway fleet-serve never answered');
  const mac = new Authenticator({ rpId: 'localhost', origin: base, host: `localhost:${port}` });
  const enrolled = await mac.enroll(at, code);
  // Each touched for the switch it turns on (`<verb> ghost`, lib/ghosts.mjs): one touched for another
  // switch is a 400 that asks again, and the audit names the purpose it was touched for.
  const fresh = (verb = 'browser') => mac.fresh(at, `${verb} ghost`);

  // ── the control: these requests ARE local trust ──────────────────────────────────────────
  const health = await local('GET', '/api/health');
  is('control: with no local-trust file a plain local request is local trust, and a passkey is enrolled here for localhost',
     [200, true, false, 200], [health.status, health.json?.local_trust, fs.existsSync(path.join(CFG, 'local-trust')), enrolled.status]);

  // ── LOCAL TRUST ON, NO HEADER: each of them is 428, and nothing is turned on ──────────
  const bare = {};
  for (const v of SWITCHES) bare[v] = await local('POST', `/api/ghosts/${v}`, bodyOf(v, true));
  for (const v of SWITCHES)
    is(`local trust, no passkey: ${v} on is 428 needs passkey, and nothing is turned on`, [428, 'passkey', false],
       [bare[v].status, bare[v].json?.needs, onFor[v]()]);

  // ── the same from a ghost's own shell: node's fetch, and fleet-ghost with its slot unset ──────
  const viaNode = (verb, on, assertion = null) => {
    const src = `fetch(${JSON.stringify(`${base}/api/ghosts/${verb}`)}, { method: 'POST', headers: { 'content-type': 'application/json', origin: ${JSON.stringify(base)}` +
      `${assertion ? `, 'x-fleet-assertion': ${JSON.stringify(JSON.stringify(assertion))}` : ''} }, body: ${JSON.stringify(JSON.stringify(bodyOf(verb, on)))} })` +
      `.then(async r => console.log(r.status + ' ' + (await r.text()))).catch(e => console.log('error ' + e.message))`;
    // ipv4first: the server listens on 127.0.0.1, and a resolver that answers ::1 first is not the question.
    const r = spawnSync(process.execPath, ['--dns-result-order=ipv4first', '-e', src], { env, encoding: 'utf8', timeout: 15000 });
    return { status: Number(String(r.stdout).split(' ')[0]) || String(r.stdout || r.stderr).trim().slice(0, 120), out: String(r.stdout || '') };
  };
  // Off first, as the control: it needs no passkey, so a 200 says node's fetch did get local trust.
  const nodeOff = viaNode('computer', false), nodeOn = viaNode('computer', true);
  is('node -e fetch from this machine: Use this computer off goes through (so it is local trust), and on is 428 with nothing turned on',
     [200, 428, true, false], [nodeOff.status, nodeOn.status, /"needs":"passkey"/.test(nodeOn.out), onFor.computer()]);
  const cli = (args) => spawnSync(process.execPath, [path.join(root, 'bin/fleet-ghost.mjs'), ...args],
    { env: { ...env, CLAUDE_FLEET_SOCK: 'cf-ghosts' }, encoding: 'utf8', timeout: 15000 });
  const cliOff = cli(['browser', OTTER, 'off']), cliOn = cli(['browser', OTTER, 'on']), cliScreen = cli(['screen', OTTER, 'on']);
  is('env -u CLAUDE_FLEET_SLOT fleet-ghost: browser off goes through, browser on and screen on are refused and say where it is done; nothing is turned on',
     [0, 1, 1, true, true, false, false],
     [cliOff.status, cliOn.status, cliScreen.status, /takes your passkey/.test(cliOn.stderr), /Ghosts screen/.test(cliScreen.stderr), onFor.browser(), onFor.screen()]);

  // ── LOCAL TRUST ON, AN INVALID OR A STALE ASSERTION: 428 ─────────────────────────────────
  const forged = { ...(await fresh()), signature: Buffer.from(crypto.randomBytes(64)).toString('base64url') };
  const unknown = await mac.signChallenge({ purpose: 'browser ghost', tamper: { challenge: crypto.randomBytes(32).toString('base64url') } });
  const strange = new Authenticator({ rpId: 'localhost', origin: base, host: `localhost:${port}` });
  strange._base = at;
  const notEnrolled = await strange.signChallenge({ purpose: 'browser ghost' });
  const bad = [];
  for (const [what, a] of [['a forged signature', forged], ['a challenge this server never gave', unknown], ['a passkey that is not enrolled', notEnrolled], ['a header that is not JSON', '{not json']])
    bad.push([what, await local('POST', '/api/ghosts/browser', bodyOf('browser', true), a)]);
  is('local trust, an invalid assertion (forged, unknown challenge, not enrolled, not JSON): browser on is 428, and nothing is turned on',
     [[428, 'passkey'], [428, 'passkey'], [428, 'passkey'], [428, 'passkey'], false], [...bad.map(([, r]) => [r.status, r.json?.needs]), onFor.browser()]);

  // ── A VALID FRESH ASSERTION: each goes through ──────────────────────────────────────────
  const good = {};
  for (const v of SWITCHES) { const a = await fresh(v); good[v] = { a, r: await local('POST', `/api/ghosts/${v}`, bodyOf(v, true), a) }; }
  is('local trust and a fresh passkey: browser, computer and skip on are 200, and turned on', [[200, true], [200, true], [200, true]],
     [[good.browser.r.status, onFor.browser()], [good.computer.r.status, onFor.computer()], [good.skip.r.status, onFor.skip()]]);
  // One of the three that ask before a press: off is what lets more through, so off is what asks.
  const pressOff = () => json(path.join(GH, OTTER, '.ghost.json'))?.guard?.screen?.issue === false;
  const asks = { slug: OTTER, screen: { issue: false } };
  const g0 = await local('POST', '/api/ghosts/guard', asks), was = pressOff();
  const g1 = await local('POST', '/api/ghosts/guard', asks, await fresh('guard')), now = pressOff();
  const g2 = await local('POST', '/api/ghosts/guard', { slug: OTTER, screen: { issue: true } });
  is('local trust: a switch that asks before a press turns off with a passkey touched for it and is 428 without; on again needs none',
     [428, 'passkey', false, 200, true, 200, false], [g0.status, g0.json?.needs, was, g1.status, now, g2.status, pressOff()]);
  is(`…sms-mac on with a fresh passkey ${MAC ? 'is 200 and read' : 'reaches the machine\'s own answer: not a Mac (409), never the passkey\'s'}`,
     MAC ? [200, true] : [409, true], [good['sms-mac'].r.status, MAC ? onFor['sms-mac']() : /not a Mac/.test(good['sms-mac'].r.json?.text || '')]);
  // Use the screen turns on only where it can work: past the passkey, a machine with no screen to
  // use (no Windows here, no helper made on a Mac) says so in its own words, with `here`.
  const scr = good.screen.r;
  is('…screen on with a fresh passkey gets past the passkey: on, or this machine\'s own reason (409 with here), never 428',
     true, scr.status === 200 ? onFor.screen() : scr.status === 409 && typeof scr.json?.here === 'string' && !scr.json?.needs);
  // The same assertion again: its challenge was spent by the first use, so it is stale.
  const offAgain = await local('POST', '/api/ghosts/browser', bodyOf('browser', false));
  const replay = await local('POST', '/api/ghosts/browser', bodyOf('browser', true), good.browser.a);
  is('local trust, a stale assertion (the one that just turned it on, sent again): 428, and it stays off', [200, 428, 'passkey', false],
     [offAgain.status, replay.status, replay.json?.needs, onFor.browser()]);
  const nodeGood = viaNode('computer', true, await fresh('computer'));
  is('…and node -e fetch with a fresh passkey goes through: the passkey is what decides, not who sent it', [200, true], [nodeGood.status, onFor.computer()]);

  // ── TURNING OFF: needs none ─────────────────────────────────────────────────────────────
  const offs = {};
  for (const v of SWITCHES) offs[v] = await local('POST', `/api/ghosts/${v}`, bodyOf(v, false));
  is('turning off needs no passkey: each is answered by the switch itself (200, or 409 off a Mac for Messages), and each is off',
     [[200, false], [200, false], [200, false], [200, false], [MAC ? 200 : 409, false]],
     ['browser', 'computer', 'skip', 'screen', 'sms-mac'].map(v => [offs[v].status, onFor[v]()]));
  is('…and the heron\'s browser, never touched, is still on: the rows changed the otter alone', true, !!json(path.join(GH, G.BROWSER_FILE))?.[HERON]);
  await pause(200);
  const audit = read(AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  is('the audit has the two ons the passkey allowed, and none of the refused ones', [1, 2],
     [audit.filter(r => r.verb === 'ghost_browser' && r.result === 'ran' && /on/.test(r.output || '') && !/off/.test(r.output || '')).length,
      audit.filter(r => r.verb === 'ghost_computer' && r.result === 'ran' && /: on/.test(r.output || '')).length]);
  // Each on was let by the passkey touched for it, and its row says so as every passkey-gated
  // route's does; local trust, which this request also had, turned nothing on.
  const stamps = (re) => [...new Set(audit.filter(r => ['ghost_browser', 'ghost_computer'].includes(r.verb) && r.result === 'ran' && re.test(r.output || ''))
    .map(r => r.confirmed ?? null))];
  is('…each on is stamped with the passkey that let it, touched for that switch, never local; each off, which took none, says local',
     [['passkey:browser ghost', 'passkey:computer ghost'], ['local']], [stamps(/: on/).sort(), stamps(/: off/)]);
} catch (e) {
  is('the switch-trust check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (server) { server.kill('SIGTERM'); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); }); }
  if (!process.env.KEEP_SWITCH_TRUST_CHECK) rmDir(tmp);
  else console.error(`kept ${tmp}`);
}
console.log(rows.join('\n'));
