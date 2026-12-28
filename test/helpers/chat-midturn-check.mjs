#!/usr/bin/env node
// test/helpers/chat-midturn-check.mjs — what is written to a session while it works stands in its chat once, in its
// place, from the tap to the answer.
//
//     node test/helpers/chat-midturn-check.mjs                # one "name <US> want <US> got" row per check
//     node test/helpers/chat-midturn-check.mjs --web <dir>    # another built client, with its ui/ (how rows were seen red)
//     node test/helpers/chat-midturn-check.mjs --reader <f>   # another bin/fleet-read
//     node test/helpers/chat-midturn-check.mjs --unit         # the matching alone, with no browser
//     node test/helpers/chat-midturn-check.mjs --shots <dir>  # a picture of the phone at each step
//
// THE REPORT, from a phone: messages sent to a WORKING session were not in its chat, others stood in the wrong place
// (one just sent over an older answer, one from two minutes ago under a newer one), and a computer showed them right.
// Two halves made it: the reader never gave those messages back (bin/fleet-read), and the page, which draws a sent
// message itself until the reader has it, put it after whatever row it held then and dropped it after two minutes.
//
// SO BOTH HALVES ARE THE REAL ONES HERE. The server is a stand-in, but its /api/session is bin/fleet-read --json over
// a transcript this check writes a line at a time, as Claude Code files it. First the matching by itself (web/ui/
// outbox.js, in this process), then the page at a phone's size.
//   WHAT IS READ IS EVERY FRAME AND NOT THE END. A bubble that is gone for one poll, or there twice, is right again two
// seconds later, so the page counts each message at every change it draws, and a row says the fewest and the most.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import { launch, sleep } from '../../lib/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const READER = path.resolve(opt('--reader') || path.join(ROOT, 'bin', 'fleet-read'));
const SHOTS = opt('--shots');
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// ── 1. the matching ─────────────────────────────────────────────────────────
{
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); } };
  const real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  const { post, reconcile, settle, outbox, wasNote, fill, lookFor } = await import(pathToFileURL(path.join(WEB, 'ui', 'outbox.js')));
  const s = () => Math.floor(Date.now() / 1000);
  let n = 0;
  const box = () => `acme-api/unit-${++n}`;
  const keyed = (msgs) => { const seen = new Map(); return msgs.map(m => { const k = `${m.ts}:${m.role}`, i = seen.get(k) || 0; seen.set(k, i + 1); return [`${k}:${i}`, m]; }); };
  const me = (ts, text) => ({ role: 'user', ts, text }), ai = (ts, text) => ({ role: 'assistant', ts, text });
  const send = async (key, message, page, more = {}) => { const p = post(key, { message, page, ...more }, async () => ({ into: true })); await p.done; return p.id; };
  // One draw, as the page makes it: what waits, and what the draw then forgets.
  const draw = (key, msgs, { queued = [], busy = true } = {}) => { const r = reconcile(key, keyed(msgs), queued, busy); settle(key, r.confirmed); return { ...r, words: r.waiting.map(i => i.message) }; };

  {
    const key = box(), t = s(), before = [ai(t - 50, 'Shall I?'), me(t - 40, 'yes')];
    const a = await send(key, 'yes', { messages: before }), b = await send(key, 'yes', { messages: before });
    is('two messages alike: neither is taken for an older one that says the same', ['yes', 'yes'], draw(key, before).words);
    const one = [...before, me(t, 'yes')], r1 = draw(key, one);
    is('...the first to be read is the first, and the other still waits', [['yes'], a], [r1.words, r1.alias.get(`${t}:user:0`)]);
    const r2 = draw(key, [...one, me(t, 'yes')]);
    is('...and the second is the second, in the same second', [[], b], [r2.words, r2.alias.get(`${t}:user:1`)]);
  }
  for (const [what, words, filed] of [
    ['a picture', 'look at [Image 1: /up/a1b2.png] and say', 'look at [Image 1: /up/a1b2.png] and say'],
    ['a list of files', 'both of these\n\nAttached files (open them from these paths):\n- /up/a.pdf\n- /up/b.pdf', 'both of these\n\nAttached files (open them from these paths):\n- /up/a.pdf\n- /up/b.pdf'],
    ['lines the terminal folds', 'first line\r\n\r\n  second\u00a0line  ', 'first line\n\n  second line'],
  ]) {
    const key = box(), t = s(), id = await send(key, words, { messages: [ai(t - 9, 'On it.')] });
    const r = draw(key, [ai(t - 9, 'On it.'), me(t, filed)]);
    is(`a message with ${what} is matched with its own copy`, [[], id], [r.words, r.alias.get(`${t}:user:0`)]);
  }
  {
    const key = box(), t = s();
    let go; const heard = new Promise(r => { go = r; });
    const p = post(key, { message: '', voice: true, secs: 3, page: { messages: [] } }, async (it) => { await heard; fill(key, it.id, 'check the tests'); return { into: true }; });
    is('a voice note not heard yet waits, whatever else is said', [''], draw(key, [me(t, '')]).words);
    go(); await p.done;
    const r = draw(key, [me(t, 'check the tests')]);
    is('...and once heard and read it is its own copy, which keeps the note\'s mark', [[], true], [r.words, wasNote(r.alias.get(`${t}:user:0`))]);
  }
  {
    const key = box(), t = s(), page = [ai(t - 5, 'Running the suites.')];
    await send(key, 'how is it going?', { messages: page }); await send(key, '/compact', { messages: page });
    skew += 10 * 60e3;
    is('a message to a session that has worked ten minutes on one step still waits, and a command does not', ['how is it going?'], draw(key, page).words);
    is('...the moment that step ends, it is not dropped for being old', ['how is it going?'], draw(key, page, { busy: false }).words);
    skew += 3 * 60e3;
    is('...and one that no copy has come of, two minutes after the work stopped, goes', [], draw(key, page, { busy: false }).words);
    is('...for good', 0, outbox(key).length);
    const k2 = box(); await send(k2, 'hello?', { messages: page }); skew += 3 * 60e3;
    is('a caller that cannot say whether the session works drops it after two minutes, as before', [], draw(k2, page, { busy: null }).words);
  }
  {
    const key = box(), t = s(), page = [ai(t - 5, 'Running.')], q = [{ at: t, text: 'then the web half' }], k = `q:${t}:then the web half`;
    const id = await send(key, 'then the web half', { messages: page });
    const r1 = draw(key, page, { queued: q });
    is('one the session holds in its queue is drawn as queued, under its own key, and not as waiting too', [[], id, false], [r1.words, r1.alias.get(k), !!r1.over?.has(k)]);
    const r2 = draw(key, page, { queued: [] });
    is('...out of the queue and not written down yet, it is still there', ['then the web half'], r2.words);
    const r3 = draw(key, [...page, me(t + 4, 'then the web half')]);
    is('...and then it is its copy', [[], id], [r3.words, r3.alias.get(`${t + 4}:user:0`)]);
    const k2 = box(); await send(k2, 'then the web half', { messages: page }); draw(k2, page, { queued: q });
    const r4 = draw(k2, [...page, me(t + 4, 'then the web half')], { queued: q });
    const r5 = draw(k2, [...page, me(t + 4, 'then the web half')], { queued: q });
    is('written down while the queue still has it, the queue\'s is the one not drawn, for as long as it has it', [[], true, true], [r4.words, !!r4.over?.has(k), !!r5.over?.has(k)]);
    const k3 = box(); await send(k3, 'then the web half', { messages: page }); draw(k3, page, { queued: q });
    draw(k3, page); skew += 15e3;
    is('taken out of the queue from another place, it does not stay for two minutes', [], draw(k3, page).words);
  }
  // THE PAGE BEGINS AFTER IT: a phone put away comes back to the newest twenty of an hour's work. `said` is the whole
  // conversation, read as the server gives it and looked through by the client's own way (sent.js).
  const { arrivedAt } = await import(pathToFileURL(path.join(WEB, 'ui', 'sent.js')));
  const steps = (t, n) => Array.from({ length: n }, (_, i) => ai(t + i, `step ${t + i}`));
  const talk = (said) => ({ said, asked: 0, down: false,
    page(limit = 20, before = null) { const all = this.said.filter(m => before === null || m.ts < Number(before)), messages = all.slice(-limit); return { messages, next_before: all.length > limit ? String(messages[0].ts) : null }; },
    async open(key) {
      const once = () => { const p = this.page(), r = reconcile(key, keyed(p.messages), [], true, !!p.next_before); settle(key, r.confirmed); return r; };
      const find = (it) => { this.asked++; return arrivedAt({ session: async (_p, _s, at, { limit }) => { if (this.down) throw new Error('no line'); return this.page(limit, at); } }, 'acme-api', 'api-fix', it.message, it); };
      const r = once(); if (lookFor && r.look.length) { const looked = lookFor(key, r.look, find); if (this.down) await Promise.race([looked, sleep(50)]); else await looked; }
      return [r.waiting.map(i => i.message), once().waiting.map(i => i.message)];
    } });
  {
    const key = box(), t = s(), c = talk(steps(t - 30, 30));
    await send(key, 'also this', c.page()); c.said.push(...steps(t, 5), me(t + 65, 'also this'), ...steps(t + 66, 60)); skew += 3600e3;
    is('read while the phone was away and further up than its page: not under what was said since, nor while it is looked for', [[], []], await c.open(key));
    is('...and it is let go', [1, 0], [c.asked, outbox(key).length]);
    const k2 = box(), t2 = s(), d = talk(steps(t2 - 30, 30)); await send(k2, 'also this', d.page()); d.said.push(...steps(t2, 40));
    is('not read yet, it still waits, last, and is looked for once', [['also this'], ['also this'], 1], [(await d.open(k2))[1], (await d.open(k2))[0], d.asked]);
    const k3 = box(), t3 = s(), e = talk(steps(t3 - 30, 30)); await send(k3, 'go on', e.page()); await send(k3, 'go on', e.page()); e.said.push(me(t3 + 3, 'go on'), ...steps(t3 + 4, 60));
    is('the same words sent twice and read once: one still waits', [['go on'], 1], [(await e.open(k3))[1], outbox(k3).length]);
    const k4 = box(), t4 = s(), f = talk(steps(t4 - 30, 30)); await send(k4, 'also this', f.page()); f.said.push(...steps(t4, 60)); f.down = true;
    is('a look that fails draws it nowhere and keeps it', [[], [], 1], [...(await f.open(k4)), outbox(k4).length]);
    const k5 = box(), t5 = s(), g = talk(steps(t5 - 30, 30)); await post(k5, { message: 'not sent', page: g.page() }, async () => null).done; g.said.push(...steps(t5, 60)); skew += 3600e3;
    is('one that never left stays where it is, and is not looked for', [['not sent'], ['not sent'], 0], [...(await g.open(k5)), g.asked]);
  }
  Date.now = real;
}

