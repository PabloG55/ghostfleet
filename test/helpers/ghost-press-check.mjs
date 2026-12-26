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
    this.sent = []; this.answers = []; this.holds = []; this.n = 0; this.focused = null; this.text = 'as it was'; this.options = target.options || []; this.chosen = this.options[0];
    this.target = { tag: 'button', type: 'button', submits: false, password: false, otp: false, editable: false, disabled: false, connected: true, called: { attrs: ['save', 'save'], hint: '', autocomplete: '' }, ...target };
    this.sessions = new Map([['S0', { frame: 'F0', url: `${SITE}/quote`, origin: SITE }]]);
    for (let i = 1; i <= frames; i++) this.sessions.set(`S${i}`, { frame: `F${i}`, url: `${AD}/part?i=${i}`, origin: AD });
    this.wire = { onMessage: (f) => { this.hear = f; }, onClose: (f) => { this.closed = f; }, send: (s) => this.asked(JSON.parse(s)), close: () => {} };
  }
  // Keeps back the answer of the calls `which` picks: `ms`, a promise to wait for, or nothing for good.
  // `then` runs as the call is heard. `times`: how many calls it is for. `no`: the error it is answered with.
  hold(which, ms = never, { then = null, times = Infinity, no = '' } = {}) { this.holds.push({ which, ms, then, times, no }); return this; }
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
      if (h?.no) return answer(new Error(h.no));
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
    if (method === 'DOM.getFrameOwner') return { backendNodeId: 20 };
    if (method === 'DOM.getBoxModel') return { model: { content: [0, 0, 300, 0, 300, 200, 0, 200] } };
    if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] };
    if (method === 'Runtime.callFunctionOn') {
      const f = p.functionDeclaration, value = (v) => ({ result: { value: v } });
      if (/connected: el\.isConnected/.test(f)) return value(this.target);
      if (/^function \(x, y\)/.test(f)) return value(true);
      if (/getElementsByTagName\('\*'\)/.test(f)) return value(sid === 'S0' ? this.text : s.frame);
      if (/indeterminate/.test(f)) return value(this.target.type === 'radio' ? 'on' : null);
      if (/^function \(\) \{\s*let a = document\.activeElement;[\s\S]*return a;\s*\}$/.test(f)) return { result: this.focused ? { objectId: 'o10' } : {} };
      if (/\[\.\.\.this\.options\]/.test(f)) return value(this.options.map((text) => ({ text, value: text, disabled: false })));
      if (/'selectedIndex'/.test(f)) { this.chosen = p.arguments[1].value; return value(true); }
      if (/this\.selectedOptions/.test(f)) return value(this.chosen);
      if (f === SESSION_FN) return value(null);
      if (f === DOC_FN) return value('d1');
      if (/return a === this/.test(f)) return value(true);
      if (/\bopens\b/.test(f)) return value({ opens: false, readonly: false, filters: false });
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

// ── the limit ──────────────────────────────────────────────────────────────────────────────────
// 18 s, and 40 at the very most (lib/ghost-browser.mjs PRESS_READ_MS): a second more here, for the clock of
// a machine that is busy. Each row says what the press may not say, too.
const MOST = 19000, LAST = 41000;
const released = (m, p) => p.type === 'mouseReleased';
const NOTHING = /Nothing readable on the page changed/, UNKNOWN = /is not known/;
// A page that swaps a frame every 60 ms: the one that goes, the one that comes, and what that one asks for.
const churn = (stand) => {
  let n = 100;
  const t = setInterval(() => {
    const sid = `C${n}`, frame = `CF${n}`;
    if (stand.sessions.has(`C${n - 3}`)) stand.gone(`C${n - 3}`);
    stand.sessions.set(sid, { frame, url: `${AD}/part?i=${n}`, origin: AD });
    stand.event('Target.attachedToTarget', { sessionId: sid, waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: frame, url: `${AD}/part?i=${n}` } }, 'S0');
    stand.request('GET', `${AD}/part?i=${n}`, 'Document', sid);
    n++;
  }, 60);
  t.unref?.();
  return () => clearInterval(t);
};
row(async () => {
  const e = await engine({ frames: 6, target: { tag: 'input', type: 'radio' } }), stop = churn(e.stand);
  const r = await e.press(); stop();
  is('frames that come and go without a pause: the press lasts the ten seconds its writes are watched for, no less, and ends',
     [false, true, true, true], [r.error, /It is now checked\./.test(r.text), r.ms >= 9900, r.ms < 14000]);
});
row(async () => {
  const e = await engine({ frames: 30, target: { tag: 'input', type: 'radio' } });
  e.stand.hold((m) => m === 'Page.getFrameTree', 250);
  const r = await e.press();
  is('thirty frames that each take a quarter of a second to answer: asked all at once, so the button is pressed', [false, true, 3], [r.error, /It is now checked\./.test(r.text), e.stand.inputs().length]);
});
// THE WINDOW IS NEVER SHORTER THAN IT WAS: a write near its end is asked about, and held on a no.
for (const [say, became, words] of [['hold', 'stopped', /stopped before it left\. HELD/], ['allow', 'sent', /^Clicked/]]) {
  row(async () => {
    const e = await engine({ frames: 2, check: (x) => (x.sent ? { verdict: say, text: 'HELD submit' } : { verdict: 'allow' }) }), stop = churn(e.stand);
    let id = '';
    e.stand.hold(released, 0, { then: () => setTimeout(() => { id = e.stand.request('POST', `${SITE}/order`); }, 9500) });
    const r = await e.press(); stop();
    is(`a write 9.5 s after the press, while frames come and go: asked of the owner, and ${became} on ${say === 'hold' ? 'a no' : 'a yes'}`,
       [1, 'POST', became, true, true], [e.sents().length, e.sents()[0]?.sent?.method, e.stand.became(id), words.test(r.text), r.ms < MOST]);
  });
}
row(async () => {
  let yes;
  const e = await engine({ check: (x) => (x.sent ? new Promise((r) => { yes = () => r({ verdict: 'allow' }); }) : { verdict: 'allow' }) });
  const ids = [], post = () => ids.push(e.stand.request('POST', `${SITE}/order/${ids.length}`));
  e.stand.hold(released, 0, { times: 1, then: () => { post(); setTimeout(post, 5000); } });
  const r = await e.press();
  const first = ids.map((x) => e.stand.became(x));
  await sleep(1500); post(); await sleep(50);       // past the press's answer, its question still open
  const later = e.stand.became(ids[2]);
  yes(); await sleep(300); post(); await sleep(50);  // the yes comes, and one more write after it
  is('a write the owner\'s server never answers for: stopped at the limit and said so, and nothing of that press is let through after, not even by a yes that comes late',
     [true, true, true, ['stopped', 'stopped'], 'stopped', 'stopped', ['stopped', 'stopped']],
     [r.error, r.ms < MOST, /was not answered in the time a press has, so it was stopped before it left/.test(r.text), first, later, e.stand.became(ids[3]), ids.slice(0, 2).map((x) => e.stand.became(x))]);
  is('… and the owner is told it was stopped, not that it was held', 'late', e.did()?.stop);
  const made = e.stand.inputs().length, soon = e.press('click');
  await sleep(400); post(); await sleep(50);
  is('… and the next press is not made until that is over: a write in between is still the last one\'s, stopped and not asked about as its own', ['stopped', 1, made], [e.stand.became(ids[4]), e.sents().length, e.stand.inputs().length]);
  const next = await soon;
  is('… then it is made, and says what was stopped', [false, true, made + 3], [next.error, /After its answer, the press before this one still sent a POST to .*: it was stopped before it left\./.test(next.text), e.stand.inputs().length]);
});
row(async () => {
  const e = await engine({ check: (x) => (x.sent ? { verdict: 'hold', text: 'HELD submit' } : { verdict: 'allow' }) });
  e.gb.reaches = () => never;                        // the name it goes to is never found out
  const ids = [];
  e.stand.hold(released, 0, { then: () => { for (let i = 0; i < 40; i++) setTimeout(() => ids.push(e.stand.request('POST', `https://t${i}.example.net/hit`)), i * 700); } });
  const r = await e.press(), early = ids.slice(0, 5).map((x) => e.stand.became(x));
  is('writes that overlap, each to a name that is not found out: the press ends all the same, and none of them went', [true, true, true], [r.ms < MOST, early.length === 5, early.every((x) => x === 'stopped')]);
});
row(async () => {
  const e = await engine({ check: (x) => (x.sent ? never : { verdict: 'allow' }) }), ids = [];
  let beat;
  e.stand.hold(released, 0, { times: 1, then: () => { const t0 = Date.now(); beat = setInterval(() => ids.push({ at: Date.now() - t0, id: e.stand.request('POST', `${SITE}/beat`) }), 400); } });
  await e.press();
  while (!ids.length || ids.at(-1).at < 43000) await sleep(200);
  clearInterval(beat);
  const of = (from, to) => [...new Set(ids.filter((x) => x.at > from && x.at < to).map((x) => e.stand.became(x.id)))];
  is('a page that writes by the clock, its press not answered for in time: stopped past the press\'s own answer, and not for good', [['stopped'], ['sent']], [of(0, 38000), of(41500, 42900)]);
});
row(async () => {
  const e = await engine({ check: (x) => (x.sent ? { verdict: 'hold', text: 'HELD submit' } : { verdict: 'allow' }) });
  let id = '';
  e.stand.hold(released, 0, { no: 'Internal error', then: () => setTimeout(() => { id = e.stand.request('POST', `${SITE}/order`); }, 600) });
  const r = await e.press();
  is('a press the browser fails half way, and a write that comes of it all the same: asked about, held, and said', [true, 1, 'stopped', true], [r.error, e.sents().length, e.stand.became(id), /stopped before it left\. HELD/.test(r.text)]);
});
row(async () => {
  const e = await engine();
  e.stand.hold(released, 0, { no: 'Internal error' });
  const r = await e.press();
  is('… and with no write: its own error', [true, true], [r.error, /Internal error/.test(r.text)]);
});
row(async () => {
  const e = await engine({ check: () => ({ verdict: 'allow', by: 'once' }) });
  e.gb.reaches = () => sleep(15000).then(() => null);
  const ids = [];
  e.stand.hold(released, 0, { then: () => { for (const at of [900, 6000]) setTimeout(() => ids.push(e.stand.request('POST', `${SITE}/order`)), at); } });
  const r = await e.press(), then = e.stand.became(ids[1]);
  for (let i = 0; i < 200 && !e.stand.became(ids[1]); i++) await sleep(50);
  is('a press the owner said yes to, a write of it still on its way out at the limit: the press is answered, and the write goes, not stopped', [false, true, '', 0, ['sent', 'sent']],
     [r.error, r.ms < MOST, then, e.sents().length, ids.map((x) => e.stand.became(x))]);
});
// Before the press: what was not read is not pressed.
for (const [what, which, asks] of [['the button itself', isRead, 0], ['what is at the point to click', isHit, 1], ['its tabs, the last thing read', (m) => m === 'Target.getTargets', 1]]) {
  row(async () => {
    const e = await engine({ frames: 3 });
    e.stand.hold(which);
    const r = await e.press();
    is(`a page that never says what it is asked of ${what}: nothing is pressed, and it says that`, [true, true, asks, [], true],
       [r.error, r.ms < 9000, e.asks().length, e.stand.inputs(), /too long to be read.*nothing was pressed/.test(r.text)]);
  });
}
row(async () => {
  const e = await engine({ target: { tag: 'input', type: 'text', editable: true } });
  e.stand.focused = true; e.stand.hold(isRead);
  const r = await e.press('key', { key: 'enter' });
  is('… nor is a key, in a field that could not be read: it is not asked about either', [true, true, 0, [], true], [r.error, r.ms < 9000, e.asks().length, e.stand.inputs(), /no key was pressed/.test(r.text)]);
});
row(async () => {
  const e = await engine({ frames: 3, target: { tag: 'input', type: 'radio' } });
  e.stand.hold(isSignature('S2'));
  const r = await e.press();
  is('a frame that never says what it shows: the button is pressed all the same, its state said, and what else changed is not known',
     [false, true, true, true, false, 3, 'unknown'], [r.error, r.ms < MOST, /It is now checked\./.test(r.text), UNKNOWN.test(r.text), NOTHING.test(r.text), e.stand.inputs().length, e.did()?.effect]);
});
row(async () => {
  const e = await engine({ frames: 3 });
  e.stand.hold(isSignature('S0'), 0, { times: 1 }).hold(isSignature('S0'));
  const r = await e.press();
  is('… and one that stops saying it after the press: not known, never that nothing changed', [true, true, false], [r.ms < MOST, UNKNOWN.test(r.text), NOTHING.test(r.text)]);
});
row(async () => {
  const e = await engine({ check: (x) => (x.did ? never : { verdict: 'allow' }) });
  const r = await e.press();
  is('the owner\'s server never takes what the press did: the press is answered', [false, true, true], [r.error, r.ms < MOST, NOTHING.test(r.text)]);
});
row(async () => {
  const e = await engine({ check: async (x) => { if (!x.did) await sleep(8000); return { verdict: 'allow', by: 'once' }; } });
  const r = await e.press();
  is('a server that takes 8 s to say yes: the owner\'s yes is not spent on nothing, the press is made', [false, true, 3], [r.error, r.ms < LAST, e.stand.inputs().length]);
});
row(async () => {
  const e = await engine({ check: () => never });
  const r = await e.press();
  is('… and one that never says: nothing is pressed', [true, true, [], true], [r.error, r.ms < 28000, e.stand.inputs(), /so nothing was done/.test(r.text)]);
});
row(async () => {
  const e = await engine();
  let id = '';
  e.stand.hold(released, 0, { then: () => setTimeout(() => { id = e.stand.request('GET', `${SITE}/news`); }, 20000) });
  await e.press();
  for (let i = 0; i < 500 && !e.stand.became(id); i++) await sleep(50);
  is('what a page asks for once the press\'s limit has passed is let through as ever: the limit is the press\'s own', 'sent', e.stand.became(id));
});
// The page itself on its way somewhere is waited for as a page that is opened is.
const leaves = (stand) => { stand.event('Page.frameRequestedNavigation', { frameId: 'F0', disposition: 'currentTab', url: `${SITE}/next` }, 'S0'); stand.event('Page.frameStartedLoading', { frameId: 'F0' }, 'S0'); };
row(async () => {
  const e = await engine();
  let at = Infinity;
  e.stand.hold(released, 0, { then: () => { leaves(e.stand); setTimeout(() => { at = Date.now(); e.stand.event('Page.frameNavigated', { frame: { id: 'F0', url: `${SITE}/next` } }, 'S0'); e.stand.event('Page.frameStoppedLoading', { frameId: 'F0' }, 'S0'); }, 22000); } });
  const r = await e.press();
  is('a page that takes 22 s to go somewhere: waited for, and where it went is said', [false, true, true, 'navigated'], [r.error, r.ms >= 22000 && r.ms < LAST, r.text.includes(`The page went to ${SITE}/next.`), e.did()?.effect]);
  is('… and that page is still read after, for whether the session has ended', true, e.stand.sent.some((x) => x.p.functionDeclaration === SESSION_FN && x.at >= at));
});
row(async () => {
  const e = await engine();
  e.stand.hold(released, 0, { then: () => leaves(e.stand) });
  const r = await e.press();
  is('… and one that never arrives: the press ends, and says it is on its way, never that nothing changed', [true, true, false, 'unknown'], [r.ms < LAST, /on its way somewhere and had not arrived/.test(r.text), NOTHING.test(r.text), e.did()?.effect]);
});
row(async () => {
  const e = await engine({ frames: 1 });
  e.stand.hold(released, 0, { then: () => e.stand.event('Page.frameStartedLoading', { frameId: 'F1' }, 'S1') });
  const r = await e.press();
  is('a frame the press began to load that never ends: the press ends sooner than a page would be waited for, and says a part was still loading', [true, true, false], [r.ms < MOST, /still loading/.test(r.text), NOTHING.test(r.text)]);
});
row(async () => {
  const e = await engine();
  e.stand.hold(released);
  const r = await e.press();
  is('a page that never takes the press: the press ends, and says that what it did is not known', [true, true, true, false], [r.error, r.ms < MOST, /was sent, but the page had not taken it/.test(r.text), NOTHING.test(r.text)]);
});
for (const ms of [120, 400]) {
  row(async () => {
    const e = await engine({ frames: 12, target: { tag: 'input', type: 'radio' } }), stop = churn(e.stand);
    e.stand.hold(() => true, ms);
    const r = await e.press(); stop();
    const made = e.stand.inputs().length === 3;
    is(`a machine where every answer takes ${ms} ms, and frames come and go: bounded, and either pressed or said not to be`, [true, true], [r.ms < MOST, made ? !r.error && /It is now checked/.test(r.text) : e.stand.inputs().length === 0 && /nothing was pressed/.test(r.text)]);
  });
}

