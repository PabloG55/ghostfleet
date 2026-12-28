// lib/uninstall.mjs: everything the install made, found by name and by label rather than by
// a record of what it made, so a half-finished install, or one whose /etc/ghostfleet was
// deleted by hand, is still taken out whole. After it runs, the same search runs again and
// what it finds is the proof: nothing, or the list of what is left and why.
import fs from 'node:fs';
import path from 'node:path';
import {
  P, USERS, GROUP, LABEL, ALL_SERVICES as SERVICES, unitPath, CADDY_IMAGE, NODE_IMAGE, SPACE_REPO, RELEASE_SCRIPTS,
} from './layout.mjs';
import { rmDropIn } from './plan.mjs';

// The spaces' table, and the one of the machine's own traffic that a later firewall.sh loads beside it.
const TABLES = ['ghostfleet_team', 'ghostfleet_box'];
const listed = (sys, t) => (sys.which('nft') ? sys.run('nft', ['list', 'table', 'inet', t]).status === 0 : false);
// A script of the release, from whichever one here has it: the one in use may be older than what it has to
// undo, after somebody went back to it. This package's own last. → a path to run, or null.
function script(ctx, rel) {
  const { sys, pkgRoot } = ctx;
  const p = [P.current, ...sys.readdir(P.releases).map((r) => `${P.releases}/${r}`)].map((d) => `${d}/${rel}`).find((f) => sys.exists(f));
  return p ? sys.at(p) : pkgRoot && fs.existsSync(path.join(pkgRoot, rel)) ? path.join(pkgRoot, rel) : null;
}
const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);

// A space whose container and network are gone and whose volume stays is what the provisioner calls `archived`,
// and `start` makes the rest of it anew. Left as `running` nobody would start it: its person waited for ever after the
// next install. → the new text, or null when there is nothing to put away.
function putAway(text) {
  const list = JSON.parse(text);
  let n = 0;
  for (const s of Object.values(list.spaces || {})) {
    if (s.state === 'archived') continue;
    Object.assign(s, { state: 'archived', archivedAt: Date.now() }); delete s.stuck; delete s.gaveUp; n++;
  }
  return n ? JSON.stringify(list, null, 2) : null;
}

