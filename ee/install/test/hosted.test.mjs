// A server for people and not for a company, on a fake VM (docs/ghosts-team.md §5): its settings, a
// name of its own for the relay, the door between the two, and an upgrade over a pilot whose one
// computer signed its name into every sign-in. Each row that adds something also asks that an
// install without the new flags is the one it always was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from '../cli.mjs';
import { hostsOf } from '../lib/layout.mjs';
import { fakeVM, fixturePackage, makeCert, mutating, runMain, scratch, DOMAIN } from './helpers/fake.mjs';

const pkg = fixturePackage(scratch('pkg-hosted')), hostPkg = fixturePackage(scratch('pkg-host'), { host: true });
const APP = 'app.acme.example', RELAY = 'relay.acme.example', DATA = '/var/lib/ghostfleet/relay';
const COMPANY = ['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana'];
const HOSTED = ['--domain', APP, '--https', 'public', '--admin', 'Ana', '--relay', '--relay-domain', RELAY, '--hosted', '--contact', 'hello@acme.example'];
const install = (vm, args, extra) => runMain(main, vm, ['install', ...args], { pkgRoot: pkg, ...extra });
const cmdline = (c) => `${path.basename(c.cmd)} ${c.args.join(' ')}`;
const did = (r) => mutating(r.calls).map(cmdline).filter((c) => !c.includes('invite-admin'));
const read = (vm, f) => vm.sys.readText(`/etc/ghostfleet/${f}`);
const saved = (vm) => JSON.parse(read(vm, 'install.json'));
async function on(t, name, args, extra) {
  const vm = fakeVM({ name }); t.after(() => vm.cleanup());
  if (args) { const r = await install(vm, [...args, '--yes'], extra); assert.equal(r.code, 0, `${r.out}\n${r.err}`); vm.first = r; }
  return vm;
}
const refused = async (vm, args, why, extra) => {
  const before = vm.snapshot(), r = await install(vm, [...args, '--yes'], extra);
  assert.notEqual(r.code, 0, args.join(' ')); assert.match(r.err, why);
  assert.deepEqual([did(r), vm.snapshot()], [[], before], 'and nothing was changed');
  return r;
};
const ONE = '{"v":1,"machines":{"m":{"pub":"k","label":"laptop"}},"invites":[]}\n';

test('a server for people: its settings, the relay at a name of its own, and a door between the two', async (t) => {
  const vm = await on(t, 'hosted', [...HOSTED, '--privacy-url', 'https://acme.example/privacy/spaces', '--max-people', '12', '--trial']);
  assert.equal(read(vm, 'team.env'), ['GFW_SPACES=1', 'GFW_DATA=/var/lib/ghostfleet/team', 'GFW_PORT=8790', 'GFW_BIND=127.0.0.1', `GFW_HOSTS=${APP}`,
    `GFW_PUBLIC_ORIGIN=https://${APP}`, 'GFW_TRUST_PROXY=1', 'GFW_PROVISIONER_SOCKET=/run/ghostfleet-prov/provisioner.sock', 'GFW_PROVISIONER_TOKEN_FILE=/etc/ghostfleet/provisioner.token',
    'GFW_HOSTED=1', 'GFW_RETENTION_DAYS=30', 'GFW_TRIAL=1', 'GFW_CONTACT=mailto:hello@acme.example', 'GFW_PRIVACY_URL=https://acme.example/privacy/spaces', 'GFW_MAX_PEOPLE=12',
    'GFW_RELAY_SOCKET=/run/ghostfleet-relay-door/team/door.sock', 'GFW_RELAY_TOKEN_FILE=/etc/ghostfleet/relay-door.token', 'GHOSTFLEET_HOME=/opt/ghostfleet/current', ''].join('\n'));
  assert.match(read(vm, 'relay.env'), new RegExp(`^GFR_URL=https://${RELAY}/relay\nGFR_DATA=`), 'the address machines are given, and no other');
  assert.deepEqual([vm.ownerName('/etc/ghostfleet/relay-door.token'), vm.mode('/etc/ghostfleet/relay-door.token')], ['ghostfleet-relay:ghostfleet', '0440']);
  assert.match(read(vm, 'relay-door.token'), /^[0-9a-f]{64}\n$/);
  assert.deepEqual(Object.entries(vm.world.groups).filter(([, g]) => g.members.includes('ghostfleet-relay')).map(([n]) => n), [], 'the relay\'s user is still in no group of the install\'s');

  const text = vm.sys.readText('/etc/systemd/system/ghostfleet-relay-door.service'), unit = new Set(text.split('\n'));
  for (const l of ['User=ghostfleet-relay', 'Group=ghostfleet-relay', 'EnvironmentFile=/etc/ghostfleet/relay.env',
    'Environment=GFR_DOOR_SOCKET=/run/ghostfleet-relay-door/team/door.sock GFR_DOOR_TOKEN_FILE=/etc/ghostfleet/relay-door.token',
    'RuntimeDirectory=ghostfleet-relay-door', 'RuntimeDirectoryMode=0711', 'ExecStartPre=+/usr/bin/install -d -o ghostfleet-relay -g ghostfleet -m 0710 /run/ghostfleet-relay-door/team',
    'ExecStart=/usr/bin/env node /opt/ghostfleet/current/ee/relay/door.mjs', `ReadWritePaths=${DATA}`, 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'CapabilityBoundingSet=',
    'IPAddressDeny=any', 'RestrictAddressFamilies=AF_UNIX', 'WantedBy=multi-user.target']) assert.ok(unit.has(l), `door unit: ${l}`);
  assert.doesNotMatch(text, /AF_INET|SupplementaryGroups|IPAddressAllow/);
  assert.match(vm.sys.readText('/etc/systemd/system/ghostfleet-relay.service'), /^RestrictAddressFamilies=AF_INET AF_INET6$/m, 'and the relay itself opens no unix socket');
  assert.deepEqual([vm.world.units['ghostfleet-relay-door'].active, vm.world.units['ghostfleet-relay-door'].enabled], [true, true]);

  assert.match(vm.first.out, new RegExp(`relay: {2}https://${RELAY.replaceAll('.', '\\.')}/relay`));
  assert.match(vm.first.out, new RegExp(`✓ https://${RELAY}/ has the relay and nothing else`));
  assert.match(vm.first.out, /12 at most; they write to hello@acme\.example/);
  assert.match(vm.first.out, /sudo -u ghostfleet sh -c 'set -a; \. \/etc\/ghostfleet\/team\.env; exec node \/opt\/ghostfleet\/current\/ee\/team\/server\/admin-cli\.mjs make-code "\$0"' "<a label for yourself>"/);
  const again = await install(vm, []);
  assert.match(again.out, /Nothing to change/, `a run with no flags keeps every answer: ${again.out}`);
});