// ── until the page has taken it ──────────────────────────────────────────────────────────────────
// A page busy when the press arrives answers it late, and does what it does only then.
const inputOf = (type) => (m, p) => p.type === type;
const held = (x) => (x.sent ? { verdict: 'hold', text: 'HELD submit' } : { verdict: 'allow' });
for (const [what, which, tool, args, target] of [
  ['the pointer', inputOf('mouseMoved'), 'click', { ref: 'e1' }, {}], ['the button going down', inputOf('mousePressed'), 'click', { ref: 'e1' }, {}],
  ['the button coming up', released, 'click', { ref: 'e1' }, {}], ['a key', (m) => m === 'Input.dispatchKeyEvent', 'key', { key: 'enter' }, {}],
  ['a choice of a list', (m, p) => /'selectedIndex'/.test(p.functionDeclaration || ''), 'type', { ref: 'e1', text: 'Two' }, { tag: 'select', type: 'select-one', options: ['One', 'Two'] }]]) {
  row(async () => {
    const e = await engine({ check: held, target });
    let id = '';
    e.stand.hold(which, 3000, { times: 1, then: () => setTimeout(() => { id = e.stand.request('POST', `${SITE}/order`); }, 3800) });
    const r = await e.press(tool, args);
    is(`a page busy for 3 s with ${what}, and a write 0.8 s after: asked about, and held on a no`, [1, 'stopped', true, true], [e.sents().length, e.stand.became(id), /stopped before it left\. HELD/.test(r.text), r.ms < MOST]);
  });
}
// … or takes it at once, and is busy after: with what a timer of its own does, at once or a little later.
const asks0 = (sid) => (m, p, s) => m === 'Runtime.evaluate' && s === sid;
for (const [what, at, sid] of [['at once', 0, 'S0'], ['half a second later', 500, 'S0'], ['at once, in the frame of the button', 0, 'S1']]) {
  row(async () => {
    const e = await engine({ frames: 2, check: held, at: sid });
    let id = '';
    e.stand.hold(released, 0, { then: () => {
      setTimeout(() => e.stand.hold(asks0(sid), 3000, { times: 1 }), at);
      setTimeout(() => { id = e.stand.request('POST', `${SITE}/order`, 'Fetch', sid); }, at + 3900);
    } });
    const r = await e.press();
    is(`a page that takes the press and is busy for 3 s after it, ${what}, and then a write: asked about, and held on a no`, [1, 'stopped', true, true], [e.sents().length, e.stand.became(id), /stopped before it left\. HELD/.test(r.text), r.ms < MOST]);
  });
}
for (const by of ['', 'once']) {
  row(async () => {
    const e = await engine({ check: (x) => (x.sent ? { verdict: 'allow' } : { verdict: 'allow', by }) }), ids = [];
    e.stand.hold(released, 0, { times: 1, then: () => {
      setTimeout(() => e.stand.hold(asks0('S0'), 14000, { times: 1 }), 900);      // read by then, and found as it was
      for (const at of [13000, 15500]) setTimeout(() => ids.push(e.stand.request('POST', `${SITE}/order`)), at);
    } });
    const r = await e.press();
    is(`… one still busy when the limit comes${by ? ', its press one the owner said yes to' : ''}: what it did is not known, never that nothing changed`, [true, true, false], [r.ms < MOST, /was still busy, and answered nothing/.test(r.text), NOTHING.test(r.text)]);
    while (ids.length < 2) await sleep(50);
    await sleep(100);
    is('… and what it sends after that is stopped, with nobody asked', [['stopped', 'stopped'], 0], [ids.map((x) => e.stand.became(x)), e.sents().length]);
  });
}
row(async () => {
  const e = await engine();
  e.stand.hold(isRead, 5000, { times: 1 }).hold(released, 0, { times: 1, then: () => e.stand.hold(() => true) });
  const r = await e.press();
  is('… five seconds to read, and then a browser that answers nothing at all: still within the 18 s, and not known', [true, true, false], [r.ms < 18000, UNKNOWN.test(r.text), NOTHING.test(r.text)]);
});
row(async () => {
  const e = await engine(), r = await e.press();
  is('… and a page that is not busy: the press takes its second of quiet, and no more', [false, true, true], [r.error, r.ms >= 1000, r.ms < 1700]);
});
row(async () => {
  const e = await engine({ check: held });
  let id = '';
  e.stand.hold(released, 9700, { then: () => setTimeout(() => { id = e.stand.request('POST', `${SITE}/order`); }, 10400) });
  const r = await e.press();
  is('… taken 9.7 s after it was sent, and a write past the ten seconds: asked about all the same', [1, 'stopped', true], [e.sents().length, e.stand.became(id), r.ms < MOST]);
});
row(async () => {
  const e = await engine();
  e.stand.hold(released, 9700);
  const r = await e.press();
  is('… and with no write: it is still read after, and said', [false, true, true], [r.error, NOTHING.test(r.text), r.ms < MOST]);
});
for (const by of ['', 'once']) {
  row(async () => {
    const e = await engine({ check: (x) => (x.sent ? { verdict: 'allow' } : { verdict: 'allow', by }) }), ids = [], post = () => ids.push(e.stand.request('POST', `${SITE}/order/${ids.length}`));
    e.stand.hold(released, 33000, { times: 1, then: () => { for (const at of [14000, 33300, 33900]) setTimeout(post, at); } });   // past the 30 s any other call is given
    const r = await e.press(), at = Date.now();
    is(`a page that has not taken the press in 10 s${by ? ', one the owner said yes to' : ''}: what it did is not known`, [true, true, true, false], [r.error, r.ms < MOST, /was sent, but the page had not taken it/.test(r.text), NOTHING.test(r.text)]);
    const n = e.stand.inputs().length, next = await e.press();
    is('… the next press is not made while it has not, and says so, and what was stopped meanwhile', [true, true, true, n], [next.error, /has not taken the last press yet, so nothing was pressed/.test(next.text), /the press before this one still sent a POST to .*\/order\/0:/.test(next.text), e.stand.inputs().length]);
    while (Date.now() - at < 25000) await sleep(100);
    is('… and every write of it after that is stopped, with nobody asked', [['stopped', 'stopped', 'stopped'], 0], [ids.map((x) => e.stand.became(x)), e.sents().length]);
    const then = await e.press();
    is('… then the next press is made, and says what else was stopped', [false, true, n + 3], [then.error, /After its answer, the press before this one still sent a POST/.test(then.text), e.stand.inputs().length]);
  });
}
row(async () => {
  const e = await engine();
  e.stand.hold(released, never, { times: 1 });
  await e.press();
  e.stand.event('Page.navigatedWithinDocument', { frameId: 'F0', url: `${SITE}/quote#a` }, 'S0');
  const same = await e.press();
  e.stand.event('Page.frameNavigated', { frame: { id: 'F0', url: `${SITE}/quote` } }, 'S0');
  const r = await e.press();
  is('a page that never takes it, its address changed by its own script: still not taken. Loaded again: the next press is made', [true, false], [same.error, r.error]);
});