export function survey(ctx) {
  const { sys, docker } = ctx;
  const d = (args) => (docker ? sys.run(docker, args) : { status: 1, stdout: '' });
  const ls = (args) => { const r = d(args); return r.status === 0 ? lines(r.stdout) : []; };

  const units = SERVICES.filter((s) => sys.exists(unitPath(s)));
  const loaded = SERVICES.filter((s) => {
    const r = sys.run('systemctl', ['show', '--property=LoadState', '--value', `${s}.service`]);
    return r.status === 0 && !/^(not-found|)$/.test(r.stdout.trim());
  });
  const active = SERVICES.filter((s) => sys.run('systemctl', ['is-active', '--quiet', `${s}.service`]).status === 0);
  const enabled = SERVICES.filter((s) => sys.run('systemctl', ['is-enabled', '--quiet', `${s}.service`]).status === 0);

  // Images: anything labelled, every ghostfleet-space, the one the config names, and the pinned
  // images it pulled: Caddy, the node image of the web build, and the space image's base, which
  // `docker build` pulled and keeps (whatever the Dockerfile of a release here pins).
  let provImage = null;
  try { provImage = JSON.parse(sys.readText(P.provJson) || 'null')?.image || null; } catch {}
  const images = new Set([
    ...ls(['image', 'ls', '--quiet', '--no-trunc', '--filter', `label=${LABEL}`]),
    ...ls(['image', 'ls', '--quiet', '--no-trunc', SPACE_REPO]),
  ]);
  const provId = provImage && /(?:^|@)(sha256:[0-9a-f]{64})$/.exec(provImage)?.[1];
  if (provId && d(['image', 'inspect', provId]).status === 0) images.add(provId);
  const dockerfile = [P.current, ...sys.readdir(P.releases).map((r) => `${P.releases}/${r}`)]
    .map((d) => sys.readText(`${d}/${RELEASE_SCRIPTS.spaceBuild.replace(/[^/]+$/, 'Dockerfile')}`) || '').join('\n');
  const bases = [...dockerfile.matchAll(/^FROM\s+(\S+@sha256:[0-9a-f]{64})\b/gim)].map((m) => m[1]);
  const pulled = [...new Set([CADDY_IMAGE, NODE_IMAGE, ...bases])].filter((ref) => d(['image', 'inspect', ref]).status === 0);

  const conf = (k) => new RegExp(`^${k}=(/.+)$`, 'm').exec(sys.readText(P.diskConf) || '')?.[1] || null;

  return {
    units, loaded, active, enabled,
    containers: ls(['ps', '--all', '--quiet', '--filter', `label=${LABEL}`]),
    networks: ls(['network', 'ls', '--quiet', '--filter', `label=${LABEL}`]),
    volumes: ls(['volume', 'ls', '--quiet', '--filter', `label=${LABEL}`]),
    images: [...images],
    pulled,
    tables: TABLES.filter((t) => listed(sys, t)),
    // Two scripts of the release changed something outside its folders: Docker's list of sandboxes, and
    // the disk under Docker's volumes, which Docker is told not to start without.
    //   By what is there and not by the script's `status`: that says no to an old copy and to a timer that stands
    // still too, and the programs were then deleted under a Docker that still had them in its list.
    sandbox: [`${P.lib}/gvisor`, P.gvisorKept, P.endTimer].some((p) => sys.exists(p)) || /"ghostfleet-space"/.test(sys.readText(P.daemonJson) || ''),
    disk: sys.exists(P.diskConf),
    // `disk.sh undo` keeps the disk itself, with everybody's files on it, and the volumes from before it.
    image: conf('image'),
    before: conf('at') && `${conf('at')}.before`,
    paths: [P.opt, P.etc, P.varLib, P.provState, P.provRun, P.doorRun, P.endLog, P.lib, P.journalConf, P.dockerWalls, P.relayFix].filter((p) => sys.exists(p)),
    teamKey: sys.exists(P.teamKey),
    users: [USERS.relay, USERS.prov, USERS.team].filter((u) => sys.run('getent', ['passwd', u]).status === 0),
    group: sys.run('getent', ['group', GROUP]).status === 0,
    firewallScript: sys.exists(`${P.current}/${RELEASE_SCRIPTS.firewall}`) ? `${P.current}/${RELEASE_SCRIPTS.firewall}` : null,
  };
}

const step = (group, text, cmds, run, extra = {}) => ({ group, mark: '-', text, cmds, run, detail: null, ...extra });

