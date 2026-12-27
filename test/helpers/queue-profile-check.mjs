#!/usr/bin/env node
// queue-profile-check — an answer given on the Queue screen reaches the lead whose item it is, when
// two profiles each have a project of the same name and each one's lead holds an item 3.
//
//     node test/helpers/queue-profile-check.mjs [root]     # "name <US> want <US> got" rows
//
// `root` is a checkout whose bin/, mcp/, lib/, mods/ and web/ are run; it defaults to this one.
//
// THE FAILURE IT GUARDS: the screen sent the project's name and nothing else, and the server took the
// first project of that name. The second profile's answer was typed into the first one's lead, marked
// on the first one's item, and the item that was answered stayed open. Nothing said so.
//
// WHAT IS REAL. The calls are the screen's own: web/ui/queue.jsx is JSX, which node cannot import, but
// useQueue and the part of QueueList above its markup have none, so both are run as they are written,
// over the rows a real /api/waiting served, with preact's hooks stood in for. Each call goes to a real
// bin/fleet-serve.mjs, which runs the real tool dispatch and the real bin/fleet-ledger on real ledger
// files. Only fleet-send is a stub: it writes down the fleet it was aimed at. No browser, no tmux.
//
// THREE MACHINES: `here` (the one the phone is on), `vm` (paired, this code) and `old` (paired, a server
// from before items carried their socket: this code with those two lines taken back out).
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import { serveUp, stopChild } from './serve-up.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';

const SRC = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'queueprof.')));
const kids = [];

// ── the two runtimes ────────────────────────────────────────────────────────
function runtime(name) {
  const rt = path.join(T, name);
  for (const d of ['bin', 'mcp', 'lib']) fs.cpSync(path.join(SRC, d), path.join(rt, d), { recursive: true });
  fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(rt, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'bin', 'fleet-send'), `#!/usr/bin/env node
const a = process.argv.slice(2), i = a.indexOf('-s');
require('node:fs').appendFileSync(process.env.QP_SENT, JSON.stringify({ sock: i < 0 ? '' : a[i + 1], explain: a.includes('--explain'), session: a[a.length - 2], prompt: a[a.length - 1] }) + '\\n');
console.log('sent');
`, { mode: 0o755 });
  return rt;
}
const NOW = runtime('rt'), OLD = runtime('rt-old');
{
  const f = path.join(OLD, 'bin', 'fleet-serve.mjs');
  const src = fs.readFileSync(f, 'utf8').replace('profile: r.profile, sock: r.sock, session:', 'profile: r.profile, session:')
    .replace(/^ {4}args\.project = projects\(\)\.find.*$/m, '    args.project = t.name;');
  if (!/^ {4}args\.project = t\.name;$/m.test(src)) throw new Error('buildArgs in bin/fleet-serve.mjs no longer reads as this helper knows it: the older server it stands in for is not one');
  fs.writeFileSync(f, src);
}

// ── a machine ───────────────────────────────────────────────────────────────
async function host(id, rt, projects) {
  const dir = path.join(T, id), home = path.join(dir, 'home'), sent = path.join(dir, 'sent'), log = path.join(dir, 'log');
  const conf = path.join(home, '.config', 'ghostfleet');
  fs.mkdirSync(conf, { recursive: true });
  fs.writeFileSync(path.join(conf, 'local-trust'), 'off\n');
  fs.writeFileSync(sent, ''); fs.writeFileSync(log, '');
  const leads = projects.map(([name, profile]) => {
    const root = path.join(dir, 'repos', profile, name), work = profile === 'work';
    fs.mkdirSync(root, { recursive: true });
    const fleet = path.join(home, work ? '.claude' : `.claude-${profile}`, 'fleet');
    fs.mkdirSync(fleet, { recursive: true });
    return { name, profile, root, fleet, sock: work ? `cf-${name}` : `cf-${profile}-${name}`, sid: `${id}-${profile}-${name}` };
  });
  fs.writeFileSync(path.join(conf, 'projects'), leads.map(l => `${l.name}\t${l.root}\t${l.profile}\n`).join(''));
  const env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_NOTIFIER: 'off', QP_SENT: sent,
    GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl') };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_PROFILE', 'CLAUDE_FLEET_SCOPE', 'CLAUDE_FLEET_ROOT']) delete env[k];
  const SERVE = path.join(rt, 'bin', 'fleet-serve.mjs');
  const cli = (...a) => execFileSync(process.execPath, [SERVE, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  // EVERY LEAD HOLDS AN ITEM 3, the same number and the same options, in words of its own.
  const seed = () => { fs.writeFileSync(sent, ''); for (const l of leads) {
    const at = Date.now() - 60_000;
    fs.writeFileSync(path.join(l.fleet, `${l.sid}.json`), JSON.stringify({ session_id: l.sid, sock: l.sock, slot: 'master', status: 'ready', ts: Math.floor(at / 1000) }));
    fs.writeFileSync(path.join(l.fleet, `${l.sid}.ledger`), JSON.stringify({ v: 1, seq: 3, items: [{ id: '3', text: `what ${l.sid} asks`, at, state: 'open', source: 'question', turnId: 't1',
      options: [{ key: 'a', text: 'ship it' }, { key: 'b', text: 'wait' }] }] }));
  } };
  seed();
  const code = {};
  const up = await serveUp({ log,
    configure: (port) => {
      fs.rmSync(env.GHOSTFLEET_SERVE_CONFIG, { force: true });
      cli('init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', `http://localhost:${port}`);
      const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG, 'utf8'));
      c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };   // these are more taps than a minute allows
      fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c, null, 2));
      code.enrol = cli('enroll', 'phone').match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)?.[0];
    },
    start: (port, out) => { const k = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', out, out] }); kids.push(k);
      if (process.env.TMUX_TMPDIR) fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`);
      return k; },
    up: async (port) => (await request(`http://localhost:${port}`, 'GET', '/healthz')).status === 200 });
  // WHAT REACHED WHOM, in one value: every fleet told something, and every lead whose item changed.
  const reached = () => ({
    told: fs.readFileSync(sent, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(s => `${s.sock}/${s.session}${s.explain ? ' explain' : ''}`),
    marked: leads.flatMap(l => { const i = JSON.parse(fs.readFileSync(path.join(l.fleet, `${l.sid}.ledger`), 'utf8')).items[0];
      return i.state !== 'open' ? [`${l.sock} ${i.state}${i.answer?.option ? ` ${i.answer.option}` : ''}`] : i.explain ? [`${l.sock} asked to explain`] : []; }) });
  const words = () => fs.readFileSync(sent, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).prompt);
  return { id, leads, seed, cli, reached, words, code, base: `http://localhost:${up.port}` };
}