// ── another page in its place ────────────────────────────────────────────────────────────────────
// The page that was pressed goes somewhere `at` ms after, and the one that comes is busy for 3 s, then sends
// its form by itself. `waiting`: what the old page had not answered by then, the engine's question or the
// press itself; `ends`: when that ends, in ms from the new page, or null for never. The browser's messages
// come in either order, so each is held to the same.
const replacing = async ({ waiting = '', ends = null, at = 900, type = 'Fetch' }) => {
  const pick = waiting === 'a choice', e = await engine({ check: held, target: pick ? { tag: 'select', type: 'select-one', options: ['One', 'Two'] } : {} }), { stand } = e;
  let begun;
  const from = new Promise((r) => { begun = r; }), end = ends === null ? never : from.then(() => sleep(at + ends)), no = 'Inspected target navigated or closed';
  let id = '';
  const goes = () => {
    begun();
    setTimeout(() => { leaves(stand); stand.request('GET', `${SITE}/pay`, 'Document'); }, Math.max(0, at - 300));
    setTimeout(() => {
      stand.event('Page.frameNavigated', { frame: { id: 'F0', url: `${SITE}/pay` } }, 'S0');
      stand.hold(asks0('S0'), sleep(3000));
      setTimeout(() => stand.event('Page.frameStoppedLoading', { frameId: 'F0' }, 'S0'), 100);
      if (type) setTimeout(() => { id = stand.request('POST', `${SITE}/order`, type); }, 3300);
    }, at);
  };
  if (waiting === 'the question') stand.hold(asks0('S0'), end, { times: 1, no });
  const press = pick ? (m, p) => /'selectedIndex'/.test(p.functionDeclaration || '') : released;
  stand.hold(press, waiting && waiting !== 'the question' ? end : 0, { times: 1, no: waiting && waiting !== 'the question' ? no : '', then: goes });
  const r = await e.press(...(pick ? ['type', { ref: 'e1', text: 'Two' }] : []));
  while (type && !id) await sleep(50);
  await sleep(200);
  return { r, asked: e.sents().length, became: stand.became(id) };
};
for (const [say, o] of [
  ['the old page had answered everything', {}],
  ['the engine\'s question to the old page ends just before', { waiting: 'the question', ends: -20 }],
  ['the engine\'s question to the old page ends just after', { waiting: 'the question', ends: 20 }],
  ['the engine\'s question to the old page never ends', { waiting: 'the question' }],
  ['the press itself is answered by the old page just before', { waiting: 'the press', ends: -20 }],
  ['the press itself is answered by the old page just after', { waiting: 'the press', ends: 20 }],
  ['the press itself is never answered', { waiting: 'the press' }],
  ['the press, a choice of a list, is never answered', { waiting: 'a choice' }]]) {
  row(async () => {
    const both = await Promise.all(['Fetch', 'Document'].map((type) => replacing({ ...o, type })));
    is(`the page is replaced by one that is busy for 3 s and then sends its form by itself, ${say}: asked about, and held on a no`,
       both.map(() => [1, 'stopped', true, true]), both.map((x) => [x.asked, x.became, /stopped before it left\. HELD/.test(x.r.text), x.r.ms < MOST]));
  });
}
row(async () => {
  const each = await Promise.all([-20, 20, null].map((ends) => replacing({ waiting: 'the press', ends, type: '' })));
  is('… and that sends nothing, the press itself answered just before, just after or never: said to have gone there, and not to have failed',
     each.map(() => [false, true]), each.map((x) => [x.r.error, /The page went to \S+\/pay\./.test(x.r.text)]));
});
for (const [say, o] of [['past the ten seconds', { waiting: 'the question', ends: 20, at: 10600 }], ['past the press\'s own answer, which it had never taken', { waiting: 'the press', at: 15000 }]]) {
  row(async () => {
    const x = await replacing(o);
    is(`… and replaced ${say}: stopped, with nobody asked`, [0, 'stopped', true], [x.asked, x.became, x.r.ms < MOST]);
  });
}
row(async () => {
  const e = await engine({ check: () => ({ verdict: 'allow', by: 'once' }) }), { stand } = e;
  e.gb.reaches = () => sleep(8000).then(() => null);
  const ids = [];
  stand.hold(released, 0, { then: () => {
    for (const at of [900, 6000]) setTimeout(() => ids.push(stand.request('POST', `${SITE}/order`)), at);
    setTimeout(() => stand.hold(asks0('S0'), 900), 10300);        // one is on its way as the limit comes
  } });
  const r = await e.press(), then = stand.became(ids[1]);
  while (!stand.became(ids[1])) await sleep(50);
  is('a write the owner said yes to, on its way out at the limit, and the page a little slow to answer just then: it goes, for that is not a page still busy', [false, '', 0, ['sent', 'sent'], false], [r.error, then, e.sents().length, ids.map((x) => stand.became(x)), /still busy/.test(r.text)]);
});

await Promise.all(checks.map((f) => f().catch((e) => is('the row ran to its end', '', `${f.toString().slice(0, 120)}: ${String(e && e.stack || e).slice(0, 300)}`))));
process.stdout.write(`${rows.join('\n')}\n`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);