export function planUninstall(ctx, sv, { keepData = false } = {}) {
  const { sys, docker } = ctx;
  const steps = [];
  const go = (cmd, args, { ok = [] } = {}) => async () => {
    const r = sys.run(cmd, args);
    if (r.status !== 0 && !ok.includes(r.status)) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`);
  };

  for (const s of [...SERVICES].reverse()) {
    if (sv.active.includes(s)) steps.push(step('services', `stop ${s}`, [['systemctl', 'stop', `${s}.service`]], go('systemctl', ['stop', `${s}.service`])));
  }
  for (const s of [...SERVICES].reverse()) {
    if (sv.enabled.includes(s)) steps.push(step('services', `disable ${s}`, [['systemctl', 'disable', `${s}.service`]], go('systemctl', ['disable', `${s}.service`])));
  }

  for (const s of sv.units) {
    steps.push(step('units', unitPath(s), [['rm', unitPath(s)]], async () => sys.rm(unitPath(s))));
  }
  // Docker's own start runs a script of the release. Left behind, it would keep Docker from starting again.
  const walls = sv.paths.includes(P.dockerWalls);
  if (walls) steps.push(step('units', P.dockerWalls, [['rm', P.dockerWalls]], async () => rmDropIn(sys, P.dockerWalls), { must: true }));
  // It starts a relay of a folder that goes too.
  const relayFix = sv.paths.includes(P.relayFix);
  if (relayFix) steps.push(step('units', P.relayFix, [['rm', P.relayFix]], async () => rmDropIn(sys, P.relayFix)));
  if (sv.units.length || sv.loaded.length || walls || relayFix) {
    steps.push(step('units', 'systemctl daemon-reload, and forget their failed states',
      [['systemctl', 'daemon-reload'], ['systemctl', 'reset-failed', ...SERVICES.map((s) => `${s}.service`)]],
      async () => { await go('systemctl', ['daemon-reload'])(); sys.run('systemctl', ['reset-failed', ...SERVICES.map((s) => `${s}.service`)]); }));
  }

  if (docker) {
    if (sv.containers.length) steps.push(step('docker', `containers labelled ${LABEL}: ${sv.containers.join(' ')}`,
      [[docker, 'rm', '--force', '--volumes', ...sv.containers]], go(docker, ['rm', '--force', '--volumes', ...sv.containers])));
    if (sv.networks.length) steps.push(step('docker', `networks labelled ${LABEL}: ${sv.networks.join(' ')}`,
      [[docker, 'network', 'rm', ...sv.networks]], go(docker, ['network', 'rm', ...sv.networks])));
    if (sv.volumes.length && !keepData) steps.push(step('docker', `volumes labelled ${LABEL}: ${sv.volumes.join(' ')}`,
      [[docker, 'volume', 'rm', ...sv.volumes]], go(docker, ['volume', 'rm', ...sv.volumes])));
    if (sv.images.length) steps.push(step('docker', `images it built: ${sv.images.map((i) => i.slice(0, 19)).join(' ')}`,
      [[docker, 'image', 'rm', '--force', ...sv.images]], go(docker, ['image', 'rm', '--force', ...sv.images])));
    // Without --force: an image something else on the VM still uses stays, and says so.
    for (const ref of sv.pulled) steps.push(step('docker', `image it pulled: ${ref}`, [[docker, 'image', 'rm', ref]], async () => {
      const r = sys.run(docker, ['image', 'rm', ref]);
      if (r.status !== 0) ctx.out(`    (kept ${ref}: ${(r.stderr || '').trim().split('\n')[0]})`);
    }));
  }

  // The provisioner has stopped by now, so nobody writes over it, and the containers are gone.
  if (keepData && docker && sys.exists(P.provList)) steps.push(step('docker', `${P.provList}: the spaces are put away, for the next install to bring back`, [['edit', P.provList]], async () => {
    const own = sys.owner(P.provList), mode = sys.lstat(P.provList).mode & 0o777;
    let text; try { text = putAway(sys.readText(P.provList)); } catch (e) { throw new Error(`${P.provList}: ${e.message}`); }
    if (text) { sys.write(P.provList, text, mode); sys.chown(P.provList, own.uid, own.gid); }
  }));

  if (sv.sandbox) {
    // Root's own copy put it there, and knows all of it: the release in use may be from before the timer.
    const f = sys.exists(P.gvisorKept) ? sys.at(P.gvisorKept) : script(ctx, RELEASE_SCRIPTS.gvisor) || RELEASE_SCRIPTS.gvisor;
    steps.push(step('docker', `the sandbox the spaces ran in: ${f} remove`, [[f, 'remove']], go('sh', [f, 'remove'])));
  }
  // Docker waits for this disk, by a unit that runs a script of the release. Taking the release away
  // first would leave a VM whose Docker does not start again, so a failure here ends the uninstall.
  if (sv.disk) {
    const f = script(ctx, RELEASE_SCRIPTS.disk) || `${P.current}/${RELEASE_SCRIPTS.disk}`;
    steps.push(step('docker', `the disk of the people's files: ${f} undo   (Docker restarts)`, [[f, 'undo']], go('sh', [f, 'undo']), { must: true }));
    if (!keepData && sv.image) steps.push(step('files', `${sv.image}   (the old disk, with the files on it)`, [['rm', sv.image]], async () => sys.rm(sv.image)));
  }

  // After the spaces are gone, which are up until then, and after the unit's stop, so that the table
  // cannot come back behind it.
  if (sv.firewallScript) {
    steps.push(step('firewall', `${sv.firewallScript} remove   (the nft table inet ghostfleet_team)`,
      [[sv.firewallScript, 'remove']], async () => {
        const r = sys.run(sys.at(sv.firewallScript), ['remove']);
        if (r.status !== 0) throw new Error(`firewall.sh remove: ${(r.stderr || r.stdout).trim()}`);
      }));
  }
  // What that script leaves: all of it when its release is gone, and the second table when the release in
  // use is from before there was one.
  for (const t of sv.tables) {
    steps.push(step('firewall', `nft delete table inet ${t}   (unless firewall.sh took it)`, [['nft', 'delete', 'table', 'inet', t]],
      async () => { if (listed(sys, t)) await go('nft', ['delete', 'table', 'inet', t])(); }));
  }

  for (const p of sv.paths) {
    if (keepData && (p === P.varLib || p === P.provState)) continue;
    if (p === P.etc && keepData && sv.teamKey) {
      // The Team key decrypts the company API key kept in the data. Without it the kept data
      // is partly unreadable, so it stays beside it and a re-install picks it up.
      steps.push(step('files', `${P.etc}, all but team.key   (--keep-data: the key decrypts the kept data)`,
        [['find', P.etc, '-mindepth', '1', '!', '-path', P.teamKey, '-delete']], async () => {
          const walk = (dir) => {
            for (const e of sys.readdir(dir)) {
              const p2 = `${dir}/${e}`;
              if (p2 === P.teamKey) continue;
              sys.rm(p2);
            }
          };
          walk(P.etc);
        }));
      continue;
    }
    if (p === P.dockerWalls || p === P.relayFix) continue;   // gone with the units
    if (p === P.journalConf) {
      steps.push(step('files', `${p}, and systemd-journald with its own settings again`, [['rm', p], ['systemctl', 'restart', 'systemd-journald.service']],
        async () => { rmDropIn(sys, P.journalConf); await go('systemctl', ['restart', 'systemd-journald.service'])(); }));
      continue;
    }
    steps.push(step('files', p, [['rm', '-rf', p]], async () => sys.rm(p)));
  }

  for (const u of sv.users) steps.push(step('users', `system user ${u}`, [['userdel', u]], go('userdel', [u])));
  // userdel takes the user's own group with it; this is the group if it stayed (it had
  // another member, or a half-finished install made it without the user).
  if (sv.group) steps.push(step('users', `group ${GROUP} (if userdel left it)`, [['groupdel', GROUP]], async () => {
    if (sys.run('getent', ['group', GROUP]).status === 0) await go('groupdel', [GROUP])();
  }));

  return steps;
}

