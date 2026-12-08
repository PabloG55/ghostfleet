// lib/uninstall.mjs: everything the install made, found by name and by label rather than by
// a record of what it made, so a half-finished install, or one whose /etc/ghostfleet was
// deleted by hand, is still taken out whole. After it runs, the same search runs again and
// what it finds is the proof: nothing, or the list of what is left and why.
import {
  P, USERS, GROUP, LABEL, ALL_SERVICES as SERVICES, unitPath, CADDY_IMAGE, NODE_IMAGE, SPACE_REPO, RELEASE_SCRIPTS,
} from './layout.mjs';

const TABLE = ['inet', 'ghostfleet_team'];
const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);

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
  // `docker build` pulled and keeps (whatever the current release's Dockerfile pins).
  let provImage = null;
  try { provImage = JSON.parse(sys.readText(P.provJson) || 'null')?.image || null; } catch {}
  const images = new Set([
    ...ls(['image', 'ls', '--quiet', '--no-trunc', '--filter', `label=${LABEL}`]),
    ...ls(['image', 'ls', '--quiet', '--no-trunc', SPACE_REPO]),
  ]);
  const provId = provImage && /(?:^|@)(sha256:[0-9a-f]{64})$/.exec(provImage)?.[1];
  if (provId && d(['image', 'inspect', provId]).status === 0) images.add(provId);
  const dockerfile = sys.readText(`${P.current}/${RELEASE_SCRIPTS.spaceBuild.replace(/[^/]+$/, 'Dockerfile')}`) || '';
  const bases = [...dockerfile.matchAll(/^FROM\s+(\S+@sha256:[0-9a-f]{64})\b/gim)].map((m) => m[1]);
  const pulled = [...new Set([CADDY_IMAGE, NODE_IMAGE, ...bases])].filter((ref) => d(['image', 'inspect', ref]).status === 0);

  return {
    units, loaded, active, enabled,
    containers: ls(['ps', '--all', '--quiet', '--filter', `label=${LABEL}`]),
    networks: ls(['network', 'ls', '--quiet', '--filter', `label=${LABEL}`]),
    volumes: ls(['volume', 'ls', '--quiet', '--filter', `label=${LABEL}`]),
    images: [...images],
    pulled,
    table: sys.which('nft') ? sys.run('nft', ['list', 'table', ...TABLE]).status === 0 : false,
    paths: [P.opt, P.etc, P.varLib, P.provState, P.provRun].filter((p) => sys.exists(p)),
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

  // The firewall unit's stop already ran `remove`; this is for an install whose unit is gone
  // or never started. Run after the stop, so the table cannot come back behind it.
  if (sv.table || sv.firewallScript) {
    if (sv.firewallScript) {
      steps.push(step('firewall', `${sv.firewallScript} remove   (the nft table inet ghostfleet_team)`,
        [[sv.firewallScript, 'remove']], async () => {
          const r = sys.run(sys.at(sv.firewallScript), ['remove']);
          if (r.status !== 0) throw new Error(`firewall.sh remove: ${(r.stderr || r.stdout).trim()}`);
        }));
    } else {
      steps.push(step('firewall', 'nft delete table inet ghostfleet_team   (the release that has firewall.sh is gone)',
        [['nft', 'delete', 'table', ...TABLE]], go('nft', ['delete', 'table', ...TABLE])));
    }
  }

  for (const s of sv.units) {
    steps.push(step('units', unitPath(s), [['rm', unitPath(s)]], async () => sys.rm(unitPath(s))));
  }
  if (sv.units.length || sv.loaded.length) {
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
export function leftovers(sv, { keepData = false } = {}) {
  const left = [];
  const kept = [];
  for (const u of sv.units) left.push(`unit ${unitPath(u)}`);
  for (const u of sv.loaded) left.push(`unit ${u}.service still loaded in systemd`);
  for (const c of sv.containers) left.push(`container ${c}`);
  for (const n of sv.networks) left.push(`network ${n}`);
  for (const v of sv.volumes) (keepData ? kept : left).push(`volume ${v}`);
  for (const i of sv.images) left.push(`image ${i}`);
  // A pinned image still here after `image rm` (no --force) is one something else uses.
  for (const r of sv.pulled) kept.push(`image ${r} (something else on this VM uses it)`);
  if (sv.table) left.push('nft table inet ghostfleet_team');
  for (const p of sv.paths) {
    if (keepData && (p === P.varLib || p === P.provState)) kept.push(p);
    else if (keepData && p === P.etc && sv.teamKey) kept.push(P.teamKey);
    else left.push(p);
  }
  for (const u of sv.users) left.push(`user ${u}`);
  if (sv.group) left.push(`group ${GROUP}`);
  return { left, kept };
}