// ── the screen's own code ───────────────────────────────────────────────────
const filter = await import(pathToFileURL(path.join(SRC, 'web', 'ui', 'queue-filter.js')).href);
const jsx = fs.readFileSync(path.join(SRC, 'web', 'ui', 'queue.jsx'), 'utf8');
const between = (from, to) => { const a = jsx.indexOf(from), b = jsx.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`web/ui/queue.jsx has no "${from}" up to "${to.trim()}": this helper runs that part of it`);
  return jsx.slice(a, b).replace(/^export /gm, ''); };
const parts = between('export const replyText', '// THE QUEUE\'S READS').replace(/^const About = .*$/m, '')
  + between('export function useQueue', '\nconst GhostsLost') + '\n'
  + between('function QueueList(', '\n  return <>') + '\n  return { explain, choose };\n}\nreturn { useQueue, QueueList };';
function screen(waiting, act) {
  const store = new Map(), out = [];
  const have = { ...filter,
    useFleet: () => ({ act, waiting: async () => waiting }), useKeptReads: () => store,
    usePoll: (_f, _ms, _deps, o) => ({ data: o?.key === 'waiting' ? waiting : null, error: null, loading: false, reload() {} }),
    useSignIns: () => ({ data: null }), ghostWaits: () => [],
    inTime: (call) => call,          // the limit on a call that never answers is web-faults-check.mjs's to prove
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, useLayoutEffect() {},
    useStill: () => ({ still: true, take: () => true }), useMoved: () => ({ around: {} }),
    toast: (s, kind) => { if (kind === 'bad') out.push(s); }, t: (k, a) => (a?.why ? `${k}: ${a.why}` : k) };
  const { useQueue, QueueList } = new Function(...Object.keys(have), parts)(...Object.values(have));
  const q = useQueue();
  return { q, list: QueueList({ q, rows: q.items, waits: [], logins: [], stopped: [] }), bad: out };
}

