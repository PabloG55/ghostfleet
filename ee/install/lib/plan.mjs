// lib/plan.mjs: the install as a list of steps. probe() reads the machine and changes
// nothing; plan() compares what is there with what the answers ask for and returns only the
// differences; apply() runs them in order. So a dry run is probe + plan + print, a second run
// with the same answers is an empty plan, and a run with one answer changed is the steps that
// answer touches and nothing else.
import path from 'node:path';
import crypto from 'node:crypto';
import {
  P, MODES, USERS, GROUP, LABEL, ALL_SERVICES, RELAY_SERVICE, DOOR_SERVICE, hasDoor, relayUrl, servicesFor, unitPath, units,
  provisionerJson, teamEnv, relayEnv, journalConf, dockerWalls, caddyfile, hostsOf, pathsOf, relayHostIn, relayUrlIn, CADDY_IMAGE, NODE_IMAGE, PNPM, CADDY_VOLUME, WEB_BUILD_CONTAINER, RELEASE_SCRIPTS,
  TEAM_PORT, RELAY_PORT, SYSTEMD_PATH, caddyRun, caddyVolumeArgs,
} from './layout.mjs';
import { copyRelease } from './release.mjs';

const SECRET_BYTES = 32;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const octal = (m) => `0${(m & 0o7777).toString(8)}`;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ── reading the machine ───────────────────────────────────────────────────────────────────
function getent(sys, db, name) {
  const r = sys.run('getent', [db, name]);
  if (r.status !== 0) return null;
  const f = r.stdout.trim().split('\n')[0].split(':');
  return db === 'passwd'
    ? { name: f[0], uid: Number(f[2]), gid: Number(f[3]), home: f[5], shell: f[6] }
    : { name: f[0], gid: Number(f[2]), members: (f[3] || '').split(',').filter(Boolean) };
}

export function idsOf(sys, owner, group) {
  const u = owner === 'root' ? { uid: 0 } : getent(sys, 'passwd', owner);
  const g = group === 'root' ? { gid: 0 } : getent(sys, 'group', group);
  return u && g ? { uid: u.uid, gid: g.gid } : null;
}

function fileState(sys, p) {
  const st = sys.lstat(p);
  if (!st) return null;
  return {
    kind: st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file',
    mode: st.mode & 0o7777,
    ...(sys.owner(p) || {}),
    content: st.isFile() ? sys.read(p) : null,
  };
}

export function probe(ctx) {
  const { sys, docker, release } = ctx;
  const users = {
    team: getent(sys, 'passwd', USERS.team),
    prov: getent(sys, 'passwd', USERS.prov),
    relay: getent(sys, 'passwd', USERS.relay),
    group: getent(sys, 'group', GROUP),
    docker: getent(sys, 'group', 'docker'),
  };
  const groupsOf = (name) => {
    const r = sys.run('id', ['-nG', name]);
    return r.status === 0 ? r.stdout.trim().split(/\s+/) : [];
  };
  users.provGroups = users.prov ? groupsOf(USERS.prov) : [];
  users.teamGroups = users.team ? groupsOf(USERS.team) : [];
  users.relayGroups = users.relay ? groupsOf(USERS.relay) : [];

  const files = {};
  for (const p of [P.etc, P.tls, P.opt, P.releases, P.varLib, P.teamData, P.caddyData, P.provJson, P.provToken,
    P.teamKey, P.teamEnv, P.caddyfile, P.cert, P.key, P.state, P.relayData, P.relayEnv, P.doorToken, P.spaceResolv, P.journalConf, P.dockerWalls, P.relayFix, ...ALL_SERVICES.map(unitPath)]) {
    files[p] = fileState(sys, p);
  }

  let saved = null;
  try { saved = JSON.parse(sys.readText(P.state) || 'null'); } catch { saved = null; }
  let provCfg = null;
  try { provCfg = JSON.parse(sys.readText(P.provJson) || 'null'); } catch { provCfg = null; }

  // The bare image id, exactly build.sh's last line. A name@<id> reference does not resolve
  // for a locally built image on Docker's classic image store (Ubuntu's docker.io), and the
  // bare id does on both stores; an older install that wrote the name@ form is rewritten.
  const imageRef = provCfg?.image || null;
  const imageId = imageRef && /(?:^|@)(sha256:[0-9a-f]{64})$/.exec(imageRef)?.[1] || null;
  const has = (args) => docker ? sys.run(docker, args).status === 0 : false;
  // Caddy's volume, and where it keeps its data: null when there is none (see caddyVolumeArgs).
  const caddyVolume = (() => {
    const r = docker ? sys.run(docker, ['volume', 'inspect', '--format', '{{json .Options}}', CADDY_VOLUME]) : { status: 1 };
    if (r.status !== 0) return null;
    let opts = null;
    try { opts = JSON.parse(r.stdout); } catch { opts = null; }
    return { device: opts?.o === 'bind' ? opts.device || null : null };
  })();

  const services = {};
  for (const s of ALL_SERVICES) {
    services[s] = {
      enabled: sys.run('systemctl', ['is-enabled', '--quiet', `${s}.service`]).status === 0,
      active: sys.run('systemctl', ['is-active', '--quiet', `${s}.service`]).status === 0,
    };
  }

  // A script of the package that says by itself how things stand (`status`: 0, or 3 and why). null
  // when this package has none.
  const says = (rel) => {
    if (!release?.list?.includes(rel)) return null;
    const r = sys.run('sh', [path.join(ctx.pkgRoot, rel), 'status']);
    return { ok: r.status === 0, why: (r.stderr || r.stdout).trim().split('\n').pop() };
  };
  // What changes the relay's unit from beside it: ours to take away is one file (P.relayFix), the others are named.
  const beside = sys.run('systemctl', ['show', '--property=DropInPaths', '--value', `${RELAY_SERVICE}.service`]).stdout.trim().split(/\s+/)
    .filter((p) => p.includes(`/${RELAY_SERVICE}.service.d/`) && p !== P.relayFix);
  let machines = 0;
  try { machines = Object.keys(JSON.parse(sys.readText(`${P.relayData}/relay.json`) || '{}').machines || {}).length; } catch { machines = 1; }

  return {
    users,
    files,
    saved,
    sandbox: says(RELEASE_SCRIPTS.gvisor),
    disk: says(RELEASE_SCRIPTS.disk),
    machines,
    beside,
    standIns: sys.readdir(P.opt).filter((d) => /^relay-[0-9a-f]{12}$/.test(d)).map((d) => `${P.opt}/${d}`),
    provCfg,
    imageRef,
    imageId,
    spaceImage: imageId ? has(['image', 'inspect', imageId]) : false,
    caddyImage: has(['image', 'inspect', CADDY_IMAGE]),
    caddyVolume,
    release: {
      have: release ? sys.lstat(`${P.releases}/${release.id}`)?.isDirectory() === true : false,
      current: sys.readlink(P.current),
      all: sys.readdir(P.releases),
    },
    services,
  };
}