test('its Caddyfile: the pages at one name, the relay and nothing else at the other, and no request in Caddy\'s log', async (t) => {
  const vm = await on(t, 'hosted-caddy', HOSTED);
  const relay = '\thandle /relay/v1/* {\n\t\treverse_proxy 127.0.0.1:8791 {\n\t\t\theader_up -Cookie\n\t\t\theader_up -Authorization\n\t\t\theader_up X-Forwarded-For {remote_host}\n\t\t}\n\t}\n';
  assert.equal(read(vm, 'Caddyfile'), `# Written by \`npx ghostfleet-cli install\`; a re-run rewrites it.
{
\tadmin off
\tpersist_config off
\tlog {
\t\tformat filter {
\t\t\twrap json
\t\t\tfields {
\t\t\t\trequest delete
\t\t\t}
\t\t}
\t}
}

${APP} {
\treverse_proxy 127.0.0.1:8790 {
\t\theader_up X-Forwarded-For {remote_host}
\t}
}

${RELAY} {
${relay}\thandle {
\t\trespond 404
\t}
}
`);
  const company = await on(t, 'company-caddy', [...COMPANY, '--relay']);
  assert.doesNotMatch(read(company, 'Caddyfile'), /\tlog |respond 404/, 'a company\'s is as it was');
  assert.match(read(company, 'team.env'), /^GFW_SECRET_KEY_FILE=\/etc\/ghostfleet\/team\.key$/m);
  assert.doesNotMatch(read(company, 'team.env'), /HOSTED|CONTACT|RELAY/);
  assert.equal(company.sys.exists('/etc/systemd/system/ghostfleet-relay-door.service'), false);
  assert.deepEqual(Object.keys(saved(company)), ['domain', 'https', 'admin', 'relay', 'invited'], 'and its answers hold nothing new');
});