if (process.argv.includes('--unit')) process.exit(0);

// ── 2. the page ─────────────────────────────────────────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-midturn-'));
const FLEET = path.join(TMP, 'fleet'), LOG = path.join(TMP, 't.jsonl');
fs.mkdirSync(FLEET);
fs.writeFileSync(path.join(FLEET, 'mid-1.json'), JSON.stringify({ session_id: 'mid-1', sock: 'cf-scratch', slot: 'api-fix', transcript: LOG, ts: 1 }));
const iso = (t) => new Date(t * 1000).toISOString();
const line = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const now = () => Math.floor(Date.now() / 1000);
const wrote = (content, { t = now(), stop = 'tool_use' } = {}) => line({ type: 'assistant', thinkingDisplay: 'updates', message: { role: 'assistant', stop_reason: stop, content }, timestamp: iso(t) });
const note = (text) => { wrote([{ type: 'thinking', thinking: '', signature: 'c2ln' }]); wrote([{ type: 'thinking', thinking: text, signature: 'c2ln' }]); };
const call = (id, command) => wrote([{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
const result = (id) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, timestamp: iso(now()) });
const typed = (text) => line({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text }, timestamp: iso(now()) });
// A long one is filed as the paste it was.
const paste = (text) => (text.split('\n').length > 4 ? `<pasted_content id="p1">\n${text}\n</pasted_content id="p1">` : text);
const readMidTurn = (m) => line({ type: 'attachment', attachment: { type: 'queued_command', prompt: paste(m.text), commandMode: 'prompt', humanTurn: true, origin: { kind: 'human' }, timestamp: iso(m.at) }, timestamp: iso(m.at) });