let failed = '';
try {
  // acme-web is in two profiles on each machine that has it. On the vm the FIRST of the two billing-svc
  // is hidden from paired machines, and scratch, its only one, is too.
  const here = await host('here', NOW, [['acme-web', 'work'], ['acme-web', 'second']]);
  const vm = await host('vm', NOW, [['acme-web', 'work'], ['acme-web', 'second'], ['billing-svc', 'work'], ['billing-svc', 'second'], ['scratch', 'work']]);
  const old = await host('old', OLD, [['toolbox', 'work']]);
  for (const name of ['billing-svc', 'scratch']) fs.writeFileSync(path.join(vm.leads[0].fleet, `cf-${name}.pair`), 'hide\n');
  const phone = new Authenticator({ rpId: 'localhost', origin: here.base });
  const e = await phone.enroll(here.base, here.code.enrol);
  if (e.status !== 200) throw new Error(`enrolment refused: ${e.status} ${e.text}`);
  for (const h of [vm, old]) h.cli('pair', here.base, here.cli('pair', '--as', 'laptop').match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0], '--as', h.id);

  const all = [here, vm, old];
  // One tap on one item, from fresh ledgers: what the screen sent, and what it reached on every machine.
  async function tap(project, profile, what) {
    for (const h of all) h.seed();
    const w = await phone.api(here.base, 'GET', '/api/waiting');
    let out = 0; const refused = [];
    const act = async (tool, args) => { out++;
      try { const r = await phone.verb(here.base, tool, args);
        if (!r.json?.ok) { refused.push(`${r.status} ${r.json?.text || r.text}`); throw new Error(r.json?.text || r.text); }
        return r.json; } finally { out--; } };
    const s = screen(w.json, act), row = s.q.items.find(r => r.project === project && r.profile === profile);
    if (!row) return { none: `${project} of ${profile} is not on the list: ${s.q.items.map(r => `${r.project}/${r.profile}`).join(' ')}` };
    if (what === 'message') await s.q.answer(row, 'yes, go on');
    else if (what === 'option') s.list.choose(row, row.options[1]);
    else await s.list.explain(row);
    // The tap on an option returns at once; its second call starts as the first one ends.
    do await new Promise(r => setTimeout(r, 5)); while (out);
    const reached = Object.fromEntries(all.map(h => [h.id, h.reached()]).filter(([, r]) => r.told.length || r.marked.length));
    return refused.length ? { ...reached, refused } : reached;
  }
  const want = (h, sock, what) => ({ [h]: what === 'message' ? { told: [`${sock}/master`], marked: [`${sock} done`] }
    : what === 'option' ? { told: [`${sock}/master`], marked: [`${sock} done b`] } : { told: [`${sock}/master explain`], marked: [`${sock} asked to explain`] } });
  const WHAT = { message: 'a message, and its mark on the ledger', option: 'an option chosen', explain: 'Explain' };
  const each = async (who, h, sock, project, profile) => { for (const [what, said] of Object.entries(WHAT)) is(`${who}: ${said}`, want(h, sock, what), await tap(project, profile, what)); };

  await each("the second profile's item reaches the second lead alone", 'here', 'cf-second-acme-web', 'acme-web', 'second');
  await tap('acme-web', 'second', 'message');
  is('...and the message it is told is about its own item', ['Re your ledger item 3: "what here-second-acme-web asks"\n\nyes, go on'], here.words());
  await each("the first profile's item reaches the first lead alone", 'here', 'cf-acme-web', 'acme-web', 'work');
  await each("a paired machine's second profile is answered on that machine, in that profile", 'vm', 'cf-second-acme-web', 'acme-web@vm', 'second');
  await each("a paired machine's first profile is answered on that machine, in that profile", 'vm', 'cf-acme-web', 'acme-web@vm', 'work');
  const served = (await phone.api(here.base, 'GET', '/api/waiting')).json.items.find(i => i.project === 'toolbox@old');
  is("a paired machine with an older server sends an item with no socket", [true, false], [!!served, 'sock' in (served || {})]);
  await each("an item from a paired machine with an older server is answered there", 'old', 'cf-toolbox', 'toolbox@old', 'work');

  // ── what is hidden stays unknown ──
  is('a hidden project has no item on the list', 0, (await phone.api(here.base, 'GET', '/api/waiting')).json.items.filter(i => /scratch/.test(JSON.stringify(i))).length);
  const calls = { fleet_send: { session: 'master', prompt: 'hello' }, fleet_ledger: { session: 'master', verb: 'answer', id: '3', text: 'yes' } };
  for (const h of all) h.seed();
  for (const [tool, args] of Object.entries(calls)) for (const name of ['scratch', 'cf-scratch', 'cf-billing-svc', 'no-such']) {
    const r = await phone.verb(here.base, tool, { ...args, project: `${name}@vm` });
    is(`${tool} to ${name === 'no-such' ? 'a project the machine never had' : `a hidden project named ${name}`} is an unknown project`, [400, `${tool}: unknown project '${name}'`], [r.status, r.json?.text]);
  }
  is('...and nothing reached any of them', { told: [], marked: [] }, vm.reached());
  // The name alone finds the shared one of two, and the tool must run there and not in the hidden first.
  await each('a shared project whose hidden twin comes first is answered in the shared one', 'vm', 'cf-second-billing-svc', 'billing-svc@vm', 'second');
  vm.seed();
  await phone.verb(here.base, 'fleet_send', { ...calls.fleet_send, project: 'billing-svc@vm' });
  is('...and by its bare name too, never in the hidden one', ['cf-second-billing-svc/master'], vm.reached().told);
} catch (e) { failed = String(e && e.stack || e); }
await Promise.all(kids.map(k => stopChild(k)));
try { rmDir(T); } catch {}
if (failed) { console.error(failed); process.exit(1); }