// ── deciding ──────────────────────────────────────────────────────────────────────────────
const step = (group, mark, text, extra = {}) => ({ group, mark, text, detail: null, cmds: [], touches: [], ...extra });

// What a path should be, against what it is. Returns null when it already is.
function fileStep(ctx, st, { p, spec, content, secret, label, touches = [], dir = false }) {
  const { sys } = ctx;
  const cur = st.files[p] ?? fileState(sys, p);
  const want = idsFor(st, spec);
  const why = [];
  if (!cur) why.push('new');
  else {
    if (dir && cur.kind !== 'dir') why.push(`is a ${cur.kind}, not a directory`);
    if (!dir && cur.kind !== 'file') why.push(`is a ${cur.kind}, not a file`);
    if (!dir && content !== undefined && content !== null && cur.content && !cur.content.equals(Buffer.from(content))) why.push('content');
    if (cur.mode !== spec.mode) why.push(`mode ${octal(cur.mode)} → ${octal(spec.mode)}`);
    if (!want || cur.uid !== want.uid || cur.gid !== want.gid) why.push(`owner → ${spec.owner}:${spec.group}`);
  }
  if (!why.length) return null;
  const s = step(dir ? 'directories' : 'files', cur ? '~' : '+',
    `${p}   ${spec.owner}:${spec.group} ${octal(spec.mode)}${label ? `   ${label}` : ''}${cur ? `   (${why.join(', ')})` : ''}`,
    { touches, path: p });
  if (!dir) {
    s.detail = secret ? secret(cur) : content;
  }
  s.run = async () => {
    if (dir) {
      if (cur && cur.kind !== 'dir') sys.rm(p);
      sys.mkdir(p, spec.mode);
    } else {
      const bytes = content ?? (cur?.content && cur.kind === 'file' ? cur.content : Buffer.from(sys.randomHex(SECRET_BYTES) + '\n'));
      if (!cur || cur.kind !== 'file' || !cur.content?.equals(Buffer.from(bytes))) sys.write(p, bytes, spec.mode);
      else sys.chmod(p, spec.mode);
    }
    const ids = idsOf(sys, spec.owner, spec.group);
    if (!ids) throw new Error(`no such user or group: ${spec.owner}:${spec.group}`);
    sys.chown(p, ids.uid, ids.gid);
  };
  return s;
}

function idsFor(st, spec) {
  const u = spec.owner === 'root' ? 0 : spec.owner === USERS.team ? st.users.team?.uid : spec.owner === USERS.prov ? st.users.prov?.uid
    : spec.owner === USERS.relay ? st.users.relay?.uid : undefined;
  const g = spec.group === 'root' ? 0 : spec.group === GROUP ? st.users.group?.gid : spec.group === USERS.relay ? st.users.relay?.gid : undefined;
  return u === undefined || g === undefined ? null : { uid: u, gid: g };
}