const st = { sent: [], queue: [], status: 'working', queues: false, away: false };
const card = (name, status) => ({ name, label: null, status, folder: name, branch: 'main', agent: 'claude', pr: null, msg: '', age: 60, attached: false, sched: null, limit_at: null, lead: name === 'master', exited: false, parent: null, workers: null, sub_head: false });
const cards = () => [card('master', 'ready'), card('api-fix', st.status)];
const read = (q) => new Promise((done) => execFile(READER, ['-s', 'cf-scratch', 'api-fix', '--json', '--limit', q('limit') || '20', ...(q('before') ? ['--before', q('before')] : [])],
  { env: { ...process.env, TMUX: '', CLAUDE_FLEET_DIR: FLEET }, maxBuffer: 32e6 }, (e, out) => { try { done(JSON.parse(out)); } catch { done(null); } }));
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, q = (k) => u.searchParams.get(k) || '';
  const json = (code, j) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify(j)); };
  if (!p.startsWith('/api/')) {
    const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
    if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
    return fs.readFile(f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
    });
  }
  if (p === '/api/health') return json(200, { ok: true, version: 'chat-midturn-check' });
  if (p === '/api/projects') return json(200, { ok: true, hosts: [], jarvis_enabled: false, projects: [{ name: 'acme-api', profile: 'work', path: '/Users/you/gf-demo/acme-api', agent: null, model: null, sched: null,
    sessions: { need: 0, working: 1, parked: 0, total: 2 }, session_list: cards().map(c => ({ name: c.name, status: c.status, ts: now() - 60, lead: c.lead })) }] });
  if (p === '/api/digest') return json(200, { ok: true, projects: [{ name: 'acme-api', sessions: cards().map(c => ({ name: c.name, status: c.status, ts: 0, lead: c.lead })) }] });
  if (p === '/api/grid') return json(200, { ok: true, project: 'acme-api', profile: 'work', counts: {}, cards: cards() });
  if (p === '/api/settings') return json(200, { global_nudge: false, sessions: {} });
  if (p === '/api/ui-mode') return json(200, { ok: true, mode: 'ghostfleet', ask: false });
  if (p === '/api/waiting') return json(200, { ok: true, items: [], away: [] });
  if (p === '/api/voice') return json(200, { ok: true, voice: { ready: false, why: null, fix: null }, speak: { ready: false, why: null, fix: null }, machine: 'laptop' });
  if (p === '/api/pane') return json(200, { ok: true, project: 'acme-api', session: q('session'), scrollback: 0, at: now(), pane: '', prompt: null });
  if (p === '/api/session' && st.away) return json(503, { ok: false, text: 'the phone is away' });
  if (p === '/api/session') { const page = await read(q); return page ? json(200, { ...page, ...(q('before') ? {} : { queue: st.queue.slice() }) }) : json(502, { ok: false, text: 'the reader did not answer' }); }
  if (p === '/api/verb') {
    let raw = '';
    for await (const c of req) raw += c;
    const { tool, args: a } = JSON.parse(raw);
    if (tool !== 'fleet_send') return json(400, { ok: false, text: `unexpected ${tool}` });
    const m = { text: a.prompt, at: now() };
    st.sent.push(m);
    if (st.queues) st.queue.push({ at: m.at, text: m.text });
    return json(200, { ok: true, text: 'sent', ...(st.queues ? { queued: 'turn' } : { into: true }) });
  }
  return json(404, { ok: false, text: 'not in the stand-in' });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