// What a survey still finds, as sentences. With --keep-data, the kept things are expected
// and are listed apart.
// `was` is the survey from before: where the disk was is not written anywhere once it is undone.
export function leftovers(sv, { keepData = false, was = {}, there = () => false } = {}) {
  const left = [];
  const kept = [];
  if (was.image && there(was.image)) (keepData ? kept : left).push(`${was.image} (the old disk, with a copy of the files: delete it when they are seen in their place)`);
  // Docker's volumes, other programs' among them, so it is not for this to delete.
  if (was.before && there(was.before)) kept.push(`${was.before} (Docker's volumes from before the disk: delete it when nothing misses them)`);
  for (const u of sv.units) left.push(`unit ${unitPath(u)}`);
  for (const u of sv.loaded) left.push(`unit ${u}.service still loaded in systemd`);
  for (const c of sv.containers) left.push(`container ${c}`);
  for (const n of sv.networks) left.push(`network ${n}`);
  for (const v of sv.volumes) (keepData ? kept : left).push(`volume ${v}`);
  for (const i of sv.images) left.push(`image ${i}`);
  // A pinned image still here after `image rm` (no --force) is one something else uses.
  for (const r of sv.pulled) kept.push(`image ${r} (something else on this VM uses it)`);
  for (const t of sv.tables) left.push(`nft table inet ${t}`);
  if (sv.sandbox) left.push('the sandbox the spaces ran in, in Docker\'s list');
  for (const p of sv.paths) {
    if (keepData && (p === P.varLib || p === P.provState)) kept.push(p);
    else if (keepData && p === P.etc && sv.teamKey) kept.push(P.teamKey);
    else left.push(p);
  }
  for (const u of sv.users) left.push(`user ${u}`);
  if (sv.group) left.push(`group ${GROUP}`);
  return { left, kept };
}
