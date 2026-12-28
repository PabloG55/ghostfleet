#!/usr/bin/env node
// ee/install/cli.mjs: `npx ghostfleet-cli install | uninstall`, the company install of Ghosts
// on one Linux VM (docs/ghosts-team.md, "How to run it"). bin/npx-install.mjs routes the two
// words here; anything else is still the one-person install.sh.
//
// main() takes its machine as an argument (io.sys, io.platform, io.ask …) so the suite can run
// every path of it against a temp dir and a fake Docker; run as a script it gets the real one.
import { isMain } from '../../lib/is-main.mjs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realSys } from './lib/sys.mjs';
import { checkPrereqs, printPrereqs } from './lib/check.mjs';
import { parseArgs, resolveAnswers, USAGE } from './lib/answers.mjs';
import { packageFiles, releaseId } from './lib/release.mjs';
import { P, MODES, TEAM_PORT, RELAY_PORT, RELAY_SERVICE, USERS, RELEASE_SCRIPTS, relayUrl } from './lib/layout.mjs';
import { probe, plan, apply, verify, inviteAdmin, reinviteCommand, makeCodeCommand, printPlan, stateJson, idsOf, UNINSTALL_GROUPS } from './lib/plan.mjs';
import { survey, planUninstall, leftovers } from './lib/uninstall.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export const NOT_LINUX = (platform) => `\`npx ghostfleet-cli install\` and \`uninstall\` are the company install of Ghosts:
they set it up on a Linux VM (systemd, Docker, one container per person), and this is ${platform}.

For Ghosts on this machine, for you alone, run \`npx ghostfleet-cli\` with no argument.`;

function ttyAsker() {
  let rl = null;
  const ask = (q) => new Promise((resolve) => {
    rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (a) => resolve(a.trim()));
  });
  ask.close = () => { rl?.close(); rl = null; };
  return ask;
}

