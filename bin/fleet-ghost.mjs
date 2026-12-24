#!/usr/bin/env node
// fleet-ghost — everything the Ghosts screen does, from a shell or from a ghost itself.
//
//   fleet-ghost list [--json]
//   fleet-ghost new --name NAME --role TEXT [--about LINE] [--color C] [--principal] [--heartbeat MIN] [--heartbeat-text TEXT] [--hand ID …]
//   fleet-ghost edit <ghost> [--name NAME] [--color C] [--about LINE] [--role TEXT]
//   fleet-ghost principal <ghost> | --none
//   fleet-ghost routine add <ghost> (--days mon,wed,fri | --once YYYY-MM-DD) --at HH:MM [--about "a few plain words"] --prompt TEXT
//   fleet-ghost routine remove <ghost> <id>
//   fleet-ghost heartbeat <ghost> <minutes|off> [--text TEXT]
//   fleet-ghost start <ghost>
//   fleet-ghost remove <ghost>
//   fleet-ghost ask [--key "friendly name" | --choice "…" … | --browser] "question"   (from a ghost: a box in its chat)
//   fleet-ghost ask --withdraw                      (from a ghost: takes its own open question back; the box closes with no answer)
//   fleet-ghost rule <id> (--method M --host HOST:PORT [--path /p/*] | --program NAME | --tool NAME | --click NAME)   (a rule's exact form)
//   fleet-ghost screen <ghost> on|off                (the owner only: lets it use this computer's screen; on takes the passkey, on the Ghosts screen)
//   fleet-ghost browser <ghost> on|off               (the owner only: lets it use a browser of its own; on takes the passkey, on the Ghosts screen)
//   fleet-ghost allows [<ghost>]                     (what it may do without asking; from a ghost: its own, each with an id)
//   fleet-ghost hand <ghost> <id>                    (from a ghost: a copy of one of those to a ghost it made, in its first half hour)
//
// <ghost> is its slug (the folder and session name `fleet-ghost list` shows) or its name.
// Colours: teal green yellow red white. A heartbeat runs every 30 to 1440 minutes.
//
// IT IS A CLIENT OF fleet-serve, NOT A SECOND IMPLEMENTATION. Every verb is a POST to the daemon's
// /api/ghosts/<verb> on its localhost listener — the routes the screen calls (lib/ghosts.mjs
// route) — so the screen and this cannot drift. It has to be: a ghost's heartbeat and routines are
// automations, and the daemon holds those in memory (lib/automations.mjs reads its file once), so
// a command that wrote them itself would be overwritten at the daemon's next save. The request is
// a local one (Host and Origin localhost), which the daemon trusts in place of a passkey while
// local trust is on (docs/mobile.md); with it off, or no daemon running, this says so and stops.
//
// From inside a fleet session it says which one it is (`by`: CLAUDE_FLEET_SOCK and
// CLAUDE_FLEET_SLOT), which is how a ghost is kept from removing itself or the principal, and how
// `ask` knows whose chat the question goes in. From a terminal of the owner's, `ask --ghost <ghost>`.
//   `ask` returns as soon as the box is up and waits for nothing: the answer reaches the ghost as
// the owner's next message, so the ghost asks and ends its turn. With --key the box hides what is
// typed and saves it under a name (lib/ghosts.mjs answerAsk), which is all the ghost is sent. With
// --browser it asks the owner to take its browser (a captcha, a step it cannot pass): the box has
// two answers, Show the browser and Not now, and Show is the owner's press that shows it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ME = 'fleet-ghost';
const USAGE = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(2, 24).map(l => l.replace(/^\/\/ ?/, '')).join('\n');
const die = (msg, code = 1) => { process.stderr.write(`${ME}: ${msg}\n`); process.exit(code); };
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

// argv → positionals and --flags. A flag's value is the next word, so a prompt can start with "--"
// only when written --prompt=…; --principal, --none, --json, --browser and --withdraw take none.
const BARE = new Set(['principal', 'none', 'json', 'help', 'browser', 'withdraw']);
function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { opt.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const k = (eq > 0 ? a.slice(2, eq) : a.slice(2));
    let v;
    if (eq > 0) v = a.slice(eq + 1);
    else if (BARE.has(k)) v = true;
    else if (i + 1 < argv.length) v = argv[++i];
    else die(`--${k} needs a value`, 2);
    // --choice and --hand are given more than once: each is a button in the question's box, and
    // each is one allow handed to the ghost being made.
    if (k === 'choice' || k === 'hand') (opt[k] ||= []).push(v); else opt[k] = v;
  }
  return { pos, opt };
}

