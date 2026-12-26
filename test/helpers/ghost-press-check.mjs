#!/usr/bin/env node
// HOW LONG A GHOST'S PRESS TAKES, AND WHAT IT SAYS WHEN IT DOES NOT KNOW: lib/ghost-browser.mjs run
// against a browser that is not one. What a slow machine does by luck is done here on purpose: a call
// that is never answered, a frame that goes while it is being read, a page that takes a press seconds
// after it was sent, an owner's server that says nothing. So no Chrome is needed, and none is started.
//
// The stand-in speaks the browser's own protocol over the same wire (lib/browser.mjs cdpOver) and
// answers what the engine asks of a page: one tab, with a button in it, and any frames of another site
// a row puts beside it, each with a session of its own as Chrome gives them. `hold` keeps an answer
// back, for a while or for good. Every row's clock is the real one, and the rows run side by side.
//
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cdpOver } from '../../lib/browser.mjs';
import { GhostBrowser } from '../../lib/ghost-browser.mjs';
import { SESSION_FN, DOC_FN } from '../../lib/ghost-forms.mjs';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'gp-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const never = new Promise(() => {});
const SITE = 'https://shop.example.com', AD = 'https://ads.example.net';

// ── the browser that is not one ────────────────────────────────────────────────────────────────
class Stand {
  constructor({ frames = 0, target = {} } = {}) {
    this.sent = []; this.answers = []; this.holds = []; this.n = 0; this.focused = null; this.text = 'as it was';
    this.target = { tag: 'button', type: 'button', submits: false, password: false, otp: false, editable: false, disabled: false, connected: true, called: { attrs: ['save', 'save'], hint: '', autocomplete: '' }, ...target };
    this.sessions = new Map([['S0', { frame: 'F0', url: `${SITE}/quote`, origin: SITE }]]);
    for (let i = 1; i <= frames; i++) this.sessions.set(`S${i}`, { frame: `F${i}`, url: `${AD}/part?i=${i}`, origin: AD });
    this.wire = { onMessage: (f) => { this.hear = f; }, onClose: (f) => { this.closed = f; }, send: (s) => this.asked(JSON.parse(s)), close: () => {} };
  }
  // Keeps back the answer of the calls `which` picks: `ms`, a promise to wait for, or nothing for good.
  // `then` runs as the call is heard. `times`: how many calls it is for.
  hold(which, ms = never, { then = null, times = Infinity } = {}) { this.holds.push({ which, ms, then, times }); return this; }
  event(method, params, sessionId) { if (this.hear) this.hear(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) })); }
  // A session goes: what was asked of it is never answered, as in Chrome.
  gone(sid) { this.sessions.delete(sid); this.event('Target.detachedFromTarget', { sessionId: sid }, sid === 'S0' ? undefined : 'S0'); }
  asked(m) {
    const { id, method, params: p = {}, sessionId: sid } = m, now = Date.now();
    this.sent.push({ method, p, sid, at: now });
    const answer = (x) => {
      if (sid && !this.sessions.has(sid)) return this.hear(JSON.stringify({ id, error: { code: -32001, message: 'Session with given id not found.' } }));
      return this.hear(JSON.stringify(x instanceof Error ? { id, error: { message: x.message } } : { id, result: x }));
    };
    const h = this.holds.find((x) => x.times > 0 && x.which(method, p, sid));
    let wait = 0;
    if (h) { h.times--; wait = h.ms; if (h.then) setImmediate(h.then); }
    // A page's own timer is answered when it is due, on top of whatever is kept back.
    const timer = /setTimeout\(r, ms\)/.test(p.functionDeclaration || '') ? p.arguments[0].value : 0;
    const was = sid ? this.sessions.get(sid) : null;
    (async () => {
      if (sid && !was) return void setImmediate(() => answer({}));
      if (wait instanceof Promise) await wait; else if (wait) await sleep(wait);
      if (timer) await sleep(timer); else await new Promise(setImmediate);
      if (sid && !this.sessions.has(sid)) return;      // it went with this call unanswered
      answer(this.reply(method, p, sid));
    })();
  }
  reply(method, p, sid) {
    const s = this.sessions.get(sid);
    if (method === 'Target.setAutoAttach' && !sid) {
      setImmediate(() => {
        this.event('Target.attachedToTarget', { sessionId: 'S0', waitingForDebugger: false, targetInfo: { type: 'page', targetId: 'T0', url: `${SITE}/quote`, title: 'Quote' } });
        for (const [k, x] of this.sessions) if (k !== 'S0') this.event('Target.attachedToTarget', { sessionId: k, waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: x.frame, url: x.url } }, 'S0');
      });
      return {};
    }
    if (method === 'Target.getTargets') return { targetInfos: [{ type: 'page', targetId: 'T0', url: `${SITE}/quote`, title: 'Quote' }] };
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: s.frame, url: s.url, securityOrigin: s.origin }, childFrames: sid === 'S0' ? [...this.sessions].filter(([k]) => k !== 'S0').map(([, x]) => ({ frame: { id: x.frame, url: x.url, securityOrigin: x.origin } })) : [] } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: ++this.n };
    if (method === 'DOM.resolveNode') return { object: { objectId: `o${p.backendNodeId}` } };
    if (method === 'DOM.describeNode') return { node: { localName: this.target.tag, backendNodeId: 10 } };
    if (method === 'Accessibility.getPartialAXTree') return { nodes: [{ backendDOMNodeId: p.backendNodeId, role: { value: this.target.type === 'radio' ? 'radio' : this.target.editable ? 'textbox' : 'button' }, name: { value: 'Save' } }] };
    if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] };
    if (method === 'Runtime.callFunctionOn') {
      const f = p.functionDeclaration, value = (v) => ({ result: { value: v } });
      if (/connected: el\.isConnected/.test(f)) return value(this.target);
      if (/^function \(x, y\)/.test(f)) return value(true);
      if (/getElementsByTagName\('\*'\)/.test(f)) return value(sid === 'S0' ? this.text : s.frame);
      if (/indeterminate/.test(f)) return value(this.target.type === 'radio' ? 'on' : null);
      if (/^function \(\) \{\s*let a = document\.activeElement;[\s\S]*return a;\s*\}$/.test(f)) return { result: this.focused ? { objectId: 'o10' } : {} };
      if (f === SESSION_FN) return value(null);
      if (f === DOC_FN) return value('d1');
      if (/return a === this/.test(f)) return value(true);
      return value(undefined);
    }
    return {};
  }
  // A request of the page's, as Chrome pauses it.
  request(method, url, type = 'Fetch', sid = 'S0') { const requestId = `r${++this.n}`; this.event('Fetch.requestPaused', { requestId, request: { url, method }, resourceType: type, frameId: this.sessions.get(sid)?.frame }, sid); return requestId; }
  // What became of it: 'sent', 'stopped', or '' while neither.
  became(id) { const x = this.sent.find((y) => y.p.requestId === id && /^Fetch\.(continue|fail|fulfill)Request$/.test(y.method)); return !x ? '' : x.method === 'Fetch.continueRequest' ? 'sent' : 'stopped'; }
  inputs() { return this.sent.filter((x) => /^Input\.dispatch/.test(x.method)).map((x) => x.p.type); }
}
let made = 0;
// An engine on a stand-in, the browser started, and the one thing on its page at ref e1. `check`: the
// owner's server; it says yes when a row gives none.
async function engine(o = {}) {
  const stand = new Stand(o), dir = path.join(tmp, `g${++made}`), asked = [];
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  const check = async (r) => { asked.push(r); return o.check ? o.check(r) : { verdict: 'allow' }; };
  const gb = new GhostBrowser({ dir, state: path.join(dir, 'state'), ports: [1], check, signins: async () => ({ signins: [] }), fill: async () => ({ ok: false }), find: () => ({ ok: true, path: '/not/a/browser' }) });
  gb.startPiped = async () => { gb.b = { cdp: cdpOver(stand.wire, 30000), pid: 0, child: null, tree: { kill() {} }, via: 'pipe' }; };
  const why = await gb.begin();
  if (why) throw new Error(why);
  for (let i = 0; i < 100 && gb.sessions.size < stand.sessions.size; i++) await sleep(5);
  await Promise.all(gb.armed.values());
  gb.refs.set('e1', { sid: o.at || 'S0', node: 10, frameId: stand.sessions.get(o.at || 'S0').frame, page: 'T0', role: 'button', name: 'Save' });
  const press = async (tool = 'click', args = { ref: 'e1' }) => {
    const t0 = Date.now(), r = await gb.call(tool, args);
    return { ms: Date.now() - t0, error: !!r.isError, text: r.content.map((c) => c.text).join('\n') };
  };
  // What the owner's server was asked before the press, and told after it.
  return { gb, stand, asked, press, asks: () => asked.filter((x) => !x.did && !x.sent), sents: () => asked.filter((x) => x.sent), did: () => asked.filter((x) => x.did).at(-1)?.did };
}
const isTree = (sid) => (m, p, s) => m === 'Page.getFrameTree' && s === sid;
const isSignature = (sid) => (m, p, s) => s === sid && /getElementsByTagName\('\*'\)/.test(p.functionDeclaration || '');
const isRead = (m, p) => /connected: el\.isConnected/.test(p.functionDeclaration || '');
const isHit = (m, p) => /^function \(x, y\)/.test(p.functionDeclaration || '');

