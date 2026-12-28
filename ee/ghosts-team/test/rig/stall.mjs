// ee/ghosts-team/test/rig/stall.mjs <minutes, 30 at most> | clean
// Under the ghostfleet Team License (ee/LICENSE).
//
// DOES THIS MACHINE'S gVisor STALL? One space of its own, with every wall and limit a person's has (1 core, 2 GB),
// in which Claude is started again and again. Run it in the box, as root, from anywhere:
//
//     docker exec -i <box> node --input-type=module - 30 < stall.mjs > stall.log 2>&1
//
// A STALL IS ONE NUMBER: 20 SECONDS. The gate is asked from inside the space every 15 seconds; when that has no
// answer after 20, which is also when Docker's own check gives up, it counts as one. The last line says how many.
//
// Why: on an emulated machine a space stood still three times in two runs of the rig, twice while Claude started,
// with its core 80 % idle, while the space beside it answered in two seconds. Emulated, that says nothing about a
// real processor, and only the machine that will carry people's spaces can. (Two real ones, arm64: not once in 1007
// starts of Claude.)
//
// At a stall it writes down what gVisor is doing (its own stacks, twice, and every thread of it as the machine sees
// them), waits three minutes for it to go on by itself, and if it does not, ends it and makes a new one.
//
// IT IS NOBODY'S SPACE. It does not go through the provisioner and carries another label, so neither the watcher,
// nor root's timer, nor `box.sh check` sees it, and nobody ends it before it was looked at. It makes three things,
// all called stall-test, refuses to start where one is there already, and takes them away at the end, also when it
// is stopped. Killed the hard way it cannot: then `clean` in the place of the minutes does. It is over within the
// minutes given, cleaning included.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

const STALL_S = 20, ASK_S = 15, WAIT_S = 180, CLEAN_S = 150;
const S = await import(process.env.SPEC || '/opt/ghostfleet/current/ee/ghosts-team/provisioner/spec.mjs');
const what = process.argv.at(-1), minutes = Number(what);
if (what !== 'clean' && !(minutes >= 5 && minutes <= 30)) { console.error('stall.mjs <5 to 30 minutes> | clean'); process.exit(2); }
const id = 'stall-test', uid = S.UID_MAX, N = S.names(id, uid), LABEL = 'ghostfleet.team=stall-test';

const t0 = Date.now(), end = t0 + minutes * 60e3 - CLEAN_S * 1e3;
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// → { ok, out, ms, late }; never throws, and never waits longer than it was told.
const run = (s, cmd, ...args) => new Promise((done) => {
  const at = Date.now();
  execFile(cmd, args, { timeout: s * 1000, killSignal: 'SIGKILL', maxBuffer: 1 << 26 }, (e, out, err) => done({ ok: !e, out: `${out}${e ? err : ''}`.trim(), ms: Date.now() - at, late: !!e?.killed }));
});
const docker = (s, ...args) => run(s, 'docker', ...args);
const need = async (...args) => { const r = await docker(120, ...args); if (!r.ok) throw new Error(`docker ${args[0]} ${args[1]}: ${r.out.slice(-400)}`); return r.out; };
const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };

// --- the space -------------------------------------------------------------------------------------------------
const there = async () => (await Promise.all([
  docker(20, 'ps', '-a', '--format', '{{.Names}}'), docker(20, 'network', 'ls', '--format', '{{.Name}}'), docker(20, 'volume', 'ls', '--format', '{{.Name}}'),
])).flatMap((r) => r.out.split('\n')).filter((n) => [N.container, N.network, N.volume].includes(n));
const mine = (args) => args.map((a) => (a === S.LABEL ? LABEL : a));
let image, cid = '', group = '', runsc = '', root = '';

async function find() {
  const f = process.env.IMAGE || JSON.parse(read('/etc/ghostfleet/provisioner.json') || '{}').image;
  if (f) return (await need('image', 'inspect', '--format', '{{.Id}}', f));
  const all = [...new Set((await need('image', 'ls', '--no-trunc', '--filter', `label=${S.LABEL}`, '--format', '{{.ID}}')).split('\n').filter(Boolean))];
  if (all.length !== 1) throw new Error(`${all.length} images of a space here: say which with -e IMAGE=<name>`);
  return all[0];
}
async function up() {
  await need(...mine(S.containerRun(id, uid, image, randomBytes(32).toString('hex'), {})).map((a) => (fs.existsSync(S.RESOLV) ? a : a.replace(S.RESOLV, '/run/stall-test.conf'))));
  cid = await need('inspect', '--format', '{{.Id}}', N.container);
  group = (await run(20, 'find', '/sys/fs/cgroup', '-type', 'd', '-name', `*${cid}*`)).out.split('\n')[0];
  const state = (await run(20, 'find', '/run', '/var/run/', '-maxdepth', '8', '-name', `*${cid}*.state`)).out.split('\n').find((l) => l.startsWith('/')) || '';
  root = state.replace(/\/[^/]*$/, '');
  for (let i = 0; i < 120; i++) { if ((await gate(20)).ok) { say(`the space is up: its gate answers`); return; } await sleep(1000); }
  throw new Error(`the space does not come up:\n${(await docker(20, 'logs', '--tail', '20', N.container)).out}`);
}
async function down() {
  await docker(30, 'rm', '-f', N.container);
  // Docker cannot end one whose gVisor stands still: then its sandbox is killed, which is told by this very container's id.
  if (cid && (await there()).includes(N.container)) {
    const p = (await run(10, 'pgrep', '-f', `^runsc-sandbox .*${cid}`)).out.split('\n').filter((x) => /^\d+$/.test(x));
    for (const x of p) { try { process.kill(Number(x), 'SIGKILL'); } catch {} }
    await sleep(2000); await docker(30, 'rm', '-f', N.container);
  }
}