function serveConfig() {
  const f = process.env.GHOSTFLEET_SERVE_CONFIG || path.join(os.homedir(), '.config', 'ghostfleet', 'serve.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') die(`fleet-serve is not set up on this machine (${f} is missing): ghosts live in it. fleet-phone says which step is next.`); die(`cannot read ${f}: ${e.message}`); }
  const port = Number(c.port || 8787);
  if (!Number.isInteger(port) || port <= 0) die(`the port in ${f} is not a number`);
  return { port };
}

function call(method, verb, body) {
  const { port } = serveConfig();
  const origin = `http://localhost:${port}`;
  const data = method === 'POST' ? JSON.stringify(body || {}) : null;
  const headers = { Host: `localhost:${port}`, Accept: 'application/json',
                    ...(data ? { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) };
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: verb ? `/api/ghosts/${verb}` : '/api/ghosts', headers, timeout: 120000 }, (res) => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json: j });
      });
    });
    req.on('timeout', () => req.destroy(new Error('no answer in two minutes')));
    req.on('error', (e) => die(e.code === 'ECONNREFUSED'
      ? `fleet-serve is not running on this machine (nothing on localhost:${port}), and ghosts live in it — start it (fleet-serve start) and try again`
      : `could not reach fleet-serve on localhost:${port}: ${e.message}`));
    if (data) req.write(data);
    req.end();
  });
}

// Use a browser and Use the screen are turned on with a passkey touched for it now, never on local
// trust (lib/ghosts.mjs PASSKEY_ON), and a terminal has none to give: say where it is done instead
// of blaming local trust, which is on.
const SWITCHES = { browser: 'Use a browser', screen: 'Use the screen' };
function check(r, verb = '', body = null) {
  if (r.status === 428 && r.json?.needs === 'passkey' && SWITCHES[verb] && body?.on === true)
    die(`turning ${SWITCHES[verb]} on takes your passkey, touched for it now, and a terminal has none to give: turn it on in the ghost's Edit, on the Ghosts screen. Turning it off works from here.`);
  if (r.status === 401 || r.status === 428 && r.json?.needs === 'passkey')
    die(`fleet-serve did not take this as a request from this machine (HTTP ${r.status}): local trust is off, so it wants a passkey — write 'on' to ~/.config/ghostfleet/local-trust, or do this from the Ghosts screen. ${r.json?.text || ''}`.trim());
  if (r.status === 404 && !r.json) die('this fleet-serve has no ghosts — it is older than this command; restart it on the current code');
  if (!r.json || r.status >= 400 || r.json.ok === false) die(r.json?.text || `HTTP ${r.status}`);
  return r.json;
}

const by = () => (process.env.CLAUDE_FLEET_SOCK && process.env.CLAUDE_FLEET_SLOT ? { sock: process.env.CLAUDE_FLEET_SOCK, slot: process.env.CLAUDE_FLEET_SLOT } : undefined);
const post = async (verb, body) => check(await call('POST', verb, { ...body, by: by() }), verb, body);

// A ghost by its slug, or by its name as a person would type it.
async function slugOf(word) {
  if (!word) die('which ghost? (fleet-ghost list)', 2);
  const j = check(await call('GET', '', null));
  const w = String(word).toLowerCase();
  const g = j.ghosts.find(x => x.slug === w) || j.ghosts.find(x => x.name.toLowerCase() === w);
  if (!g) die(`there is no ghost '${word}' — fleet-ghost list shows them`);
  return g.slug;
}

function trigger(o) {
  if (!o.at) die('a routine needs --at HH:MM', 2);
  if (o.once) return { mode: 'once', date: o.once, at: o.at };
  if (!o.days) die('a routine needs --days mon,tue,… or --once YYYY-MM-DD', 2);
  const days = String(o.days).toLowerCase().split(/[,\s]+/).filter(Boolean).map((d) => {
    if (d === 'weekdays') return [1, 2, 3, 4, 5];
    if (d === 'daily' || d === 'everyday') return [0, 1, 2, 3, 4, 5, 6];
    const n = DAYS[d.slice(0, 3)];
    if (n === undefined) die(`'${d}' is not a day (mon … sun, weekdays, daily)`, 2);
    return [n];
  }).flat();
  return { mode: 'days', days, at: o.at };
}