// The page's clock can be moved, and every change it draws is counted: how many bubbles say each message now, from
// the first time one does. `__watch` takes [what it is called, words only that message has].
const INIT = `(() => {
  try { sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'chat-midturn-token', exp: Date.now() / 1000 + 7200 })); localStorage.setItem('gfw.lang', 'en'); } catch {}
  const real = Date.now.bind(Date); window.__skew = 0; Date.now = () => real() + window.__skew;
  window.__watch = []; window.__seen = {};
  const count = () => { const said = [...document.querySelectorAll('.chat .msg .bubble')].map(b => b.textContent);
    if (!document.querySelector('.chat')) return;
    for (const [name, words] of window.__watch) { const n = said.filter(x => x.includes(words)).length, s = window.__seen[name]; if (!s) { if (n) window.__seen[name] = [n, n]; } else { s[0] = Math.min(s[0], n); s[1] = Math.max(s[1], n); } } };
  new MutationObserver(count).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

let b = null;
try {
  typed('Run every suite, and tell me when it is green.');
  note('Starting with acme-api.');
  call('c1', 'pnpm test --filter acme-api'); result('c1');
  wrote([{ type: 'text', text: 'acme-api is green: 214 passed.' }]);
  call('c2', 'pnpm test --filter acme-web');

  b = await launch({ width: 390, height: 844, scale: 2, mobile: true });
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await b.call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#/p/acme-api/s/api-fix` });
  const until = async (fn, arg, ms = 12000) => { const end = Date.now() + ms; for (;;) { const v = await b.evaluate(fn, arg).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(60); } };
  const says = (words) => until((w) => (document.querySelector('.chat')?.textContent || '').includes(w), words);
  // The chat as it is read, top to bottom, each line cut to its first words.
  const drawn = () => b.evaluate(() => [...document.querySelectorAll('.chat .msg')].map(m => `${m.classList.contains('me') ? 'me' : 'ai'}: ${m.querySelector('.bubble').textContent.replace(/\s+/g, ' ').trim().slice(0, 24)}`));
  const seen = (name) => b.evaluate((w) => window.__seen[w] || null, name);
  const send = async (name, words, text) => {
    await b.evaluate(([w, x]) => { window.__watch.push([w, x]); document.querySelector('.composer textarea').focus(); }, [name, words]);
    const n = st.sent.length;
    await b.call('Input.insertText', { text }); await sleep(80);
    await b.evaluate(() => document.querySelector('.composer button[type=submit]').click());
    const end = Date.now() + 8000; while (st.sent.length === n && Date.now() < end) await sleep(40);
    // Its element is marked, to ask later whether the copy took it over or a new one was drawn.
    await until((w) => { const m = [...document.querySelectorAll('.chat .msg')].find(x => x.querySelector('.bubble').textContent.includes(w)); if (m) m.__first = true; return !!m; }, words);
    return st.sent[n];
  };
  const same = (words) => b.evaluate((w) => { const ms = [...document.querySelectorAll('.chat .msg')].filter(x => x.querySelector('.bubble').textContent.includes(w)); return ms.length === 1 && ms[0].__first === true; }, words);
  let shot = 0;
  const picture = async (name) => { if (!SHOTS) return; await sleep(700); fs.mkdirSync(SHOTS, { recursive: true }); const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${++shot}-${name}.png`), Buffer.from(data, 'base64')); };

  is('a working session\'s chat opens on what it was asked and what it says on the way', true, !!(await says('Starting with acme-api.')) && !!(await says('214 passed')));
  const START = ['me: Run every suite, and tel', 'ai: Starting with acme-api.', 'ai: acme-api is green: 214 p'];
  const LONG = 'Also, before you finish:\n- the billing-svc caller\n- the toolbox build\n- the release notes\n- and the changelog line';
  const one = await send('one', 'how is it going', 'how is it going?');
  const two = await send('two', 'look at this one', 'look at this one [Image 1: /up/a1b2.png]');
  const three = await send('three', 'before you finish', LONG);
  const MINE = ['me: how is it going?', 'me: look at this one [Image ', 'me: Also, before you finish:'];
  is('three messages sent while it works stand last, in the order they were sent', [...START, ...MINE], await drawn());
  await picture('sent');

  // It goes on with what it was doing, which it said before it had read any of them.
  result('c2'); note('acme-web is slow; still on it.'); call('c3', 'pnpm test --filter billing-svc');
  await says('acme-web is slow');
  const SLOW = 'ai: acme-web is slow; still ';
  is('what it says before it has read them goes over them', [...START, SLOW, ...MINE], await drawn());
  await b.evaluate(() => { window.__skew += 10 * 60e3; }); await sleep(2600);
  is('ten minutes into one step they are still there', [...START, SLOW, ...MINE], await drawn());

  // The step ends and it reads two of the three.
  result('c3'); readMidTurn(one); readMidTurn(two); note('Going well: two of three are green.');
  await says('two of three are green');
  is('read, each is where it was read, and what it says next is under it', [...START, SLOW, MINE[0], MINE[1], 'ai: Going well: two of three', MINE[2]], await drawn());
  await picture('two-read');
  readMidTurn(three); note('Those four are on the list.'); call('c4', 'pnpm build'); result('c4');
  wrote([{ type: 'text', text: 'All green, and the four extras are done.' }], { stop: 'end_turn' });
  st.status = 'ready';
  await says('All green');
  const DONE = [...START, SLOW, MINE[0], MINE[1], 'ai: Going well: two of three', MINE[2], 'ai: Those four are on the li', 'ai: All green, and the four '];
  is('answered, the chat is the conversation in its order', DONE, await drawn());
  await sleep(600);
  await picture('answered');
  for (const [name, words, what] of [['one', 'how is it going', 'a short one'], ['two', 'look at this one', 'one with a picture'], ['three', 'before you finish', 'a long one']])
    is(`${what} was never gone and never twice, and its copy took over its bubble`, [[1, 1], true], [await seen(name), await same(words)]);

  // ONE THE SESSION HOLDS IN ITS QUEUE: for a moment in both places, or in neither.
  st.queues = true; st.status = 'working'; call('c5', 'pnpm lint');
  const four = await send('four', 'then the release notes', 'then the release notes');
  await until(() => !!document.querySelector('.chat .msg.pending')); await b.evaluate(() => { [...document.querySelectorAll('.chat .msg')].at(-1).__first = true; });
  result('c5'); wrote([{ type: 'text', text: 'Lint is clean.' }], { stop: 'end_turn' });
  await says('Lint is clean'); typed(four.text); await sleep(2600);
  st.queue = []; await sleep(2600);
  is('one from the queue, written down before the queue lets it go, is not there twice', [[1, 1], true], [await seen('four'), await same('then the release notes')]);
  const five = await send('five', 'and tag it', 'and tag it');
  await until(() => !!document.querySelector('.chat .msg.pending')); await sleep(300);
  st.queue = []; await sleep(2600); typed(five.text); note('Tagging.');
  await says('Tagging.');
  is('...and one the queue lets go before it is written down is not gone', [[1, 1], true], [await seen('five'), await same('and tag it')]);
  is('...and both are in their place', [...DONE, 'ai: Lint is clean.', 'me: then the release notes', 'me: and tag it', 'ai: Tagging.'], await drawn());

  // THE PHONE IS PUT AWAY while the session works, and what was sent is read, a conversation is made shorter and
  // thirty more things are said before it is back.
  st.queues = false; call('c6', 'pnpm release --dry-run');
  const six = await send('six', 'say when the notes', 'say when the notes are up');
  st.away = true; await sleep(300); result('c6'); readMidTurn(six); note('The notes are up.');
  line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: iso(now()) });
  // Two minutes a step.
  for (let i = 1; i <= 30; i++) wrote([{ type: 'text', text: `Release step ${i}.` }], { t: six.at + i * 120 });
  wrote([{ type: 'text', text: 'Nearly there.' }], { t: six.at + 3660 });
  await b.evaluate(() => { window.__skew += 3700e3; }); st.away = false;
  await says('Nearly there.'); await sleep(2600);
  is('back after an hour, the last thing in the chat is the last thing said, and not what was sent before it', 'ai: Nearly there.', (await drawn()).at(-1));
  const times = () => b.evaluate(() => [...document.querySelectorAll('.chat .msg')].filter(m => m.querySelector('.bubble').textContent.includes('say when the notes')).length);
  is('...where it is not drawn at all', 0, await times());
  await picture('back');
  for (let i = 0; i < 6 && !(await times()); i++) { await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); }); await sleep(900); }
  is('...and it is in its place, once, for who goes up to it', [1, true], [await times(), await b.evaluate(() => { const all = [...document.querySelectorAll('.chat .msg')].map(m => m.querySelector('.bubble').textContent); return all.findIndex(x => x.includes('say when the notes')) < all.findIndex(x => x.includes('The notes are up')); })]);
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) console.log('#SKIP' + US + 'a message sent mid-turn, in the page' + US + 'no chrome to look in');
  else is('the page: ran', 'yes', `no: ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' ')}`);
} finally {
  if (b) await b.close();
  try { server.closeAllConnections?.(); server.close(); } catch {}
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(0);