function sudoAgain(argv, err) {
  const sudo = ['/usr/bin/sudo', '/bin/sudo'].find((p) => spawnSync('test', ['-x', p]).status === 0);
  if (!sudo) { err('This needs root, and there is no sudo: run it as root.'); return 2; }
  err('This changes the system, so it needs root: running it again with sudo.');
  const r = spawnSync(sudo, ['--', process.execPath, fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit' });
  return r.status ?? 1;
}

export async function main(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(`${s}\n`));
  const err = io.err || ((s) => process.stderr.write(`${s}\n`));
  const platform = io.platform ?? process.platform;
  const isTTY = io.isTTY ?? !!(process.stdin.isTTY && process.stdout.isTTY);
  const ask = io.ask !== undefined ? io.ask : (isTTY ? ttyAsker() : null);
  try {
    return await run(argv, { ...io, out, err, platform, ask });
  } finally {
    ask?.close?.();
  }
}

async function run(argv, io) {
  const { out, err, platform, ask } = io;
  const args = parseArgs(argv);
  if (args.flags.help) { out(USAGE); return 0; }
  if (args.errors.length) { for (const e of args.errors) err(e); err(`\n${USAGE}`); return 2; }

  if (platform !== 'linux') { err(NOT_LINUX(platform === 'darwin' ? 'macOS' : platform)); return 2; }

  const sys = io.sys || realSys();
  if (!sys.isRoot()) return (io.sudoAgain || sudoAgain)(argv, err);

  const dryRun = !!args.flags['dry-run'];
  const yes = !!args.flags.yes;
  const confirm = async () => {
    if (yes) return true;
    if (!ask) { err('Not on a terminal, so nothing to ask "Proceed?" on: pass --yes to go ahead.'); return false; }
    return /^y(es)?$/i.test(await ask('\nProceed? [y/N] '));
  };

  const pkgRoot = io.pkgRoot || path.resolve(here, '..', '..');
  if (args.cmd === 'uninstall') return uninstall({ sys, out, err, dryRun, confirm, keepData: !!args.flags['keep-data'], pkgRoot });

  // ── install ──
  const list = packageFiles(pkgRoot);
  const pre = checkPrereqs(sys, { platform, nodeVersion: io.nodeVersion, sandbox: list.includes(RELEASE_SCRIPTS.gvisor) });
  if (pre.failures.length || pre.unsupported) { printPrereqs(err, pre); return 1; }

  let saved = null;
  try { saved = JSON.parse(sys.readText(P.state) || 'null'); } catch {}
  const installed = saved?.https === 'private' ? { cert: sys.readText(P.cert), key: sys.readText(P.key) } : {};
  const res = await resolveAnswers(args.flags, saved, { ask, installed, readFile: io.readFile });
  if (res.errors.length) { for (const e of res.errors) err(e); return 2; }
  const answers = res.answers;

  // Ports: free, or already ours.
  const ours = (svc) => sys.run('systemctl', ['is-active', '--quiet', `${svc}.service`]).status === 0;
  const busy = [];
  if (!ours('ghostfleet-caddy')) for (const p of [80, 443]) if (!(await sys.portFree(p))) busy.push(p);
  if (!ours('ghostfleet-team') && !(await sys.portFree(TEAM_PORT))) busy.push(TEAM_PORT);
  if (answers.relay && !ours(RELAY_SERVICE) && !(await sys.portFree(RELAY_PORT))) busy.push(RELAY_PORT);
  if (busy.length) {
    err(`Port${busy.length > 1 ? 's' : ''} ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} taken by another program on this VM (Caddy needs 80 and 443, the Team server ${TEAM_PORT} on loopback${answers.relay ? `, the relay ${RELAY_PORT}` : ''}).`);
    err(`See which: sudo ss -ltnp | grep -E ':(${busy.join('|')})\\b'   Stop it, then run the install again. Nothing was changed.`);
    return 1;
  }

  const release = { id: releaseId(pkgRoot, list), list };
  const ctx = { sys, out, docker: pre.docker, node: pre.node, pkgRoot, release, answers };

  const st = probe(ctx);
  let steps;
  try { steps = plan(ctx, st); } catch (e) {
    err(`\nThe install cannot go ahead: ${e.message}`);
    err('Nothing was changed.');
    return 1;
  }

  out(`\nGhosts for a company, on this VM`);
  out(`  name:   https://${answers.domain}   (HTTPS: ${answers.https === 'public' ? 'public, Caddy gets the certificate' : 'private, your CA\'s certificate'})`);
  out(`  admin:  ${answers.admin}`);
  if (answers.trustedProxies) out(`  proxies in front, trusted for the sign-in limits: ${answers.trustedProxies.split(',').join(', ')}`);
  if (answers.relay) out(`  relay:  ${relayUrl(answers)}   (phones reach their machines through it)`);
  if (answers.oldDomains.length) out(`  before: ${answers.oldDomains.map((d) => `https://${d}`).join(', ')}   (kept for the computers that joined there)`);
  if (answers.hosted) out(`  for:    people who come in with a code you give${answers.maxPeople ? `, ${answers.maxPeople} at most` : ''}; they write to ${answers.contact.replace('mailto:', '')}`);
  out(`  from:   release ${release.id}`);
  if (answers.relay) for (const p of st.beside) out(`  note:   ${p} changes how the relay runs. The install did not write it, and leaves it.`);

  if (!steps.length) {
    out('\nNothing to change: everything is already as these answers ask.');
    return 0;
  }

  out(dryRun ? '\nEvery step, with every file and command (dry run):' : '\nWhat it will do:');
  printPlan(out, steps, { full: dryRun });
  if (dryRun) { out('\nDry run: nothing was changed.'); return 0; }
  if (!(await confirm())) { out('Nothing was changed.'); return 1; }

  out('');
  try {
    await apply(ctx, steps);
  } catch (e) {
    err(`\nThe install stopped: ${e.message}`);
    err('Everything before that step is in place; fix the cause and run it again (it carries on from here).');
    return 1;
  }

  out('\nChecking it answers:');
  const problems = await verify(ctx);

  let invite = null;
  let invited = !!saved?.invited;
  if (steps.some((s) => s.admin)) {
    invite = inviteAdmin(ctx);
    invited = invite.ok;
  }
  // The answers, written last, so a run that stopped early asks again next time.
  const want = stateJson({ ...answers, invited });
  if (sys.readText(P.state) !== want) {
    sys.write(P.state, want, MODES.state.mode);
    const ids = idsOf(sys, 'root', 'root');
    sys.chown(P.state, ids.uid, ids.gid);
  }

  for (const p of problems) err(`  ✗ ${p}`);
  for (const d of st.standIns) out(`\n${d} is still there: a relay that was put in by hand. Nothing starts it now. Keep it as long as you may go back to an older release; after that: sudo rm -r ${d}`);
  if (invite?.ok) {
    out(`\nThe first admin's invite, shown this once:\n\n    ${invite.link}\n`);
    out(`Open it, make a passkey, then invite everyone else from Administration → Users.`);
    out(`Lost it? Make another:\n    ${reinviteCommand(answers.admin)}`);
  } else if (invite) {
    err(`\nThe first admin's invite could not be made${invite.output ? `:\n    ${invite.output.split('\n').slice(-4).join('\n    ')}` : '.'}`);
    err(`Make it by hand once the Team server is up:\n    ${reinviteCommand(answers.admin)}`);
  }
  if (problems.length || (invite && !invite.ok)) return 1;
  if (answers.relay) {
    // --url, so relay-admin prints the join code as well as the invite (lib/relay/join-code.mjs):
    // the relay's URL is the one thing in the code it cannot know on its own.
    out(`\nThe relay is at ${relayUrl(answers)}. A machine joins it with a one-use invite:`);
    out(`    ${relayAdminCommand(`invite --label <name> --url ${relayUrl(answers)}`)}`);
    out('It prints a join code: on that machine, paste it in ghostfleet under Connect a phone, or run');
    out(`fleet-serve relay join <join code>  (or: fleet-serve relay join ${relayUrl(answers)} <invite> --client <client origin>)`);
  }
  // A passkey belongs to the name it was made at, so nobody signs in at a new one with it.
  if (saved?.invited && saved.domain !== answers.domain) {
    out(`\nThe passkeys made at https://${saved.domain} do not open https://${answers.domain}. A new link for an admin:`);
    out(`    ${reinviteCommand(answers.admin, { another: true })}`);
  }
  if (answers.hosted) {
    out('\nPeople come in with a code. Make one in Administration, or here:');
    out(`    ${makeCodeCommand('<a label for yourself>')}`);
  }
  out(`\nDone. ${answers.hosted ? 'It' : 'Ghosts for a company'} is at https://${answers.domain}/`);
  return 0;
}

// relay-admin as the relay's own user, so what it writes stays the relay's to read.
export const relayAdminCommand = (args) =>
  `sudo -u ${USERS.relay} env GFR_DATA=${P.relayData} node ${P.current}/${RELEASE_SCRIPTS.relayAdmin} ${args}`;

async function uninstall({ sys, out, err, dryRun, confirm, keepData, pkgRoot }) {
  // Uninstall needs none of the install's prerequisites: it takes out what it finds.
  const dockerBin = sys.which('docker');
  const docker = dockerBin && sys.run(dockerBin, ['info', '--format', '{{.ID}}']).status === 0 ? dockerBin : null;
  if (dockerBin && !docker) err('Docker is installed but its daemon does not answer: containers, networks, volumes and images it made cannot be removed until it does.');
  const ctx = { sys, out, docker, pkgRoot };
  const sv = survey(ctx);
  const steps = planUninstall(ctx, sv, { keepData });
  if (!steps.length) { out('Nothing to remove: no company install of Ghosts is on this VM.'); return 0; }

  out(`\nUninstall Ghosts for a company${keepData ? ', keeping the data' : ', and every person\'s data with it'}:`);
  printPlan(out, steps, { full: dryRun, groups: UNINSTALL_GROUPS });
  if (dryRun) { out('\nDry run: nothing was changed.'); return 0; }
  if (!(await confirm())) { out('Nothing was changed.'); return 1; }

  out('');
  const failed = [];
  steps.sort((a, b) => UNINSTALL_GROUPS.indexOf(a.group) - UNINSTALL_GROUPS.indexOf(b.group));
  for (const s of steps) {
    out(`  - ${s.text}`);
    try { await s.run(); } catch (e) {
      failed.push(e.message); err(`    ✗ ${e.message}`);
      if (s.must) { err('\nStopped here: what is left needs this done first. Fix the cause and run the uninstall again.'); return 1; }
    }
  }

  const { left, kept } = leftovers(survey(ctx), { keepData, was: sv, there: (p) => sys.exists(p) });
  out('\nWhat is left of it:');
  if (!left.length) out('  nothing.');
  for (const l of left) err(`  ✗ ${l}`);
  for (const k of kept) out(`  kept: ${k}`);
  return left.length || failed.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e?.stack || String(e)); process.exit(1); });
}