const say = (s) => process.stdout.write(`${s}\n`);
const NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const when = (tr) => (!tr ? '?' : tr.mode === 'every' ? `every ${tr.minutes} min`
  : tr.mode === 'once' ? `once ${tr.date} ${tr.at}` : `${(tr.days || []).map(d => NAMES[d]).join(',')} ${tr.at}`);

async function main() {
  const { pos, opt } = parse(process.argv.slice(2));
  const [cmd, a1, a2, a3] = pos;
  if (!cmd || opt.help || cmd === 'help') { say(USAGE); return; }
  switch (cmd) {
    case 'list': case 'ls': {
      const j = check(await call('GET', '', null));
      if (opt.json) { say(JSON.stringify(j, null, 2)); return; }
      if (!j.ghosts.length) { say(`no ghosts yet (${j.home}) — fleet-ghost new --name "…" --role "…"`); return; }
      for (const g of j.ghosts) {
        say(`${g.slug}\t${g.name}\t${g.color}\t${g.status}${g.principal ? '\tprincipal' : ''}${g.heartbeat ? `\theartbeat ${g.heartbeat}m` : ''}`);
        for (const r of g.routines) say(`  routine ${r.id}\t${r.missing ? '(gone from automations)' : `${when(r.trigger)}\t${r.prompt}`}`);
      }
      return;
    }
    case 'new': {
      const ghost = { name: opt.name, about: opt.about, role: opt.role, color: opt.color, principal: opt.principal === true,
                      heartbeat: opt.heartbeat ?? 0, heartbeatText: opt['heartbeat-text'] };
      const j = await post('new', { ghost });
      say(j.text); if (j.warning) say(`but: ${j.warning}`);
      say(`slug: ${j.ghost.slug}`);
      // Each --hand is its own request, judged on its own and written down on its own, after the
      // ghost exists: the server decides whether this session may hand it over, not this command.
      let handed = true;
      for (const id of opt.hand || []) {
        const h = await call('POST', 'hand', { slug: j.ghost.slug, id, by: by() });
        if (h.status >= 400 || h.json?.ok === false) { handed = false; say(`not handed (${id}): ${h.json?.text || `HTTP ${h.status}`}`); }
        else say(h.json.text);
      }
      // Made is not started, and a caller has to be able to tell: a ghost that ran this reads
      // the exit status before it reads the words.
      if (j.started === false || !handed) process.exit(1);
      return;
    }
    case 'allows': {
      const j = check(await call('GET', '', null));
      const slug = a1 ? await slugOf(a1) : process.env.CLAUDE_FLEET_SLOT;
      const g = j.ghosts.find(x => x.slug === slug);
      if (!g) die(a1 ? `there is no ghost '${a1}'` : 'whose? Run it from the ghost\'s own session, or name the ghost', 2);
      const mine = (g.guard?.allows || []).filter(x => ['http', 'program', 'tool'].includes(x.kind));
      if (!mine.length) { say(`${g.name} has nothing it may do without asking yet`); return; }
      for (const x of mine) {
        const what = x.kind === 'http' ? `${x.method} ${x.host}${x.path}` : x.kind === 'program' ? `the program ${x.program}` : `the app tool ${x.tool}`;
        say(`${x.id}\t${what}${x.from ? `\t(handed by ${x.from}: not yours to hand on)` : ''}`);
      }
      return;
    }
    case 'hand': {
      if (!a1 || (!a2 && !opt.method && !opt.host && !opt.program && !opt.tool)) die('fleet-ghost hand <ghost> <id>   (fleet-ghost allows lists the ids)', 2);
      const rule = a2 ? null : opt.program ? { program: opt.program } : opt.tool ? { tool: opt.tool } : { method: opt.method || '*', host: opt.host, path: opt.path };
      say((await post('hand', { slug: await slugOf(a1), ...(a2 ? { id: a2 } : { rule }) })).text);
      return;
    }
    case 'edit': {
      const patch = {};
      for (const k of ['name', 'color', 'about', 'role']) if (opt[k] !== undefined) patch[k] = opt[k];
      say((await post('edit', { slug: await slugOf(a1), patch })).text);
      return;
    }
    case 'principal':
      say((await post('principal', { slug: opt.none ? null : await slugOf(a1) })).text);
      return;
    case 'heartbeat': {
      if (a2 === undefined) die('fleet-ghost heartbeat <ghost> <minutes|off>', 2);
      say((await post('heartbeat', { slug: await slugOf(a1), minutes: a2 === 'off' ? 0 : a2, text: opt.text })).text);
      return;
    }
    case 'routine': {
      if (a1 === 'add') {
        if (!opt.prompt) die('a routine needs --prompt "what the ghost is asked to do"', 2);
        const j = await post('routine-add', { slug: await slugOf(a2), routine: { ...trigger(opt), prompt: opt.prompt, about: opt.about } });
        say(`${j.text}: ${when(j.routine.trigger)}`);
        return;
      }
      if (a1 === 'remove' || a1 === 'rm') {
        if (!a3) die('fleet-ghost routine remove <ghost> <id> (fleet-ghost list shows the ids)', 2);
        say((await post('routine-remove', { slug: await slugOf(a2), id: a3 })).text);
        return;
      }
      die('fleet-ghost routine add|remove …', 2);
      return;
    }
    case 'start': say((await post('start', { slug: await slugOf(a1) })).text); return;
    case 'remove': case 'rm': say((await post('remove', { slug: await slugOf(a1) })).text); return;
    case 'ask': {
      const question = pos.slice(1).join(' ').trim();
      if (opt.withdraw) {
        if (question || opt.key !== undefined || opt.choice || opt.browser) die('--withdraw takes back the question that is open, and goes alone: fleet-ghost ask --withdraw', 2);
        if (!by()) die('only the ghost that asked takes its question back, from its own session; you can skip it in its chat', 2);
        say((await post('ask-withdraw', {})).text);
        return;
      }
      if (!question) die('fleet-ghost ask [--key "friendly name" | --choice "…" --choice "…" | --browser] "the question"  (or fleet-ghost ask --withdraw)', 2);
      if (!by() && !opt.ghost) die('which ghost asks? Run it from the ghost\'s own session, or add --ghost <ghost>', 2);
      if (opt.browser && (opt.key !== undefined || opt.choice)) die('a --browser ask has its own two answers, Show the browser and Not now: no --key, no --choice', 2);
      const j = await post('ask', { question, ...(opt.browser ? { browser: true } : {}), ...(opt.key !== undefined ? { key: opt.key } : {}), ...(opt.choice ? { choices: opt.choice } : {}), ...(by() ? {} : { slug: await slugOf(opt.ghost) }) });
      say(j.text);
      return;
    }
    // ASK ME FIRST: the owner wrote a rule in words, and the ghost asked to make it exact answers
    // with its form. The owner sees that form and confirms it; until then it holds nothing.
    case 'rule': {
      if (!a1) die('fleet-ghost rule <id> --method DELETE --host 127.0.0.1:8899 --path "/orders/*"  (or --program NAME, or --tool NAME, or --click NAME)', 2);
      if (!by() && !opt.ghost) die('which ghost\'s rule? Run it from the ghost\'s own session, or add --ghost <ghost>', 2);
      const rule = opt.program ? { program: opt.program } : opt.tool ? { tool: opt.tool } : opt.click ? { click: opt.click } : { method: opt.method || '*', host: opt.host, path: opt.path };
      const j = await post('rule-propose', { id: a1, rule, ...(by() ? {} : { slug: await slugOf(opt.ghost) }) });
      say(j.text);
      return;
    }
    // The route refuses any ghost, this one's own session included (its `by`), so only the owner,
    // from a terminal of their own, throws it.
    case 'screen': {
      if (!a1 || !['on', 'off'].includes(a2)) die('fleet-ghost screen <ghost> on|off', 2);
      say((await post('screen', { slug: await slugOf(a1), on: a2 === 'on' })).text);
      return;
    }
    case 'browser': {
      if (!a1 || !['on', 'off'].includes(a2)) die('fleet-ghost browser <ghost> on|off', 2);
      say((await post('browser', { slug: await slugOf(a1), on: a2 === 'on' })).text);
      return;
    }
    default: die(`unknown command '${cmd}'\n${USAGE}`, 2);
  }
}
main().catch(e => die(e.message));