// --- what is seen ----------------------------------------------------------------------------------------------
const cpus = []; let last = null;
function sample() {
  const used = Number(/usage_usec (\d+)/.exec(read(`${group}/cpu.stat`))?.[1]), at = Date.now();
  if (!used) { last = null; return; }
  if (last) {
    const cpu = Math.round((used - last.used) / (at - last.at) / 10);
    cpus.push(cpu); say(`  cpu ${cpu} %  mem ${Math.round(read(`${group}/memory.current`) / 1e6)} MB  pids ${read(`${group}/pids.current`)}  machine ${read('/proc/loadavg').split(' ')[0]}`);
  }
  last = { used, at };
}
const gate = (s) => docker(s, 'exec', N.container, '/bin/sh', '-c', `curl -s -m ${s} -o /dev/null http://127.0.0.1:${S.GATE_PORT}/`);
const health = async () => (await docker(20, 'inspect', '--format', '{{.State.Health.Status}}, {{.State.Health.FailingStreak}} in a row failed{{range .State.Health.Log}} [{{.ExitCode}} {{.Start.Format "15:04:05"}}-{{.End.Format "15:04:05"}}]{{end}}', N.container)).out;
function threads() {
  const out = [];
  for (const p of read(`${group}/cgroup.procs`).split('\n').filter(Boolean)) {
    const kinds = {};
    let tasks = []; try { tasks = fs.readdirSync(`/proc/${p}/task`); } catch { continue; }
    for (const t of tasks) { const d = `/proc/${p}/task/${t}`, k = `${/^State:\s+(\S)/m.exec(read(`${d}/status`))?.[1]}:${read(`${d}/wchan`) || '-'}:${read(`${d}/syscall`).split(' ')[0] || '-'}`; kinds[k] = (kinds[k] || 0) + 1; }
    out.push(`    ${p} ${read(`/proc/${p}/cmdline`).replace(/\0/g, ' ').slice(0, 40)} | ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}x ${k}`).join('  ')}`);
  }
  return out.join('\n');
}
const debug = (how) => run(40, runsc, '--root', root, 'debug', `--${how}`, cid);

// --- the work --------------------------------------------------------------------------------------------------
const count = { claude: 0, sweep: 0 }; let doing = '', since = 0, child = null, over = false, busy = false;
const SWEEP = 'find / -xdev -perm /6000 -type f 2>/dev/null | wc -l; su root -c true </dev/null 2>/dev/null; unshare -r true 2>/dev/null; grep -rqs NOT-THERE /home /tmp /run /var /opt; for i in 1 2 3; do node -e 1; done; echo swept';
const act = (script, s) => new Promise((done) => {
  child = spawn('docker', ['exec', '-u', `${uid}`, N.container, 'sh', '-c', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; for (const f of [child.stdout, child.stderr]) f.on('data', (d) => { if (out.length < 300) out += d; });
  const t = setTimeout(() => child.kill('SIGKILL'), s * 1000);
  child.on('close', (code) => { clearTimeout(t); done(`${code} ${out.replace(/\s+/g, ' ').slice(0, 70)}`); }); child.on('error', () => {});
});
async function work() {
  for (let i = 1; !over; i++) {
    if (busy) { await sleep(500); continue; }
    doing = i % 5 ? 'claude' : 'sweep'; since = Date.now(); count[doing]++;
    const r = await act(doing === 'claude' ? 'timeout 100 claude -p hi' : SWEEP, 130);
    if (count[doing] <= 3 || count[doing] % 25 === 0 || Date.now() - since > 60e3) say(`${doing} ${count[doing]}: ${((Date.now() - since) / 1000).toFixed(1)} s, ${r}`);
    if (Date.now() - since < 300) await sleep(1000);   // one that cannot start is not asked a thousand times
  }
}

let stalls = 0, anew = 0, checks = 0, slowest = 0, failed = 0;
async function watch() {
  while (!over && Date.now() < end) {
    const a = await gate(STALL_S); checks++; slowest = Math.max(slowest, a.ms);
    if (a.ms < STALL_S * 1000) { if (!a.ok) { failed++; say(`the gate said no after ${a.ms} ms: ${a.out.slice(0, 120)}`); } if (a.ms > 3000) say(`a slow check: ${a.ms} ms, during ${doing}`); await sleep(ASK_S * 1000); continue; }
    stalls++;
    console.log(`\n===== STALL ${stalls}`); say(`no answer in ${STALL_S} s, during ${doing} ${count[doing]}, ${Math.round((Date.now() - since) / 1000)} s after it began`);
    say(`cpu before: ${cpus.slice(-12).join(' ')} %`); say(`Docker says: ${await health()}`);
    for (const k of [1, 2]) {
      say(`--- every thread, look ${k}\n${threads()}`);
      const st = await debug('stacks'); say(`--- gVisor's stacks, look ${k} (${st.ok ? 'answered' : 'NO ANSWER'} in ${st.ms} ms)\n${st.out}`);
      if (k === 1) { const ps = await debug('ps'); say(`--- the programs in it\n${ps.out.slice(0, 6000)}`); await sleep(10e3); }
    }
    const from = Date.now(); let back = false;
    while (!back && Date.now() - from < WAIT_S * 1000 && Date.now() < end) { back = (await gate(STALL_S)).ok; if (!back) await sleep(5000); }
    say(back ? `it goes on by itself, ${Math.round((Date.now() - from) / 1000)} s after it was looked at` : `it does not come back by itself; Docker says: ${await health()}`);
    console.log(`===== end of stall ${stalls}\n`);
    if (!back && Date.now() < end) { busy = true; child?.kill('SIGKILL'); await down(); await up(); anew++; busy = false; }
  }
}