const checks = [];
const row = (f) => checks.push(f);

// ── a call to a session that has gone ──────────────────────────────────────────────────────────
row(async () => {
  let hear;
  const cdp = cdpOver({ onMessage: (f) => { hear = f; }, onClose: () => {}, send: () => {}, close() {} }, 4000), t0 = Date.now();
  const said = (p) => p.then((x) => `answered ${x.ok}`, (e) => e.message.replace(/^\{"message":"|"\}$/g, '')).then((x) => [x, Date.now() - t0 < 1000]);
  const lost = said(cdp.send('Page.getFrameTree', {}, 'A')), other = said(cdp.send('Page.enable', {}, 'B')), top = said(cdp.send('Target.getTargets'));
  hear(JSON.stringify({ method: 'Target.detachedFromTarget', params: { sessionId: 'A' } }));
  hear(JSON.stringify({ id: 2, result: { ok: 2 } })); hear(JSON.stringify({ id: 3, result: { ok: 3 } }));
  is('a call to a session that goes before it answers fails at once, naming it, and the others are answered as ever',
     [['Page.getFrameTree: its page or frame went before it answered', true], ['answered 2', true], ['answered 3', true]], [await lost, await other, await top]);
});
for (const [when, which, nth] of [['as the button is looked for', isTree('S3'), 0], ['as the page is read before the press', isSignature('S3'), 0], ['as it is read after', isSignature('S3'), 1]]) {
  row(async () => {
    const e = await engine({ frames: 6, target: { tag: 'input', type: 'radio' } });
    if (nth) e.stand.hold(which, 0, { times: nth });
    e.stand.hold(which, never, { times: 1, then: () => setTimeout(() => e.stand.gone('S3'), 60) });
    const r = await e.press();
    is(`a frame of another site that goes ${when}: the press does not wait for it, and says what it did`, [false, true, true], [r.error, r.ms < 6000, /^Clicked radio "Save"\. It is now checked\./.test(r.text)]);
  });
}
// NO ANSWER IS NOT A YES: what a press is asked with, and what it is let through by.
row(async () => {
  const e = await engine({ frames: 1 });
  e.stand.hold(isRead, never, { then: () => setTimeout(() => e.stand.gone('S0'), 60) });
  const r = await e.press();
  is('the page itself goes as it is read: the owner\'s server is not asked, and nothing is sent to the page', [true, 0, []], [r.error, e.asks().length, e.stand.inputs()]);
});
row(async () => {
  const e = await engine({ frames: 1 });
  e.stand.hold(isSignature('S0'), never, { then: () => setTimeout(() => e.stand.gone('S0'), 60) });
  const r = await e.press();
  is('… and after the owner\'s yes, as it is read once more: nothing is pressed, and it says so', [true, 1, [], true], [r.error, e.asks().length, e.stand.inputs(), /nothing was pressed/.test(r.text)]);
});
row(async () => {
  const e = await engine({ frames: 2, at: 'S2' });
  e.stand.hold(isTree('S2'), never, { then: () => setTimeout(() => e.stand.gone('S2'), 60) });
  const r = await e.press();
  is('the frame the button is in goes as it is read: never asked about as a button on no site', [true, [], []], [r.error, e.asks().map((x) => x.origin), e.stand.inputs()]);
});
row(async () => {
  const e = await engine();
  e.gb.refs.set('e1', { sid: 'S0', node: 10, frameId: 'F9', page: 'T0', role: 'button', name: 'Save' });
  const r = await e.press();
  is('… and so for a frame of the page\'s own site, whose session is the page\'s and stays', [true, [], []], [r.error, e.asks().map((x) => x.origin), e.stand.inputs()]);
});
row(async () => {
  const e = await engine({ frames: 1, target: { tag: 'input', type: 'text', editable: true, form: { method: 'post', action: `${SITE}/quote` } } });
  e.stand.focused = true;
  e.stand.target.connected = false;
  const r = await e.press('key', { key: 'enter' });
  is('the field that has the focus goes as it is read: Enter is not asked about as a key on nothing, and is not pressed', [true, 0, []], [r.error, e.asks().length, e.stand.inputs()]);
});
row(async () => {
  const e = await engine();
  e.gb.remember('quiet-harbour-71');
  e.gb.frames = async () => [];      // what it gives when no call for the page's frames was answered
  const r = await e.press('key', { key: 'ctrl+c' });
  is('a key that copies, on a page that could not be read while a filled value is held: not pressed', [true, []], [r.error, e.stand.inputs()]);
});
for (const [how, check] of [['answers with an error', () => ({ verdict: 'error', text: 'HTTP 500' })], ['is not reached', () => { throw new Error('refused'); }], ['answers with nothing', () => null]]) {
  row(async () => {
    const e = await engine({ check });
    const r = await e.press();
    is(`the owner's server ${how}: nothing is pressed`, [true, [], true], [r.error, e.stand.inputs(), /so nothing was done/.test(r.text)]);
  });
  row(async () => {
    const e = await engine({ check: (x) => (x.sent ? check() : { verdict: 'allow' }) });
    let id = '';
    e.stand.hold((m, p) => p.type === 'mouseReleased', 0, { then: () => { id = e.stand.request('POST', `${SITE}/order`); } });
    const r = await e.press();
    is(`… and when it is asked of what the press sent and ${how}: that is stopped, and the press says so`, [true, 1, 'stopped', true], [r.error, e.sents().length, e.stand.became(id), /it was refused, and nothing left/.test(r.text)]);
  });
}
row(async () => {
  const e = await engine({ frames: 1 });
  e.stand.hold((m, p) => p.type === 'mouseReleased', 0, { then: () => setTimeout(() => e.stand.gone('S0'), 300) });
  const r = await e.press();
  is('the page goes after the press: what it did is not known, never that nothing changed', [true, false, 'unknown'], [/is not known/.test(r.text), /Nothing readable on the page changed/.test(r.text), e.did()?.effect]);
});

await Promise.all(checks.map((f) => f().catch((e) => is('the row ran to its end', '', `${f.toString().slice(0, 120)}: ${String(e && e.stack || e).slice(0, 300)}`))));
process.stdout.write(`${rows.join('\n')}\n`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);