function userSteps(ctx, st) {
  const out = [];
  const nologin = '/usr/sbin/nologin';
  const run = (cmd, args) => { const r = ctx.sys.run(cmd, args); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`); };
  if (!st.users.team) {
    // A `ghostfleet` group left by something else is joined rather than refused.
    const args = ['--system', ...(st.users.group ? ['--gid', GROUP] : ['--user-group']), '--home-dir', P.teamData,
      '--no-create-home', '--shell', nologin, USERS.team];
    out.push(step('users', '+', `system user ${USERS.team} (group ${GROUP}): runs the Team server`,
      { cmds: [['useradd', ...args]], run: async () => run('useradd', args) }));
  }
  if (!st.users.prov) {
    const args = ['--system', '--gid', GROUP, '--groups', 'docker', '--home-dir', P.provState,
      '--no-create-home', '--shell', nologin, USERS.prov];
    out.push(step('users', '+', `system user ${USERS.prov} (group ${GROUP}, and docker): runs the provisioner, the only user added to docker`,
      { cmds: [['useradd', ...args]], run: async () => run('useradd', args) }));
  } else {
    if (st.users.prov.gid !== st.users.group?.gid) {
      out.push(step('users', '~', `${USERS.prov}'s primary group → ${GROUP}`,
        { cmds: [['usermod', '--gid', GROUP, USERS.prov]], run: async () => run('usermod', ['--gid', GROUP, USERS.prov]), touches: ['ghostfleet-provisioner'] }));
    }
    if (!st.users.provGroups.includes('docker')) {
      out.push(step('users', '~', `${USERS.prov} joins docker`,
        { cmds: [['usermod', '--append', '--groups', 'docker', USERS.prov]], run: async () => run('usermod', ['--append', '--groups', 'docker', USERS.prov]), touches: ['ghostfleet-provisioner'] }));
    }
  }
  if (ctx.answers.relay && !st.users.relay) {
    const args = ['--system', '--user-group', '--home-dir', P.relayData, '--no-create-home', '--shell', nologin, USERS.relay];
    out.push(step('users', '+', `system user ${USERS.relay} (a group of its own, and no other): runs the relay`,
      { cmds: [['useradd', ...args]], run: async () => run('useradd', args) }));
  }
  // The relay's user may read nothing the rest of the install keeps: not the token and key
  // `ghostfleet` reads, not Docker. A membership something else gave it comes out.
  for (const g of [GROUP, 'docker']) {
    if (st.users.relay && st.users.relayGroups.includes(g)) {
      out.push(step('users', '-', `${USERS.relay} leaves ${g} (the relay reads nothing of the rest of the install)`,
        { cmds: [['gpasswd', '--delete', USERS.relay, g]], run: async () => run('gpasswd', ['--delete', USERS.relay, g]), touches: [RELAY_SERVICE] }));
    }
  }
  // The Team server talks to the provisioner, never to Docker. If something put its user in
  // the docker group, that is a way around the provisioner, so it comes out.
  if (st.users.team && st.users.teamGroups.includes('docker')) {
    out.push(step('users', '-', `${USERS.team} leaves docker (only ${USERS.prov} may talk to Docker)`,
      { cmds: [['gpasswd', '--delete', USERS.team, 'docker']], run: async () => run('gpasswd', ['--delete', USERS.team, 'docker']), touches: ['ghostfleet-team'] }));
  }
  return out;
}

// NO NAME IS LOST IN SILENCE. This file is written whole on every run, and two things live by a name
// that is not in the answers: a computer that joined the relay signs the address it joined at, so it is
// refused everywhere else; and a site or a path somebody added to the Caddyfile by hand is nowhere but in
// it. The relay itself may be such a path, put in before the install knew one: the file says at what name.
// Its address may have been changed in relay.env alone, and then the computers joined at that one while the
// answers still say the other: that file is asked first, since it is what the relay goes by.
function keepNames(st, answers) {
  const file = st.files[P.caddyfile]?.content, byHand = st.saved?.relay ? null : relayHostIn(file);
  const told = st.saved?.relay ? relayUrl(st.saved) : byHand && `https://${byHand}/relay`, set = relayUrlIn(st.files[P.relayEnv]?.content);
  const old = set || told, host = old && new URL(old).hostname;
  if (set && set !== told && answers.relay && set !== relayUrl(answers) && !answers.relaySaid) {
    throw new Error(`${P.relayEnv} was set by hand: the relay's address there is ${set}, and this would put ${relayUrl(answers)} in its place. `
      + `A computer that joined at the first would be refused at the second. Say which one it is:\n`
      + `    --relay-domain ${host}     keeps it as it is now\n    --relay-domain none${' '.repeat(Math.max(1, host.length + 1))}the relay goes by the pages' name`);
  }
  if (old && answers.relay && (st.machines || byHand) && old !== relayUrl(answers) && !answers.oldDomains.includes(host) && !answers.oldSaid) {
    throw new Error(`computers have joined the relay at ${old}, and each signs in with that address. Say what becomes of it:\n`
      + `    --old-domain ${host}     keeps it for them\n    --old-domain none${' '.repeat(Math.max(1, host.length + 1))}lets it go; they join again`);
  }
  const text = caddyfile(answers), next = new Set(hostsOf(text));
  const known = new Set([st.saved?.domain, st.saved?.relayDomain, ...(st.saved?.oldDomains || [])]);
  const lost = hostsOf(file).filter((h) => !next.has(h) && !known.has(h));
  if (lost.length) {
    throw new Error(`${P.caddyfile} also serves ${lost.join(', ')}, which no answer names, and this would write it away. `
      + `Give it as --relay-domain or --old-domain if it is one of those; if not, take it out of the file yourself first.`);
  }
  const ours = new Set([...pathsOf(text), ...(st.saved ? pathsOf(caddyfile(st.saved)) : [])]);
  const gone = pathsOf(file).filter((p) => !ours.has(p));
  if (gone.length) {
    throw new Error(`${P.caddyfile} also has ${gone.join(', ')}, which this install did not put there, and this would write it away. `
      + `${byHand ? 'The relay is kept with --relay. ' : ''}Anything else: take it out of the file yourself first.`);
  }
}