test('an upgrade over a pilot: its computer goes on at the old name, and the list of machines is not touched', async (t) => {
  const vm = await on(t, 'upgrade', [...COMPANY, '--relay']);
  vm.sys.write(`${DATA}/relay.json`, ONE, 0o600);
  const next = [...HOSTED];
  const no = await refused(vm, next, new RegExp(`computers have joined the relay at https://${DOMAIN}/relay`));
  assert.match(no.err, new RegExp(`--old-domain ${DOMAIN} `), 'with the words to say it in');

  const r = await install(vm, [...next, '--old-domain', DOMAIN, '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.match(read(vm, 'relay.env'), new RegExp(`^GFR_URL=https://${RELAY}/relay\nGFR_OLD_URLS=https://${DOMAIN}/relay\n`));
  assert.equal(vm.sys.readText(`${DATA}/relay.json`), ONE);
  assert.deepEqual(hostsOf(read(vm, 'Caddyfile')), [APP, RELAY, DOMAIN]);
  const old = read(vm, 'Caddyfile').split(`\n${DOMAIN} {\n`)[1];
  assert.match(old, /^\thandle \/relay\/v1\/\* \{\n\t\treverse_proxy 127\.0\.0\.1:8791 /);
  assert.ok(old.endsWith(`\thandle {\n\t\tredir https://${APP}{uri} 302\n\t}\n}\n`), old);
  assert.ok(!did(r).some((c) => /userdel|volume rm|provisioner|firewall/.test(c)), did(r).join('\n'));
  // The admin's passkey was made at the old name and opens nothing at the new one.
  assert.match(r.out, new RegExp(`The passkeys made at https://${DOMAIN} do not open https://${APP}`));
  assert.match(r.out, /invite-admin "\$0" --another' "Ana"/);
  const again = await install(vm, []);
  assert.match(again.out, /Nothing to change/); assert.doesNotMatch(again.out, /passkeys made at/);
  // Later, on somebody's word, it goes.
  const bye = await install(vm, ['--old-domain', 'none', '--yes']);
  assert.equal(bye.code, 0, bye.err); assert.doesNotMatch(bye.out, /passkeys made at/, 'the pages kept their name');
  assert.deepEqual(hostsOf(read(vm, 'Caddyfile')), [APP, RELAY]); assert.doesNotMatch(read(vm, 'relay.env'), /OLD/);
});

test('the relay moves and the pages stay: the machines go on at the name both had, on the same site', async (t) => {
  const vm = await on(t, 'relay-moves', [...COMPANY, '--relay']);
  // With nobody on the relay there is nothing to keep, and nothing is asked.
  assert.equal((await install(vm, ['--relay-domain', RELAY, '--yes'])).code, 0);
  assert.equal((await install(vm, ['--relay-domain', 'none', '--yes'])).code, 0);
  vm.sys.write(`${DATA}/relay.json`, ONE, 0o600);
  await refused(vm, ['--relay-domain', RELAY], /computers have joined the relay/);
  const r = await install(vm, ['--relay-domain', RELAY, '--old-domain', DOMAIN, '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(hostsOf(read(vm, 'Caddyfile')), [DOMAIN, RELAY], 'one site for the name, not two');
  assert.match(read(vm, 'Caddyfile').split(`\n${RELAY} {`)[0], /handle \/relay\/v1\/\* [\s\S]*handle \{\n\t\treverse_proxy 127\.0\.0\.1:8790/);
  assert.match(read(vm, 'relay.env'), new RegExp(`GFR_OLD_URLS=https://${DOMAIN}/relay\n`));
});

test('a relay put in by hand, which no answer of the install before knows: its computers are asked about just the same', async (t) => {
  const f = '/etc/ghostfleet/Caddyfile';
  const byHand = `\thandle /relay/v1/* {\n\t\treverse_proxy 127.0.0.1:8791\n\t}\n`;
  const made = async (name) => {
    const vm = await on(t, name, COMPANY);
    vm.sys.write(f, vm.sys.readText(f).replace(`${DOMAIN} {\n`, `${DOMAIN} {\n${byHand}`), 0o644);
    fs.mkdirSync(vm.sys.at(DATA), { recursive: true }); vm.sys.write(`${DATA}/relay.json`, ONE, 0o600);
    return vm;
  };
  const vm = await made('relay-by-hand');
  await refused(vm, HOSTED, new RegExp(`computers have joined the relay at https://${DOMAIN}/relay`));
  // And a run that says nothing of a relay would take the block out.
  await refused(vm, ['--trusted-proxies', '192.0.2.1'], /\/relay\/v1\/\*, which .* write it away[\s\S]*--relay/);
  const r = await install(vm, [...HOSTED, '--old-domain', DOMAIN, '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.equal(vm.sys.readText(`${DATA}/relay.json`), ONE);
  assert.match(read(vm, 'relay.env'), new RegExp(`GFR_OLD_URLS=https://${DOMAIN}/relay\n`));
  assert.match(read(vm, 'Caddyfile').split(`\n${DOMAIN} {\n`)[1], /^\thandle \/relay\/v1\/\* \{/);
  // The same name kept is nothing to ask about, and it can be turned off as any other.
  const same = await made('relay-by-hand-same');
  assert.equal((await install(same, ['--relay', '--yes'])).code, 0);
  assert.equal((await install(same, ['--no-relay', '--yes'])).code, 0);
  // Any other path of somebody's own, in a site of ours.
  const other = await on(t, 'path-by-hand', COMPANY);
  other.sys.write(f, other.sys.readText(f).replace(`${DOMAIN} {\n`, `${DOMAIN} {\n\trespond /status 200\n`), 0o644);
  await refused(other, ['--trusted-proxies', '192.0.2.1'], /\/status, which .* write it away/);
});

// The relay's address was changed on the machine, in relay.env, and the computer joined at the new one. The answers of
// the install before still say the old one, and nothing but that file knows better.
test('a relay whose address was set by hand: named, its computers stay joined, and no run puts the old one back in silence', async (t) => {
  const env = '/etc/ghostfleet/relay.env', byHand = (w) => `GFR_URL=${w}https://${RELAY}/relay${w}`;
  const made = async (name, w = '') => {
    const vm = await on(t, name, [...COMPANY, '--relay']);
    vm.sys.write(env, vm.sys.readText(env).replace(`GFR_URL=https://${DOMAIN}/relay`, byHand(w)), 0o640);
    vm.sys.write(`${DATA}/relay.json`, ONE, 0o600);
    return vm;
  };
  const vm = await made('set-by-hand'), was = vm.sys.readText(env), says = new RegExp(`set by hand[\\s\\S]*https://${RELAY}/relay[\\s\\S]*--relay-domain ${RELAY} `);
  // What it says is the way on, and nothing is written. `--old-domain none` was said of another name.
  for (const more of [[], ['--trusted-proxies', '192.0.2.1'], ['--old-domain', 'none'], ['--domain', APP, '--old-domain', DOMAIN], ['--old-domain', RELAY]]) {
    assert.doesNotMatch((await refused(vm, more, says)).err, new RegExp(`joined the relay at https://${DOMAIN}/|--old-domain`), 'nobody joined at the old one, and to keep the new one as an old one would turn the two round');
  }
  assert.equal(vm.sys.readText(env), was);
  // Also with nobody joined yet: somebody wrote it there.
  const empty = await made('set-by-hand-empty', '"'); empty.sys.write(`${DATA}/relay.json`, '{"v":1,"machines":{},"invites":{}}', 0o600);
  await refused(empty, ['--trusted-proxies', '192.0.2.1'], says);

  // Named, it is the address it had, and there is nobody to ask about at the old one: with the word that lets
  // the old one go, and without it.
  const plain = await made('set-by-hand-plain');
  assert.equal((await install(plain, ['--relay-domain', RELAY, '--yes'])).code, 0);
  assert.match(plain.sys.readText(env), new RegExp(`^GFR_URL=https://${RELAY}/relay\n`)); assert.deepEqual(hostsOf(read(plain, 'Caddyfile')), [DOMAIN, RELAY]);
  const r = await install(vm, [...HOSTED, '--old-domain', 'none', '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.match(vm.sys.readText(env), new RegExp(`^GFR_URL=https://${RELAY}/relay\n`)); assert.doesNotMatch(vm.sys.readText(env), /OLD/);
  assert.equal(vm.sys.readText(`${DATA}/relay.json`), ONE);
  assert.deepEqual(hostsOf(read(vm, 'Caddyfile')), [APP, RELAY]);
  assert.match((await install(vm, [])).out, /Nothing to change/, 'and from then on the answers know it');

  // To another name on purpose, it is asked as for any other: what becomes of those who joined.
  const other = await made('set-by-hand-away');
  await refused(other, ['--relay-domain', 'none'], new RegExp(`computers have joined the relay at https://${RELAY}/relay[\\s\\S]*--old-domain ${RELAY} `));
  assert.equal((await install(other, ['--relay-domain', 'none', '--old-domain', RELAY, '--yes'])).code, 0);
  assert.match(other.sys.readText(env), new RegExp(`^GFR_URL=https://${DOMAIN}/relay\nGFR_OLD_URLS=https://${RELAY}/relay\n`));
});

test('a site somebody added to the Caddyfile by hand is not written away', async (t) => {
  const vm = await on(t, 'by-hand', [...COMPANY, '--relay']);
  const f = '/etc/ghostfleet/Caddyfile';
  vm.sys.write(f, `${vm.sys.readText(f)}\n${RELAY} {\n\trespond "mine"\n}\n`, 0o644);
  await refused(vm, ['--trusted-proxies', '192.0.2.1'], new RegExp(`also serves ${RELAY.replaceAll('.', '\\.')}, which no answer names`));
  await refused(vm, [], /also serves/);
  const r = await install(vm, ['--relay-domain', RELAY, '--yes']);
  assert.equal(r.code, 0, `named, it is one of the answers: ${r.err}`);
  // The relay's own name, tried by hand before the install could give it one, with a certificate of its own.
  const own = await on(t, 'by-hand-relay', [...COMPANY, '--relay']);
  own.sys.write(f, `${own.sys.readText(f)}\n# The relay's own address.\n${RELAY} {\n\ttls /etc/ghostfleet/tls/relay-cert.pem /etc/ghostfleet/tls/relay-key.pem\n\thandle /relay/v1/* {\n\t\treverse_proxy 127.0.0.1:8791\n\t}\n\thandle {\n\t\trespond 404\n\t}\n}\n`, 0o644);
  own.sys.write(`${DATA}/relay.json`, ONE, 0o600);
  await refused(own, [...HOSTED.filter((x) => !['--relay-domain', RELAY].includes(x)), '--old-domain', DOMAIN], /also serves/);
  const up = await install(own, [...HOSTED, '--old-domain', 'none', '--yes']);
  assert.equal(up.code, 0, up.err); assert.deepEqual(hostsOf(read(own, 'Caddyfile')), [APP, RELAY]);
  assert.deepEqual(hostsOf('{\n\tadmin off\n}\n# note {\n(snippet) {\n}\na.example, b.example {\n\thandle {\n\t}\n}\nc.example {\n}\n'), ['a.example', 'b.example', 'c.example']);
});

test('--no-hosted takes the door out and gives the company\'s settings back byte for byte', async (t) => {
  const vm = await on(t, 'back', [...COMPANY, '--relay']), files = () => ['team.env', 'relay.env', 'Caddyfile', 'install.json'].map((f) => read(vm, f));
  const before = files();
  assert.equal((await install(vm, ['--hosted', '--contact', 'https://acme.example/help', '--yes'])).code, 0);
  assert.notDeepEqual(files(), before);
  const r = await install(vm, ['--no-hosted', '--contact', '', '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(files(), before);
  for (const f of ['/etc/systemd/system/ghostfleet-relay-door.service', '/etc/ghostfleet/relay-door.token']) assert.equal(vm.sys.exists(f), false, f);
  for (const c of ['systemctl stop ghostfleet-relay-door.service', 'systemctl disable ghostfleet-relay-door.service', 'systemctl daemon-reload']) assert.ok(did(r).includes(c), c);
  assert.ok(!did(r).includes('systemctl stop ghostfleet-relay.service'), 'the relay itself goes on');
});

test('answers that would not do are refused with a word on each, before anything is written', async (t) => {
  const vm = await on(t, 'answers'), base = HOSTED.slice(0, -1);
  for (const [args, why] of [
    [[...COMPANY, '--hosted'], /--hosted needs --contact/],
    [[...COMPANY, '--trial'], /--trial goes with --hosted/],
    [[...COMPANY, '--hosted', '--no-hosted', '--contact', 'a@acme.example'], /say opposite things/],
    [[...COMPANY, '--relay-domain', RELAY], /--relay-domain goes with --relay/],
    [[...COMPANY, '--relay', '--relay-domain', `${RELAY},x.example`], /--relay-domain is one name/],
    [[...COMPANY, '--old-domain', 'https://x.example'], /--old-domain: .* is not a host name/],
    [[...base, 'hello'], /--contact: "hello" is not a mail address or an https/],
    [[...base, 'a@acme.example$(id)'], /--contact/], [[...base, 'https://acme.example/$(id)'], /--contact/], [[...base, 'https://acme.example/;id'], /--contact/],
    [[...base, 'http://acme.example/'], /--contact/], [[...base, 'a@acme.example\nGFW_BIND=0.0.0.0'], /--contact/],
    [[...HOSTED, '--privacy-url', 'mailto:a@acme.example'], /--privacy-url: .* is not an https/], [[...HOSTED, '--privacy-url', 'https://acme.example/`id`'], /--privacy-url/],
    [[...HOSTED, '--max-people', 'ten'], /--max-people is how many/], [[...HOSTED, '--max-people', '-1'], /--max-people/],
    [[...HOSTED, '--space-disk', '4'], /--space-disk is a size/], [[...HOSTED, '--space-disk', '0g'], /--space-disk is a size/], [[...HOSTED, '--space-disk', '2000g'], /--space-disk is a size/],
  ]) await refused(vm, args, why);
});

test('team.env, sourced by a real shell as the printed commands do, gives back what was answered', async (t) => {
  const url = 'https://acme.example/a-b_c/d.html?x=1%20+y@z#who', vm = await on(t, 'shell', [...HOSTED.slice(0, -1), 'first.last+x@mail.acme.example', '--privacy-url', url]);
  const r = spawnSync('sh', ['-c', 'set -a; . "$0"; exec node -p "JSON.stringify([process.env.GFW_CONTACT, process.env.GFW_PRIVACY_URL])"', vm.sys.at('/etc/ghostfleet/team.env')], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), ['mailto:first.last+x@mail.acme.example', url], r.stderr);
});

const names = [APP, RELAY, DOMAIN], both = makeCert(scratch('certs'), APP, 30, [RELAY, DOMAIN]), one = makeCert(scratch('certs'), APP);
test('the name servers of the spaces: written before the first service, asked of nobody in silence, and kept', async (t) => {
  const vm = await on(t, 'names'), f = '/etc/ghostfleet/space-resolv.conf';
  vm.world.noNameServer = true;
  const bad = await install(vm, [...COMPANY, '--yes']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /names no name server a space could use\.[\s\S]*echo 'nameserver <address>' > \/etc\/ghostfleet\/space-resolv\.conf[\s\S]*And one line more\./, 'the script\'s own words, all of them');
  assert.ok(!did(bad).some((c) => /build\.sh|systemctl (start|enable)/.test(c)), 'said before the image is built, and no service was started');
  delete vm.world.noNameServer;
  const r = await install(vm, [...COMPANY, '--yes']), calls = did(r);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(calls.filter((c) => c === 'firewall.sh apply').length, 1);
  assert.ok(calls.indexOf('firewall.sh apply') < calls.findIndex((c) => c.startsWith('systemctl start')), calls.join('\n'));
  // Somebody's own choice stays.
  vm.sys.write(f, 'nameserver 198.51.100.7\n', 0o644);
  const again = await install(vm, []);
  assert.match(again.out, /Nothing to change/); assert.equal(vm.sys.readText(f), 'nameserver 198.51.100.7\n');
  // Loaded before Docker starts the spaces that were running: after it, each boot had them without walls.
  const unit = vm.sys.readText('/etc/systemd/system/ghostfleet-firewall.service');
  assert.match(unit, /^Before=docker\.service ghostfleet-provisioner\.service$/m); assert.doesNotMatch(unit, /^After=.*docker/m);
});

// "At no moment may a space be up without the firewall." Docker starts by itself the spaces that were running,
// whatever became of the unit before it; and a unit that takes the walls down when it stops takes them down
// at each upgrade, with everybody's space running. The boot itself is watched in test/rig/hosted.sh.
test('the check at the end: a name that is slow to answer is waited for, and a door the Team server cannot reach is said', async (t) => {
  const vm = await on(t, 'slow-names'), args = [...HOSTED, '--old-domain', DOMAIN, '--yes'];
  Object.assign(vm.world, { httpsSlow: 12, sockSlow: 3 });
  const r = await install(vm, args);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`✓ https://${RELAY.replaceAll('.', '\\.')}/ has the relay and nothing else`)); assert.match(r.out, /✓ https:\/\/ghosts\.acme\.example\/ sends people to/);
  vm.world.sockSlow = Infinity;
  const no = await install(vm, ['--trial', '--yes']);
  assert.equal(no.code, 1); assert.match(no.err, /✗ the Team server cannot reach the relay's door \(\/run\/ghostfleet-relay-door\/team\/door\.sock\); see: journalctl -u ghostfleet-relay-door -n 50/);
});

test('no space is up without its walls: not when they fail at boot, not at an upgrade, not while it is taken away', async (t) => {
  const f = '/etc/systemd/system/docker.service.d/ghostfleet-walls.conf', fw = '/opt/ghostfleet/current/ee/ghosts-team/net/firewall.sh';
  const vm = await on(t, 'walls', HOSTED);
  assert.equal(vm.sys.readText(f), `# Written by \`npx ghostfleet-cli install --hosted\`.\n[Service]\nExecStartPre=${fw} apply\n`, 'no walls, no Docker');
  const first = did(vm.first);
  assert.ok(first.includes('systemctl daemon-reload')); assert.ok(!first.some((c) => /(restart|start|stop) docker/.test(c)), 'and Docker is left running');
  const unit = vm.sys.readText('/etc/systemd/system/ghostfleet-firewall.service');
  assert.doesNotMatch(unit, /^ExecStop=/m, 'a restart puts them up again and does not take them down first');
  assert.match(unit, /^After=nftables\.service$/m, 'the machine\'s own rules begin by emptying all there are');
  assert.match((await install(vm, [])).out, /Nothing to change/);

  const back = await install(vm, ['--no-hosted', '--max-people', '0', '--yes']);
  assert.equal(back.code, 0, back.err);
  assert.equal(vm.sys.exists('/etc/systemd/system/docker.service.d'), false); assert.ok(did(back).includes('systemctl daemon-reload'));
  const company = await on(t, 'walls-company', COMPANY);
  assert.equal(company.sys.exists(f), false, 'a company\'s Docker may run other work, which our walls do not hold up');

  const gone = await on(t, 'walls-gone', HOSTED);
  gone.world.containers.set('gfc-7', ['ghostfleet.team=1']);
  gone.sys.write('/etc/systemd/system/docker.service.d/10-mine.conf', '[Service]\n', 0o644);
  const un = await runMain(main, gone, ['uninstall', '--yes']), calls = did(un);
  assert.equal(un.code, 0, un.err); assert.match(un.out, /What is left of it:\n {2}nothing\./);
  assert.deepEqual(gone.sys.readdir('/etc/systemd/system/docker.service.d'), ['10-mine.conf']);
  const rm = calls.findIndex((c) => /^docker rm .*gfc-7/.test(c));
  assert.ok(rm >= 0 && rm < calls.indexOf('firewall.sh remove'), calls.join('\n'));
});

test('a server for people: the relay takes all its spaces from one address, and the system log forgets after 30 days', async (t) => {
  const f = '/etc/systemd/journald.conf.d/ghostfleet.conf', limits = (vm) => {
    // Read as systemd does and as a shell does: the two have to agree on the quotes.
    const line = /^GFR_LIMITS='(.*)'$/m.exec(read(vm, 'relay.env')); if (!line) return null;
    const sh = spawnSync('sh', ['-c', 'set -a; . "$0"; printf %s "$GFR_LIMITS"', vm.sys.at('/etc/ghostfleet/relay.env')], { encoding: 'utf8' }).stdout;
    assert.equal(sh, line[1]); return JSON.parse(sh);
  };
  const vm = await on(t, 'one-address', HOSTED);
  assert.deepEqual(limits(vm), { addrSockets: 64, addrPerMin: 300 });
  assert.equal(vm.sys.readText(f), '# Written by `npx ghostfleet-cli install --hosted`.\n[Journal]\nMaxRetentionSec=30day\nMaxFileSec=1day\nSystemMaxUse=200M\n');
  assert.ok(did(vm.first).includes('systemctl restart systemd-journald.service'));
  assert.equal((await install(vm, ['--max-people', '100', '--yes'])).code, 0);
  assert.equal(limits(vm).addrSockets, 132, 'one for each space, and some for the phones behind the same address');
  const back = await install(vm, ['--no-hosted', '--max-people', '0', '--yes']);
  assert.equal(back.code, 0, back.err);
  assert.equal(limits(vm), null); assert.equal(vm.sys.exists('/etc/systemd/journald.conf.d'), false);
  assert.ok(did(back).includes('systemctl restart systemd-journald.service'));

  const company = await on(t, 'own-journal', [...COMPANY, '--relay']);
  assert.equal(limits(company), null); assert.equal(company.sys.exists('/etc/systemd/journald.conf.d'), false, 'a company\'s machine keeps its log as it was');
  assert.ok(!did(company.first).some((c) => c.includes('journald')));

  const gone = await on(t, 'journal-gone', HOSTED);
  gone.sys.write('/etc/systemd/journald.conf.d/10-mine.conf', '[Journal]\n', 0o644);
  const un = await runMain(main, gone, ['uninstall', '--yes']);
  assert.equal(un.code, 0, un.err); assert.match(un.out, /What is left of it:\n {2}nothing\./);
  assert.deepEqual(gone.sys.readdir('/etc/systemd/journald.conf.d'), ['10-mine.conf']);
  assert.ok(did(un).includes('systemctl restart systemd-journald.service'));
});

test('with a certificate of one\'s own, it has to name every name', { skip: both ? false : 'openssl could not make a test certificate' }, async (t) => {
  const vm = await on(t, 'private'), args = (c) => ['--domain', APP, '--https', 'private', '--cert', c.cert, '--key', c.key, '--admin', 'Ana', '--relay', '--relay-domain', RELAY, '--old-domain', DOMAIN];
  await refused(vm, args(one), new RegExp(`not for ${RELAY.replaceAll('.', '\\.')}`));
  const r = await install(vm, [...args(both), '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.equal(read(vm, 'Caddyfile').match(/^\ttls \/etc\/ghostfleet\/tls\/cert\.pem \/etc\/ghostfleet\/tls\/key\.pem$/gm).length, names.length);
});

test('the sandbox: asked for by the release, there before the first service, and gone with the uninstall', async (t) => {
  const vm = await on(t, 'sandbox');
  delete vm.world.bins.bzip2; delete vm.world.bins.curl;
  await refused(vm, COMPANY, /`curl` and `bzip2` are not installed[\s\S]*sudo apt-get install -y curl bzip2/, { pkgRoot: hostPkg });
  assert.equal((await install(await on(t, 'no-sandbox'), [...COMPANY, '--yes'])).code, 0, 'a release without one asks for neither');
  Object.assign(vm.world.bins, { curl: '/usr/bin/curl', bzip2: '/usr/bin/bzip2' });
  vm.world.scriptFails = 'sandbox install';
  const bad = await install(vm, [...COMPANY, '--yes'], { pkgRoot: hostPkg });
  assert.equal(bad.code, 1); assert.match(bad.err, /The install stopped: .*sandbox\.sh: install failed/);
  assert.ok(!did(bad).some((c) => c.startsWith('systemctl start')), 'and no service was started without it');
  delete vm.world.scriptFails;
  const r = await install(vm, [...COMPANY, '--yes'], { pkgRoot: hostPkg }), calls = did(r);
  assert.equal(r.code, 0, r.err);
  const at = calls.findIndex((c) => /^sh .*\/opt\/ghostfleet\/releases\/[^/]+\/ee\/ghosts-team\/host\/gvisor\.sh install$/.test(c));
  assert.ok(at >= 0 && at < calls.findIndex((c) => c.startsWith('systemctl start')), calls.join('\n'));
  assert.match((await install(vm, [], { pkgRoot: hostPkg })).out, /Nothing to change/);
  const un = await runMain(main, vm, ['uninstall', '--yes']);
  assert.equal(un.code, 0, un.err); assert.equal(vm.world.sandbox, false);
  assert.match(un.out, /What is left of it:\n {2}nothing\./);
});

test('taken away after an older release was put back over it: the sandbox, the disk and the second table go too', async (t) => {
  for (const kept of [true, false]) {
    const vm = await on(t, `older-${kept}`, COMPANY, { pkgRoot: hostPkg });
    vm.world.disk = true; vm.sys.write('/etc/ghostfleet/disk.conf', 'image=/x\nat=/y\n', 0o644);
    const newer = vm.sys.readlink('/opt/ghostfleet/current'), old = fixturePackage(scratch('pkg-older'), { version: '0.1.0' });
    assert.equal((await install(vm, ['--yes'], { pkgRoot: old })).code, 0);
    assert.equal(vm.sys.exists('/opt/ghostfleet/current/ee/ghosts-team/host/disk.sh'), false);
    if (!kept) vm.sys.rm(`/opt/ghostfleet/${newer}`);
    vm.world.boxTable = true; fs.mkdirSync(vm.sys.at('/usr/local/lib/ghostfleet'), { recursive: true });
    const un = await runMain(main, vm, ['uninstall', '--yes'], { pkgRoot: hostPkg });
    assert.equal(un.code, 0, un.err); assert.match(un.out, /What is left of it:\n {2}nothing\./);
    assert.deepEqual([vm.world.disk, !!vm.world.sandbox, vm.world.boxTable, vm.sys.exists('/usr/local/lib/ghostfleet')], [false, false, false, false], `${kept}`);
  }
});

test('the sandbox goes with the uninstall also when its script says it is not in order', async (t) => {
  // `status` is the installer's question, whether to run `install` again: no to an old copy, and to a timer that
  // stands still. Asked here it left Docker with a sandbox whose programs were gone, and a timer failing every minute.
  for (const lost of [false, true]) {
    const vm = await on(t, `stale-${lost}`, COMPANY, { pkgRoot: hostPkg }), has = (f) => vm.sys.exists(f);
    assert.ok(has('/etc/systemd/system/ghostfleet-end.timer') && /ghostfleet-space/.test(vm.sys.readText('/etc/docker/daemon.json')));
    vm.world.sandboxStale = true;
    // Cleaned by hand, with only Docker's line still there.
    if (lost) for (const f of ['/usr/local/lib/ghostfleet', '/etc/systemd/system/ghostfleet-end.timer']) vm.sys.rm(f);
    fs.mkdirSync(vm.sys.at('/var/lib/ghostfleet-end'), { recursive: true }); vm.sys.write('/var/lib/ghostfleet-end/log', '1 gfc-p-aaaa ended\n', 0o600);
    const un = await runMain(main, vm, ['uninstall', '--keep-data', '--yes']), calls = did(un);
    assert.equal(un.code, 0, un.err); assert.match(un.out, /What is left of it:\n {2}nothing\./);
    assert.deepEqual([vm.world.sandbox, has('/etc/systemd/system/ghostfleet-end.timer'), has('/usr/local/lib/ghostfleet'), has('/var/lib/ghostfleet-end')], [false, false, false, false]);
    assert.doesNotMatch(vm.sys.readText('/etc/docker/daemon.json'), /ghostfleet/);
    // Its own copy put it there, so that one takes it away: the release in use may be from before the timer.
    assert.match(calls.find((c) => /gvisor\.sh remove$/.test(c)), lost ? /\/ee\/ghosts-team\/host\/gvisor\.sh remove/ : /\/usr\/local\/lib\/ghostfleet\/gvisor\.sh remove/);
  }
  const plain = await on(t, 'never-had-one', COMPANY);
  assert.ok(!did(await runMain(main, plain, ['uninstall', '--yes'])).some((c) => /gvisor/.test(c)), 'and nothing is asked of a machine that never had one');
});

test('--keep-data: a space whose container goes is written down as put away, so the next install brings it back', async (t) => {
  // The list said `running` of a container that was gone. Nobody starts a space that runs, so after the next install
  // its person waited for ever, with all their files there.
  const f = '/var/lib/ghostfleet-prov/spaces.json', made = async (name) => { const vm = await on(t, name, COMPANY); fs.mkdirSync(vm.sys.at('/var/lib/ghostfleet-prov'), { recursive: true }); return vm; };
  const vm = await made('kept-list');
  const spaces = { a: { uid: 20001, token: 'x', state: 'running', archivedAt: null, stuck: 5, gaveUp: true }, b: { uid: 20002, token: 'y', state: 'stopped', archivedAt: null }, c: { uid: 20003, token: 'z', state: 'archived', archivedAt: 1700000000000 } };
  vm.sys.write(f, JSON.stringify({ nextUid: 20004, spaces }), 0o600); vm.sys.chown(f, 996, 995);
  // On a real disk a file that is written again is root's.
  const write = vm.sys.write; vm.sys.write = (p, ...rest) => { write(p, ...rest); if (p === f) vm.sys.chown(p, 0, 0); };
  const before = Date.now(), un = await runMain(main, vm, ['uninstall', '--keep-data', '--yes']);
  assert.equal(un.code, 0, un.err);
  const now = JSON.parse(vm.sys.readText(f));
  assert.deepEqual([now.nextUid, Object.values(now.spaces).map((s) => [s.uid, s.token, s.state, s.stuck, s.gaveUp])], [20004, [[20001, 'x', 'archived', undefined, undefined], [20002, 'y', 'archived', undefined, undefined], [20003, 'z', 'archived', undefined, undefined]]]);
  assert.ok(now.spaces.a.archivedAt >= before && now.spaces.b.archivedAt >= before); assert.equal(now.spaces.c.archivedAt, 1700000000000, 'and the one put away before keeps its day');
  // Still the provisioner's own, and nobody else's: each space's token is in it.
  assert.deepEqual([vm.sys.owner(f), vm.sys.lstat(f).mode & 0o777], [{ uid: 996, gid: 995 }, 0o600]);
  assert.ok(un.out.lastIndexOf('put away') > un.out.lastIndexOf('stop ghostfleet-provisioner'), 'after the program that writes it has stopped');

  // With no Docker to ask, the containers are still there, and so is the word on them.
  const deaf = await made('kept-deaf'); deaf.sys.write(f, JSON.stringify({ spaces: { a: { state: 'running' } } }), 0o600);
  deaf.world.bins.docker = null; await runMain(main, deaf, ['uninstall', '--keep-data', '--yes']);
  assert.equal(JSON.parse(deaf.sys.readText(f)).spaces.a.state, 'running');

  const odd = await made('kept-odd'); odd.sys.write(f, 'not json', 0o600);
  const r = await runMain(main, odd, ['uninstall', '--keep-data', '--yes']);
  assert.equal(r.code, 1); assert.match(r.err, /spaces\.json/); assert.equal(odd.sys.readText(f), 'not json');
  // Without --keep-data the list goes with the rest.
  const all = await made('kept-none'); all.sys.write(f, JSON.stringify({ spaces }), 0o600);
  assert.doesNotMatch((await runMain(main, all, ['uninstall', '--yes'])).out, /put away/); assert.equal(all.sys.exists(f), false);
});

test('the old disk of the files is not left behind unsaid', async (t) => {
  const again = async (name, flags) => {
    const vm = await on(t, name, COMPANY, { pkgRoot: hostPkg });
    vm.world.disk = true; vm.sys.write('/etc/ghostfleet/disk.conf', 'image=/var/lib/docker/ghostfleet-spaces.xfs\nat=/var/lib/docker/volumes\n', 0o644);
    fs.mkdirSync(vm.sys.at('/var/lib/docker/volumes.before'), { recursive: true }); vm.sys.write('/var/lib/docker/ghostfleet-spaces.xfs', 'everybody', 0o600);
    return { vm, un: await runMain(main, vm, ['uninstall', ...flags, '--yes']) };
  };
  // `disk.sh undo` keeps the disk itself. Taken away with the people's data, or named when that is kept.
  const all = await again('disk-all', []);
  assert.equal(all.vm.sys.exists('/var/lib/docker/ghostfleet-spaces.xfs'), false);
  // The volumes from before the disk are Docker's, other programs' too: never deleted here, and said.
  assert.equal(all.un.code, 0, all.un.err); assert.ok(all.vm.sys.exists('/var/lib/docker/volumes.before'));
  assert.match(all.un.out, /kept: \/var\/lib\/docker\/volumes\.before/); assert.doesNotMatch(all.un.out, /kept: .*\.xfs/);
  const some = await again('disk-some', ['--keep-data']);
  assert.ok(some.vm.sys.exists('/var/lib/docker/ghostfleet-spaces.xfs'));
  assert.match(some.un.out, /kept: \/var\/lib\/docker\/ghostfleet-spaces\.xfs/);
});

test('a share of the disk: only on a disk made for it, and Docker is never left waiting for one that is gone', async (t) => {
  const vm = await on(t, 'disk', COMPANY, { pkgRoot: hostPkg }), extra = { pkgRoot: hostPkg };
  await refused(vm, ['--space-disk', '4g'], /--space-disk 4g: disk\.sh: not set up[\s\S]*\/opt\/ghostfleet\/current\/ee\/ghosts-team\/host\/disk\.sh setup 40G --move/, extra);
  await refused(vm, ['--space-disk', '4g'], /disk\.sh is not in this package/);
  vm.world.disk = true; vm.sys.write('/etc/ghostfleet/disk.conf', 'image=/x\nat=/y\n', 0o644);
  const r = await install(vm, ['--space-disk', '4G', '--yes'], extra);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(read(vm, 'provisioner.json')).disk, '4g');
  assert.deepEqual(did(r), ['systemctl restart ghostfleet-provisioner.service']);

  vm.world.scriptFails = 'disk undo';
  const stuck = await runMain(main, vm, ['uninstall', '--yes']);
  assert.equal(stuck.code, 1); assert.match(stuck.err, /Stopped here/);
  assert.ok(vm.sys.exists('/opt/ghostfleet/current') && vm.sys.exists('/etc/ghostfleet/disk.conf'), 'the script Docker waits for is still there');
  delete vm.world.scriptFails;
  const un = await runMain(main, vm, ['uninstall', '--yes']);
  assert.equal(un.code, 0, un.err);
  assert.deepEqual([vm.world.disk, vm.sys.exists('/opt/ghostfleet')], [false, false]);
});