// --- from beginning to end ---------------------------------------------------------------------------------------
let cleaned = false;
async function clean() {
  if (cleaned) return; cleaned = true; over = true; child?.kill('SIGKILL');
  if (!cid) cid = (await docker(20, 'inspect', '--format', '{{.Id}}', N.container)).out.match(/^[0-9a-f]{64}$/)?.[0] || '';
  await down(); await docker(30, 'network', 'rm', N.network); await docker(30, 'volume', 'rm', '-f', N.volume); fs.rmSync('/run/stall-test.conf', { force: true });
  const left = await there(); say(`left behind: ${left.join(' ') || 'nothing'}`);
}
const stop = async (code) => { await clean(); process.exit(code); };
if (what === 'clean') await stop(0);
if ((await there()).length) { console.error('stall.mjs: something called stall-test is here already; run it with `clean` first'); process.exit(2); }
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { say(`stopped by ${s}`); stop(3); });
setTimeout(() => { say('it did not end in time'); process.exit(4); }, minutes * 60e3).unref();
let code = 0;
try {
  image = await find(); runsc = JSON.parse(await need('info', '--format', '{{json .Runtimes}}'))[S.RUNTIME]?.path || ''; if (!runsc) throw new Error(`Docker has no runtime ${S.RUNTIME}: gvisor.sh install`);
  say(`${minutes} minutes; ${(await run(10, 'uname', '-srm')).out}; ${(await run(10, runsc, '--version')).out.split('\n')[0]}; image ${image.slice(7, 19)}; ${read('/proc/cpuinfo').match(/^processor/gm)?.length} processors`);
  if (!fs.existsSync(S.RESOLV)) fs.writeFileSync('/run/stall-test.conf', 'nameserver 1.1.1.1\n', { mode: 0o644 });
  await need(...mine(S.networkCreate(id, uid))); await need(...mine(S.volumeCreate(id, uid))); await need(...mine(S.volumeInit(id, uid, image)));
  await up(); say(`gVisor's state is in ${root || 'NO PLACE THAT WAS FOUND: no stacks'}; its use is read in ${group ? 'its cgroup' : 'NO PLACE THAT WAS FOUND'}`);
  const own = read(`/proc/${(await run(10, 'pgrep', '-f', `^runsc-sandbox .*${cid}`)).out.split('\n')[0]}/cmdline`).split('\0').filter((a) => /^--(directfs|file-access|platform|overlay2|qdisc)/.test(a));
  say(`gVisor runs with: ${own.join(' ') || 'nothing that could be read'}`);
  say(`Claude there: ${(await docker(60, 'exec', '-u', `${uid}`, N.container, 'claude', '--version')).out.slice(0, 60)}`);
  const st = await debug('stacks'); say(`gVisor's stacks can be read: ${st.ok ? `yes, ${st.out.split('\n').length} lines` : `NO: ${st.out.slice(0, 200)}`}`);
  sample(); const tick = setInterval(sample, 5000), job = work(); await watch(); clearInterval(tick); over = true; child?.kill('SIGKILL'); await Promise.race([job, sleep(3000)]);
  say(`Docker says: ${await health()}`);
  code = stalls ? 1 : 0;
} catch (e) { say(`IT DID NOT RUN: ${e.message}`); code = 2; }
await clean();
if (code !== 2) {
  const s = [...cpus].sort((a, b) => a - b);
  console.log(`\nSTALLS: ${stalls} in ${Math.round((Date.now() - t0) / 60e3)} minutes (a stall: no answer in ${STALL_S} s). Claude was started ${count.claude} times, the files swept ${count.sweep} times; ${checks} checks, the slowest ${slowest} ms, ${failed} refused; made anew ${anew} times; the core half used at ${s[s.length >> 1]} %, at most ${s.at(-1)} %.`);
}
process.exit(code);