export function plan(ctx, st) {
  const { sys, answers, release, docker } = ctx;
  const steps = [];
  // Before any step: a unit whose ExecStart names a file the release does not have would be
  // installed, enabled and restarted forever (an older package run with a newer flag).
  if (answers.relay && !release.list.includes(RELEASE_SCRIPTS.relay)) {
    throw new Error(`${RELEASE_SCRIPTS.relay} is not in this package, so there is no relay to run (an older package? npx ghostfleet-cli@latest install --relay)`);
  }
  keepNames(st, answers);
  if (answers.spaceDisk && !st.disk?.ok) {
    throw new Error(st.disk ? `--space-disk ${answers.spaceDisk}: ${st.disk.why || 'the disk for it is not there'}. Make it first, as root, with the size for everybody together:\n`
      + `    systemctl stop ghostfleet-caddy ghostfleet-team ghostfleet-provisioner\n    ${P.current}/${RELEASE_SCRIPTS.disk} setup 40G --move\n`
      + '  (on a new VM, install without --space-disk, do that, and run the install again with it)'
      : `--space-disk: ${RELEASE_SCRIPTS.disk} is not in this package, so Docker would refuse every person's space`);
  }

  steps.push(...userSteps(ctx, st));

  // ── directories ──
  const dirs = [
    [P.etc, MODES.etc], [P.opt, MODES.opt], [P.releases, MODES.opt],
    [P.varLib, MODES.varLib], [P.teamData, MODES.teamData], [P.caddyData, MODES.caddyData],
    ...(answers.https === 'private' ? [[P.tls, MODES.tls]] : []),
    ...(answers.relay ? [[P.relayData, MODES.relayData]] : []),
  ];
  for (const [p, spec] of dirs) {
    const s = fileStep(ctx, st, { p, spec, dir: true });
    if (s) steps.push(s);
  }

  // ── secrets: made once, kept across every re-run ──
  const kept = (cur) => (cur ? '(kept: the one already there, not shown)' : `(${SECRET_BYTES} random bytes, hex, made now, not shown)`);
  for (const [p, spec, label, touches] of [
    [P.provToken, MODES.provToken, 'the provisioner token', ['ghostfleet-provisioner', 'ghostfleet-team']],
    [P.teamKey, MODES.teamKey, 'the Team key (encrypts the company API key)', ['ghostfleet-team']],
    ...(hasDoor(answers) ? [[P.doorToken, MODES.doorToken, 'the token of the relay\'s door', [DOOR_SERVICE, 'ghostfleet-team']]] : []),
  ]) {
    const s = fileStep(ctx, st, { p, spec, label, secret: kept, touches, content: null });
    if (s) steps.push(s);
  }

  // ── the release ──
  const relDir = `${P.releases}/${release.id}`;
  const newRelease = !st.release.have;
  if (newRelease) {
    const partial = `${P.releases}/.${release.id}.partial`;
    const s = step('release', '+', `release ${release.id}: ${release.list.length} files → ${relDir} (root, 0755, read-only)`, {
      touches: ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', ...servicesFor(answers).filter((s) => s === RELAY_SERVICE || s === DOOR_SERVICE)],
      cmds: [['copy', ctx.pkgRoot, partial], ...webBuildCmds(docker, partial), ['rename', partial, relDir]],
    });
    s.run = async () => {
      sys.rm(partial);
      copyRelease(sys, ctx.pkgRoot, partial, release.list);
      await webBuild(ctx, partial);
      sealTree(sys, partial);
      sys.rename(partial, relDir);
    };
    steps.push(s);
  }

  // Whom the spaces ask for names. The script writes it from what this machine uses, or says that it has
  // to be chosen; its unit cannot, because it may write nowhere. Before the image, which takes minutes.
  if (!st.files[P.spaceResolv]) {
    const script = `${relDir}/${RELEASE_SCRIPTS.firewall}`;
    steps.push(step('release', '+', `${P.spaceResolv}: the name servers of the spaces, by ${script} apply`, {
      cmds: [[script, 'apply']], path: P.spaceResolv, touches: ['ghostfleet-firewall'],
      run: async () => {
        const r = sys.run(sys.at(script), ['apply']);
        if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim());
      },
    }));
  }

  // The space image: built from the release, and again whenever the image the config names
  // is gone (pruned by hand, say), but never just because the installer ran again.
  const buildImage = newRelease || !st.spaceImage;
  if (buildImage) {
    const script = `${relDir}/${RELEASE_SCRIPTS.spaceBuild}`;
    const s = step('release', '+', `the space image: ${script}${st.imageRef && !st.spaceImage ? `   (${st.imageRef} is not in Docker)` : ''}`, {
      touches: ['ghostfleet-provisioner'],
      cmds: [[script]],
    });
    s.run = async () => { ctx.image = buildSpace(ctx, relDir); };
    steps.push(s);
  }
  ctx.image = buildImage ? null : st.imageId;

  // The sandbox every space runs in, before the provisioner that starts them. It is the release's own
  // script, so it runs from where the release will stay.
  if (st.sandbox && !st.sandbox.ok) {
    const script = `${relDir}/${RELEASE_SCRIPTS.gvisor}`;
    steps.push(step('release', '+', `the sandbox a space runs in: ${script} install   (${st.sandbox.why})`, {
      cmds: [[script, 'install']],
      run: async () => mustRun(sys, 'sh', [sys.at(script), 'install']),
    }));
  }

  // ── config files ──
  const subnets = st.provCfg?.subnets || '';
  const provContent = () => provisionerJson({ image: ctx.image, docker, spaceDisk: answers.spaceDisk, subnets });
  const provDisplay = provisionerJson({ image: buildImage ? '<the image id build.sh prints last: sha256:…>' : st.imageId, docker, spaceDisk: answers.spaceDisk, subnets });
  const files = [
    { p: P.provJson, spec: MODES.provJson, content: buildImage ? undefined : provDisplay, lazy: buildImage ? provContent : null, display: provDisplay, touches: ['ghostfleet-provisioner'] },
    { p: P.teamEnv, spec: MODES.teamEnv, content: teamEnv(answers), touches: ['ghostfleet-team'] },
    { p: P.caddyfile, spec: MODES.caddyfile, content: caddyfile(answers), touches: ['ghostfleet-caddy'] },
    ...(answers.relay ? [{ p: P.relayEnv, spec: MODES.relayEnv, content: relayEnv(answers), touches: [RELAY_SERVICE, ...(hasDoor(answers) ? [DOOR_SERVICE] : [])] }] : []),
  ];
  if (answers.https === 'private') {
    files.push({ p: P.cert, spec: MODES.cert, content: answers.certPem, touches: ['ghostfleet-caddy'] });
    files.push({ p: P.key, spec: MODES.key, content: answers.keyPem, touches: ['ghostfleet-caddy'],
      secret: () => `(the private key from ${answers.keyFrom || 'the last install'}, ${Buffer.byteLength(answers.keyPem)} bytes, not shown)` });
  }
  for (const f of files) {
    if (f.lazy) {
      // Its content is the image build's answer, so it is always written after a build.
      const s = step('files', st.files[f.p] ? '~' : '+', `${f.p}   ${f.spec.owner}:${f.spec.group} ${octal(f.spec.mode)}   (names the image just built)`,
        { detail: f.display, touches: f.touches, path: f.p });
      s.run = async () => {
        sys.write(f.p, f.lazy(), f.spec.mode);
        const ids = idsOf(sys, f.spec.owner, f.spec.group);
        sys.chown(f.p, ids.uid, ids.gid);
      };
      steps.push(s);
      continue;
    }
    const s = fileStep(ctx, st, f);
    if (s) steps.push(s);
  }
  // Public now, private before: the certificate and key it no longer uses go.
  if (answers.https !== 'private') {
    for (const p of [P.cert, P.key, P.tls]) {
      if (st.files[p]) steps.push(step('files', '-', `${p}   (HTTPS is public now; Caddy gets its own certificate)`,
        { touches: ['ghostfleet-caddy'], run: async () => sys.rm(p) }));
    }
  }

  // ── the current release ──
  const target = `releases/${release.id}`;
  if (st.release.current !== target) {
    const s = step('release', st.release.current ? '~' : '+', `${P.current} → ${target}${st.release.current ? `   (was ${st.release.current})` : ''}`,
      { touches: ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', ...servicesFor(answers).filter((s) => s === RELAY_SERVICE || s === DOOR_SERVICE)], cmds: [['ln', '-sfn', target, P.current]] });
    s.run = async () => sys.symlink(target, P.current);
    steps.push(s);
  }
  // Keep this release and the one before it; anything older, and any half-made one, goes.
  // Which one was before is known only to the run that changes it. A later one takes the newest of the others:
  // it took them all, so that a second run, made to see that nothing was left to do, removed the way back.
  const age = (r) => sys.lstat(`${P.releases}/${r}`)?.mtimeMs || 0;
  const prev = st.release.current !== target ? st.release.current?.replace(/^releases\//, '')
    : st.release.all.filter((r) => r !== release.id && !r.endsWith('.partial')).sort((a, b) => age(b) - age(a))[0];
  for (const r of st.release.all) {
    if (r === release.id || r === prev) continue;
    steps.push(step('release', '-', `${P.releases}/${r}   (${r.endsWith('.partial') ? 'left half-made by an earlier run' : 'an older release'})`,
      { run: async () => sys.rm(`${P.releases}/${r}`) }));
  }

  // ── Docker objects Caddy needs ──
  if (!st.caddyImage) {
    steps.push(step('docker', '+', `pull ${CADDY_IMAGE}`, { cmds: [[docker, 'pull', CADDY_IMAGE]], touches: ['ghostfleet-caddy'],
      run: async () => mustRun(sys, docker, ['pull', CADDY_IMAGE], { stdio: 'inherit' }) }));
  }
  if (!st.caddyVolume) {
    const args = caddyVolumeArgs();
    steps.push(step('docker', '+', `volume ${CADDY_VOLUME} (label ${LABEL}): Caddy's certificates and state, kept in ${P.caddyData}`,
      { cmds: [[docker, ...args]], touches: ['ghostfleet-caddy'], run: async () => mustRun(sys, docker, args) }));
  } else if (st.caddyVolume.device !== P.caddyData) {
    // Not removed here: it may hold certificates, and it may not be this installer's at all.
    throw new Error(`a Docker volume named ${CADDY_VOLUME} is already here, and it keeps its data somewhere other than `
      + `${P.caddyData}, the one place Caddy can write. Remove it (stop ghostfleet-caddy first if it runs: `
      + `systemctl stop ghostfleet-caddy; docker volume rm ${CADDY_VOLUME}), then run this again.`);
  }

  // ── the relay or its door, turned off: service and settings go, the list of machines stays ──
  const off = [[DOOR_SERVICE, hasDoor(answers), answers.relay ? '--no-hosted' : '--no-relay', P.doorToken], [RELAY_SERVICE, answers.relay, '--no-relay', P.relayEnv]].filter(([, on]) => !on);
  for (const [svc, , why] of off) {
    const cur = st.services[svc] || {};
    if (cur.active) steps.push(step('services', '-', `stop ${svc}   (${why})`, { cmds: [['systemctl', 'stop', `${svc}.service`]],
      run: async () => mustRun(sys, 'systemctl', ['stop', `${svc}.service`]) }));
    if (cur.enabled) steps.push(step('services', '-', `disable ${svc}`, { cmds: [['systemctl', 'disable', `${svc}.service`]],
      run: async () => mustRun(sys, 'systemctl', ['disable', `${svc}.service`]) }));
  }
  // ── a server for people changes two services of the machine: how long the system's log keeps, and what Docker waits for ──
  const dropIn = (p, content) => {
    if (!answers.hosted) return st.files[p] ? step('files', '-', `${p}   (--no-hosted)`, { path: p, run: async () => rmDropIn(sys, p) }) : null;
    const s = fileStep(ctx, st, { p, spec: MODES.dropIn, content });
    if (s) { const put = s.run; s.run = async () => { sys.mkdir(path.dirname(p), 0o755); await put(); }; }
    return s;
  };
  const journal = dropIn(P.journalConf, journalConf()), walls = dropIn(P.dockerWalls, dockerWalls());
  if (journal) {
    steps.push(journal, step('services', '~', 'restart systemd-journald   (its settings changed; the log it has stays)', { cmds: [['systemctl', 'restart', 'systemd-journald.service']],
      run: async () => mustRun(sys, 'systemctl', ['restart', 'systemd-journald.service']) }));
  }

  let unitsChanged = !!walls;
  if (walls) steps.push(walls);
  // A relay put in by hand between two releases, which the one of this release takes the place of. That file
  // goes over the unit: left there, this release would be on the disk and the other relay would go on running,
  // and nothing would say so. Its folder stays: an older release put back has to be started with it again.
  if (st.files[P.relayFix]) {
    unitsChanged = true;
    steps.push(step('units', '-', `${P.relayFix}   (this release's own relay runs again)`,
      { path: P.relayFix, touches: [RELAY_SERVICE], run: async () => rmDropIn(sys, P.relayFix) }));
  }
  for (const [svc, , why, file] of off) {
    for (const p of [unitPath(svc), file]) {
      if (!st.files[p]) continue;
      if (p !== file) unitsChanged = true;
      steps.push(step(p === file ? 'files' : 'units', '-', `${p}   (${why}${svc === RELAY_SERVICE ? `; ${P.relayData} and its machines are kept` : ''})`,
        { path: p, run: async () => sys.rm(p) }));
    }
  }

  // ── units ──
  const unitText = units({ docker, https: answers.https, relay: answers.relay, hosted: answers.hosted, subnets });
  for (const svc of servicesFor(answers)) {
    const s = fileStep(ctx, st, { p: unitPath(svc), spec: MODES.unit, content: unitText[svc], touches: [svc] });
    if (s) { s.group = 'units'; steps.push(s); unitsChanged = true; }
  }
  if (unitsChanged) steps.push(step('units', '~', 'systemctl daemon-reload', { cmds: [['systemctl', 'daemon-reload']],
    run: async () => mustRun(sys, 'systemctl', ['daemon-reload']) }));

  // ── services: enabled, running, and restarted when something they read changed ──
  const touched = new Set(steps.flatMap((s) => s.touches));
  for (const svc of servicesFor(answers)) {
    const cur = st.services[svc];
    if (!cur.enabled) steps.push(step('services', '+', `enable ${svc} (starts at boot)`, { cmds: [['systemctl', 'enable', `${svc}.service`]],
      run: async () => mustRun(sys, 'systemctl', ['enable', `${svc}.service`]) }));
    if (!cur.active) steps.push(step('services', '+', `start ${svc}`, { cmds: [['systemctl', 'start', `${svc}.service`]],
      run: async () => mustRun(sys, 'systemctl', ['start', `${svc}.service`]) }));
    else if (touched.has(svc)) steps.push(step('services', '~', `restart ${svc}   (${steps.filter((s) => s.touches.includes(svc)).map((s) => s.path || s.group).filter((v, i, a) => a.indexOf(v) === i).join(', ')} changed)`,
      { cmds: [['systemctl', 'restart', `${svc}.service`]], run: async () => mustRun(sys, 'systemctl', ['restart', `${svc}.service`]) }));
  }

  // ── the first admin, once ──
  if (!st.saved?.invited) {
    steps.push(step('admin', '+', `an invite link for the first admin, "${answers.admin}", printed once at the end`, {
      cmds: [reinviteCommand(answers.admin)],
      admin: true,
    }));
  }

  // The answers, so the next bare run is this one again. Written last, by apply(), with
  // `invited` as the invite step left it; nothing in it is secret.
  const savedWant = stateJson({ ...answers, invited: !!st.saved?.invited });
  const sv = fileStep(ctx, st, { p: P.state, spec: MODES.state, content: savedWant });
  if (sv) { sv.text = `${P.state}   root:root 0600   (the answers, for the next run)`; sv.state = true; steps.push(sv); }

  return steps;
}

// trustedProxies only when there is a list, so an install without one keeps the file it had.
// relay the same way: an install that never had it keeps the file it had.
// Everything else the same way: only what was asked for is written down.
const SAVED = ['trustedProxies', 'relay', 'relayDomain', 'oldDomains', 'hosted', 'trial', 'contact', 'privacyUrl', 'maxPeople', 'spaceDisk'];
export const stateJson = (a) => JSON.stringify({ domain: a.domain, https: a.https, admin: a.admin,
  ...Object.fromEntries(SAVED.filter((k) => (Array.isArray(a[k]) ? a[k].length : a[k])).map((k) => [k, a[k]])), invited: !!a.invited }, null, 2) + '\n';

// Its folder goes too when nothing else is in it: the install made it.
export function rmDropIn(sys, p) {
  sys.rm(p);
  const dir = path.dirname(p);
  if (sys.exists(dir) && !sys.readdir(dir).length) sys.rm(dir);
}

function mustRun(sys, cmd, args, opts = {}) {
  const r = sys.run(cmd, args, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})${r.stderr ? `: ${r.stderr.trim().split('\n').slice(-3).join(' / ')}` : ''}`);
  return r;
}

// ── the Team web: built in a pinned node container, so the VM needs no pnpm ───────────────
// No image is built and no host path is mounted: the tree goes in with `docker cp`, the build
// runs, and only web/dist comes back out. A bind mount would be written by the container's
// root, which userns-remap makes an unprivileged host uid that cannot write a root-owned dir.
function webBuildCmds(docker, dir) {
  const sh = `corepack ${PNPM} install --frozen-lockfile && corepack ${PNPM} run build`;
  return [
    [docker, 'create', '--name', WEB_BUILD_CONTAINER, '--label', LABEL, '--workdir', '/src/ee/team',
      '--env', 'COREPACK_ENABLE_DOWNLOAD_PROMPT=0', '--env', 'CI=1', NODE_IMAGE, 'sh', '-c', sh],
    [docker, 'cp', `${dir}/.`, `${WEB_BUILD_CONTAINER}:/src`],
    [docker, 'start', '--attach', WEB_BUILD_CONTAINER],
    [docker, 'cp', `${WEB_BUILD_CONTAINER}:/src/ee/team/web/dist`, `${dir}/ee/team/web/dist`],
    [docker, 'rm', '--force', WEB_BUILD_CONTAINER],
  ];
}

async function webBuild(ctx, dir) {
  const { sys, docker, out } = ctx;
  if (!sys.exists(`${dir}/ee/team/package.json`)) throw new Error('this package has no ee/team: the Team server and its web cannot be installed from it');
  sys.run(docker, ['rm', '--force', WEB_BUILD_CONTAINER]);          // one an interrupted run left
  const hadNode = sys.run(docker, ['image', 'inspect', NODE_IMAGE]).status === 0;
  out(`  building the Team web in ${NODE_IMAGE.split('@')[0]} (pinned) …`);
  const cmds = webBuildCmds(docker, sys.at(dir));
  try {
    for (const [cmd, ...args] of cmds.slice(0, -1)) {
      mustRun(sys, cmd, args, args[0] === 'start' || args[0] === 'create' ? { stdio: 'inherit' } : {});
    }
  } finally {
    sys.run(docker, ['rm', '--force', WEB_BUILD_CONTAINER]);
    // The node image was only for this build; one the VM had already is left alone.
    if (!hadNode) sys.run(docker, ['image', 'rm', NODE_IMAGE]);
  }
  if (!sys.exists(`${dir}/ee/team/web/dist/index.html`)) throw new Error('the Team web build finished without ee/team/web/dist/index.html');
}

// Everything in the release root-owned, nothing writable but by root.
function sealTree(sys, dir) {
  const walk = (p) => {
    const st = sys.lstat(p);
    if (!st || st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      sys.chmod(p, 0o755); sys.chown(p, 0, 0);
      for (const e of sys.readdir(p)) walk(`${p}/${e}`);
    } else {
      sys.chmod(p, st.mode & 0o111 ? 0o755 : 0o644); sys.chown(p, 0, 0);
    }
  };
  walk(dir);
}

// ── the space image: the sub-lead's build.sh, whose last stdout line is the image id ──────
function buildSpace(ctx, relDir) {
  const { sys, docker, out } = ctx;
  const script = `${relDir}/${RELEASE_SCRIPTS.spaceBuild}`;
  if (!sys.exists(script)) throw new Error(`${RELEASE_SCRIPTS.spaceBuild} is not in this package, so there is no space image to build`);
  out(`  building the space image (${RELEASE_SCRIPTS.spaceBuild}) …`);
  const r = sys.run(sys.at(script), [], {
    cwd: sys.at(relDir), stream: true,
    env: { ...process.env, PATH: process.env.PATH || SYSTEMD_PATH, GHOSTFLEET_ROOT: sys.at(relDir), DOCKER: docker },
  });
  const lines = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const id = lines[lines.length - 1] || '';
  if (r.status !== 0) throw new Error(`the space image build failed (exit ${r.status})`);
  if (!IMAGE_ID.test(id)) throw new Error(`the space image build's last line is not an image id (sha256:<64 hex>): "${id.slice(0, 80)}"`);
  return id;
}

// ── doing it ──────────────────────────────────────────────────────────────────────────────
export async function apply(ctx, steps) {
  const { out } = ctx;
  for (const s of steps) {
    if (s.admin || s.state) continue;
    out(`  ${s.mark} ${s.text}`);
    if (s.run) await s.run();
  }
}

// After the services are up: the Team server answers on loopback, and through Caddy on 443
// under the public name with the certificate it was given.
export async function verify(ctx) {
  const { sys, answers, out } = ctx;
  const problems = [];
  let health = null;
  for (let i = 0; i < 60; i++) {
    health = await sys.httpGet(`http://127.0.0.1:${TEAM_PORT}/api/health`, { headers: { host: '127.0.0.1' } });
    if (health.status === 200) break;
    await sys.sleep(1000);
  }
  if (health?.status === 200) out(`  ✓ the Team server answers on 127.0.0.1:${TEAM_PORT}`);
  else problems.push(`the Team server did not answer on 127.0.0.1:${TEAM_PORT} (${health?.error || health?.status}); see: journalctl -u ghostfleet-team -n 50`);

  for (const svc of servicesFor(answers)) {
    if (sys.run('systemctl', ['is-active', '--quiet', `${svc}.service`]).status !== 0) {
      problems.push(`${svc} is not running; see: journalctl -u ${svc} -n 50`);
    }
  }
  // The relay answers 404 to anything that is not a WebSocket upgrade on its two paths, so a
  // 404 from it is it listening.
  if (answers.relay) {
    let r = null;
    for (let i = 0; i < 30; i++) {
      r = await sys.httpGet(`http://127.0.0.1:${RELAY_PORT}/`, { headers: { host: '127.0.0.1' } });
      if (r.status === 404) break;
      await sys.sleep(1000);
    }
    // And it is the one of this release: a file beside its unit can start another, which answers just the same.
    const show = (p) => sys.run('systemctl', ['show', `--property=${p}`, '--value', `${RELAY_SERVICE}.service`]).stdout.trim();
    const runs = (sys.readText(`/proc/${show('MainPID')}/cmdline`) || '').split('\0').filter(Boolean);
    if (r?.status === 404 && runs.some((a) => a.startsWith(`${P.current}/`))) out(`  ✓ the relay answers on 127.0.0.1:${RELAY_PORT}, and it is this release's`);
    else if (r?.status === 404) problems.push(`the relay that runs is not this release's but "${runs.join(' ') || '?'}"; see what starts it: systemctl cat ${RELAY_SERVICE}`);
    else problems.push(`the relay did not answer on 127.0.0.1:${RELAY_PORT} (${r?.error || r?.status}); see: journalctl -u ${RELAY_SERVICE} -n 50`);
  }

  // The door is a socket in a folder of the Team server's group, and asked for as the Team server.
  if (hasDoor(answers)) {
    const ids = idsOf(sys, USERS.team, GROUP), open = () => sys.run('/usr/bin/test', ['-w', P.doorSocket], { uid: ids?.uid, gid: ids?.gid, cwd: '/' }).status === 0;
    let there = open();
    for (let i = 0; i < 10 && !there; i++) { await sys.sleep(1000); there = open(); }
    if (there) out('  ✓ the Team server reaches the relay\'s door');
    else problems.push(`the Team server cannot reach the relay's door (${P.doorSocket}); see: journalctl -u ${DOOR_SERVICE} -n 50`);
  }

  let tlsr = null;
  for (let i = 0; i < 30; i++) {
    tlsr = await sys.httpsGet(answers.domain, '/api/health');
    if (tlsr.status === 200) break;
    await sys.sleep(1000);
  }
  if (answers.https === 'private') {
    const want = new crypto.X509Certificate(answers.certPem).fingerprint256;
    if (tlsr?.status === 200 && tlsr.fingerprint256 === want) out(`  ✓ https://${answers.domain}/ answers through Caddy with the certificate given`);
    else if (tlsr?.status === 200) problems.push(`https://${answers.domain}/ answers, but with another certificate (${tlsr.fingerprint256})`);
    else problems.push(`https://${answers.domain}/ did not answer on 443 (${tlsr?.error || tlsr?.status}); see: journalctl -u ghostfleet-caddy -n 50`);
  } else if (tlsr?.status === 200) {
    out(`  ✓ https://${answers.domain}/ answers through Caddy`);
  } else {
    // Not a failure: the certificate comes once the name points here and 80/443 are reachable.
    out(`  … https://${answers.domain}/ is not answering yet: Caddy asks Let's Encrypt for its certificate once ${answers.domain} points at this VM and ports 80 and 443 reach it. Watch: journalctl -u ghostfleet-caddy -f`);
  }

  // The other names, asked of Caddy as a browser would: the relay's own answers 404 to a page, and an
  // old one sends it on. Not a failure yet on public HTTPS, where the certificate comes later. After the
  // first name, which is waited for: Caddy was started again a moment ago and may not listen yet.
  for (const name of hostsOf(caddyfile(answers)).filter((h) => h !== answers.domain)) {
    const want = name === answers.relayDomain ? 404 : 302, r = await sys.httpsGet(name, '/');
    if (r.status === want) out(`  ✓ https://${name}/ ${want === 404 ? 'has the relay and nothing else' : `sends people to https://${answers.domain}/`}`);
    else if (r.status || answers.https === 'private') problems.push(`https://${name}/ answered ${r.status || r.error} and not ${want}; see: journalctl -u ghostfleet-caddy -n 50`);
    else out(`  … https://${name}/ is not answering yet: it needs its name to point at this VM, as ${answers.domain} does`);
  }
  return problems;
}

// The first admin's invite, made by the Team server's own console as its own user, with
// exactly the environment the service gets.
export function inviteAdmin(ctx) {
  const { sys, answers } = ctx;
  const env = { PATH: SYSTEMD_PATH, HOME: P.teamData };
  for (const line of (sys.readText(P.teamEnv) || '').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  const ids = idsOf(sys, USERS.team, GROUP);
  const r = sys.run('/usr/bin/env', ['node', `${P.current}/${RELEASE_SCRIPTS.adminCli}`, 'invite-admin', answers.admin],
    { env, uid: ids?.uid, gid: ids?.gid, cwd: '/' });
  const link = /https:\/\/\S+/.exec(r.stdout)?.[0] || null;
  return { ok: r.status === 0 && !!link, link, output: `${r.stdout}${r.stderr}`.trim() };
}

const console_ = (verb, name, more = '') =>
  `sudo -u ${USERS.team} sh -c 'set -a; . ${P.teamEnv}; exec node ${P.current}/${RELEASE_SCRIPTS.adminCli} ${verb} "$0"${more}' ${JSON.stringify(name)}`;
export const reinviteCommand = (admin, { another = false } = {}) => console_('invite-admin', admin, another ? ' --another' : '');
export const makeCodeCommand = (label) => console_('make-code', label);

// ── printing ──────────────────────────────────────────────────────────────────────────────
// The install's plan reads by kind (apply() then prints each step in the order it runs);
// the uninstall's reads in the order it runs, which is the order that matters there.
export const INSTALL_GROUPS = ['users', 'directories', 'files', 'release', 'docker', 'units', 'services', 'admin'];
export const UNINSTALL_GROUPS = ['services', 'units', 'docker', 'firewall', 'files', 'users'];
export function printPlan(out, steps, { full = false, groups = INSTALL_GROUPS } = {}) {
  const unknown = steps.filter((s) => !groups.includes(s.group));
  if (unknown.length) throw new Error(`plan step in no printed group: ${unknown[0].group}`);
  for (const g of groups) {
    const in_ = steps.filter((s) => s.group === g);
    if (!in_.length) continue;
    out(`\n  ${g}`);
    for (const s of in_) {
      out(`    ${s.mark} ${s.text}`);
      if (!full) continue;
      if (s.detail) for (const l of String(s.detail).replace(/\n$/, '').split('\n')) out(`        │ ${l}`);
      for (const c of s.cmds) out(`        $ ${typeof c === 'string' ? c : c.map(shq).join(' ')}`);
    }
  }
}

const shq = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) || a.startsWith('$(') ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);

export { caddyRun, sha };
