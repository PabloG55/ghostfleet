#!/usr/bin/env node
// HOW LONG A GHOST'S PRESS TAKES, AND WHAT IT SAYS WHEN IT DOES NOT KNOW: lib/ghost-browser.mjs run
// against a browser that is not one. What a slow machine does by luck is done here on purpose: a call
// that is never answered, a frame that goes while it is being read, a page that takes a press seconds
// after it was sent, an owner's server that says nothing. So no Chrome is needed, and none is started.
//
// The stand-in speaks the browser's own protocol over the same wire (lib/browser.mjs cdpOver) and
// answers what the engine asks of a page: one tab, with a button in it, and any frames of another site
// a row puts beside it, each with a session of its own as Chrome gives them. `hold` keeps an answer
// back, for a while or for good. A request is paused in the session that turned Fetch on, the browser's own before
// a tab's, and is answered there or not at all; a tab's session that ends lets go what it held, as Chrome's does
// (docs/ghosts/browser.md §1). Every row's clock is the real one, and the rows run side by side.
//
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cdpOver } from '../../lib/browser.mjs';
import { GhostBrowser } from '../../lib/ghost-browser.mjs';
import { SESSION_FN, DOC_FN } from '../../lib/ghost-forms.mjs';
import { pressSays } from '../../lib/ghost-guard.mjs';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'gp-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const never = new Promise(() => {});
const SITE = 'https://shop.example.com', AD = 'https://ads.example.net';

// THE NAMES HERE ARE FOUND AT ONCE, AND ON NO NETWORK. Before the owner is asked about a write the engine looks up
// where it goes (reaches), up to ten seconds, and keeps the write back meanwhile. These names were looked up for real,
// so a runner whose name server took its time had each write asked about that much later than its row waits: eight
// rows red on one leg, green on another at the same commit. Held back 5 s on purpose, 49 are. No write left in any.
//   One name is found when its row says so.
const LATE = 'late.example.com', late = { asked: false, found: null };
dns.promises.lookup = async (name) => {
  if (name === LATE) { late.asked = true; await new Promise((r) => { late.found = r; }); }
  return [{ address: '93.184.215.14', family: 4 }];
};

// ── the browser that is not one ────────────────────────────────────────────────────────────────
class Stand {
  constructor({ frames = 0, target = {}, beside = { password: false, fields: '', frames: '' } } = {}) {
    this.beside = beside;
    this.sent = []; this.answers = []; this.fetch = new Set(); this.requests = new Map(); this.there = 'about:blank'; this.holds = []; this.n = 0; this.focused = null; this.text = 'as it was'; this.name = 'Save'; this.options = target.options || []; this.chosen = this.options[0];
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
  gone(sid) {
    this.sessions.delete(sid); this.fetch.delete(sid);
    for (const r of this.requests.values()) if (r.by === sid && !r.state) r.state = 'left';
    this.event('Target.detachedFromTarget', { sessionId: sid }, sid === 'S0' ? undefined : 'S0');
  }
  // The window goes, as one that closes itself: its frames first, then the tab.
  closes() { for (const sid of [...this.sessions.keys()].reverse()) this.gone(sid); this.event('Target.targetDestroyed', { targetId: 'T0' }); }
  // Something the browser starts by itself, or a page's shared worker: a session, and an id its requests name.
  starts(sid, type = 'shared_worker', url = `${SITE}/work.js`) {
    this.sessions.set(sid, { frame: sid, url, origin: SITE });
    this.event('Target.attachedToTarget', { sessionId: sid, waitingForDebugger: false, targetInfo: { type, targetId: sid, url } }, type === 'shared_worker' ? 'S0' : undefined);
  }
  // Our word on a paused request, good only in the session that holds it, and once.
  word(method, p, sid) {
    const r = this.requests.get(p.requestId);
    if (!r || r.state || r.by !== (sid || '')) return new Error('Invalid InterceptionId.');
    r.state = method === 'Fetch.continueRequest' ? 'sent' : 'stopped';
    return {};
  }
  asked(m) {
    const { id, method, params: p = {}, sessionId: sid } = m, now = Date.now();
    this.sent.push({ method, p, sid, at: now });
    const answer = (x) => {
      if (sid && !this.sessions.has(sid)) return this.hear(JSON.stringify({ id, error: { code: -32001, message: 'Session with given id not found.' } }));
      return this.hear(JSON.stringify(x instanceof Error ? { id, error: { code: -32602, message: x.message } } : { id, result: x }));
    };
    const h = this.holds.find((x) => x.times > 0 && x.which(method, p, sid)), word = /^Fetch\.(continue|fail|fulfill)Request$/.test(method);
    if (method === 'Fetch.enable' && !h) this.fetch.add(sid || '');
    const said = word && !h ? this.word(method, p, sid) : null;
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
      answer(said || (word ? this.word(method, p, sid) : this.reply(method, p, sid)));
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
    if (method === 'Target.getTargets') return { targetInfos: this.sessions.has('S0') ? [{ type: 'page', targetId: 'T0', url: this.there, title: 'Quote' }] : [] };
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: s.frame, url: s.url, securityOrigin: s.origin }, childFrames: sid === 'S0' ? [...this.sessions].filter(([k]) => k !== 'S0').map(([, x]) => ({ frame: { id: x.frame, url: x.url, securityOrigin: x.origin } })) : [] } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: ++this.n };
    if (method === 'DOM.resolveNode') return { object: { objectId: `o${p.backendNodeId}` } };
    if (method === 'DOM.describeNode') return { node: { localName: this.target.tag, backendNodeId: 10 } };
    if (method === 'Accessibility.getPartialAXTree') return { nodes: [{ backendDOMNodeId: p.backendNodeId, role: { value: this.target.type === 'radio' ? 'radio' : this.target.editable ? 'textbox' : 'button' }, name: { value: this.name } }] };
    if (method === 'DOM.getFrameOwner') return { backendNodeId: 20 };
    if (method === 'DOM.getBoxModel') return { model: { content: [0, 0, 300, 0, 300, 200, 0, 200] } };
    if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] };
    if (method === 'Runtime.callFunctionOn') {
      const f = p.functionDeclaration, value = (v) => ({ result: { value: v } });
      if (/connected: el\.isConnected/.test(f)) return value(this.target);
      if (/fields: '', frames: ''/.test(f)) return value(this.beside);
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
  // A request of the page's, as Chrome pauses it: in the browser's own session where that holds, in the sender's where
  // only that does, and let go where neither. `body`: what it says of the request's body. `frame`: whose it says it is.
  request(method, url, type = 'Fetch', sid = 'S0', body = {}, frame = this.sessions.get(sid)?.frame) {
    const requestId = `r${++this.n}`, by = this.fetch.has('') ? '' : sid, held = this.fetch.has(by);
    this.requests.set(requestId, { by, state: held ? '' : 'left' });
    if (held) this.event('Fetch.requestPaused', { requestId, request: { url, method, ...body }, resourceType: type, frameId: frame }, by || undefined);
    return requestId;
  }
  // What became of it: 'sent', 'stopped', 'left' with nobody's word, or '' while it is held.
  became(id) { return this.requests.get(id)?.state ?? ''; }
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
  o.first?.(stand, gb);
  const why = await gb.begin();
  if (o.first && why) return { gb, stand, asked, why };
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
const UNANSWERED = /was not answered in the time a press has, so it was stopped before it left/;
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
     [r.error, r.ms < MOST, UNANSWERED.test(r.text) || r.text, first, later, e.stand.became(ids[3]), ids.slice(0, 2).map((x) => e.stand.became(x))]);
  is('… and the owner is told it was stopped, not that it was held', 'late', e.did()?.stop);
  const made = e.stand.inputs().length, soon = e.press('click');
  await sleep(400); post(); await sleep(50);
  is('… and the next press is not made until that is over: a write in between is still the last one\'s, stopped and not asked about as its own', ['stopped', 1, made], [e.stand.became(ids[4]), e.sents().length, e.stand.inputs().length]);
  const next = await soon;
  is('… then it is made, and says what was stopped', [false, true, made + 3], [next.error, /After its answer, your click on button "Save" still sent a POST to .*: it was stopped before it left\./.test(next.text), e.stand.inputs().length]);
});
// THE BROWSER'S ANSWER TO THE STOP TAKES ITS TIME: the press waits for it, or it says that nothing happened. One that
// does not come in a second is not taken for a yes nor for a no: whether the write left is not known, and that is said.
const UNSURE = /sent a POST to https:\/\/shop\.example\.com\/order, and whether it left is not known: the browser did not confirm that it was stopped, so it may have reached the site/;
const isStop = (m) => m === 'Fetch.failRequest', silent = (x) => (x.sent ? never : { verdict: 'allow' });
const choosing = (m, p) => /'selectedIndex'/.test(p.functionDeclaration || '');
const PRESSED = {
  'a click': [released, 'click', { ref: 'e1' }, {}], 'a key': [(m, p) => m === 'Input.dispatchKeyEvent' && p.type === 'keyUp', 'key', { key: 'enter' }, {}],
  'a choice of a list': [choosing, 'type', { ref: 'e1', text: 'Two' }, { tag: 'select', type: 'select-one', options: ['One', 'Two'] }] };
// What the owner is told of what was sent: each record's, in the order they came.
const ofSent = (e) => e.asked.filter((x) => x.did).map((x) => [x.did.stop || '', (x.did.stopped || []).map((y) => pathName(y.where)), (x.did.lost || []).map((y) => pathName(y.where))]);
const pathName = (u) => new URL(u).pathname;
// How each is answered: an error, in the press's own time, that says the one thing and never the other, nor that it went well.
const told = (r, e) => [r.error, r.ms < MOST, UNANSWERED.test(r.text), UNSURE.test(r.text), /Nothing readable|changed\./.test(r.text) ? r.text : '', ofSent(e)];
const STOPPED = [true, true, true, false, '', [['late', ['/order'], []]]], NOT_SURE = [true, true, false, true, '', [['', [], ['/order']]]];
for (const [what, ms, want] of [['a click', 2, STOPPED], ['a click', 300, STOPPED], ['a click', 1500, NOT_SURE], ['a click', never, NOT_SURE], ['a key', 300, STOPPED], ['a key', 1500, NOT_SURE],
  ['a choice of a list', 300, STOPPED], ['a choice of a list', 1500, NOT_SURE]]) {
  row(async () => {
    const [which, tool, args, target] = PRESSED[what], e = await engine({ target, check: silent });
    e.stand.hold(isStop, ms);
    e.stand.hold(which, 0, { times: 1, then: () => e.stand.request('POST', `${SITE}/order`) });
    const r = await e.press(tool, args);
    is(`${what} whose write nobody answers for, the browser's answer to the stop ${ms === never ? 'never there' : `${ms} ms late`}: an error that says ${want === STOPPED ? 'it was stopped' : 'it is not known whether it left'}, and the owner is told the same, once`, want, told(r, e));
  });
}
// The page goes meanwhile: to another one, or its window closes.
for (const [what, goes] of [['the page goes to another one', (e) => { leaves(e.stand); lands(e.stand, `${SITE}/next`); }], ['the window closes itself', (e) => e.stand.closes()]]) {
  for (const [ms, want] of [[300, STOPPED], [1500, NOT_SURE]]) {
    row(async () => {
      const e = await engine({ check: silent });
      e.stand.hold(isStop, ms);
      e.stand.hold(released, 0, { times: 1, then: () => { e.stand.request('POST', `${SITE}/order`); setTimeout(() => goes(e), 2000); } });
      const r = await e.press();
      is(`… and so when ${what} meanwhile, the answer to the stop ${ms} ms late`, want, told(r, e));
    });
  }
}
row(async () => {
  const e = await engine({ check: silent });
  e.stand.hold(isStop, never, { times: 1 });
  e.stand.hold(released, 0, { times: 1, then: () => { for (const p of ['/order', '/note']) e.stand.request('POST', `${SITE}${p}`); } });
  const r = await e.press();
  is('two writes, the stop of one confirmed and of the other not: each is said for what it is, to the ghost and to the owner',
     [true, true, true, true, [['late', ['/note'], ['/order']]]],
     [r.error, r.ms < MOST, /sent a POST to https:\/\/shop\.example\.com\/note: whether it may be sent was not answered in the time a press has, so it was stopped/.test(r.text) || r.text, UNSURE.test(r.text), ofSent(e)]);
});
row(async () => {
  const e = await engine({ check: silent });
  e.stand.hold(isStop, never);
  e.stand.hold(released, 0, { times: 1, then: () => { for (let i = 0; i < 25; i++) e.stand.request('POST', `${SITE}/order`); } });
  const r = await e.press();
  is('twenty-five writes that may have left: the ghost is told how many, and the owner\'s record has twenty at most, so that it is never too long to be kept', [true, true, [20]], [r.error, /, a POST to \S+\/order and 22 more, and whether it left is not known/.test(r.text) || r.text, ofSent(e).map((x) => x[2].length)]);
});
// One that comes as the page it went to loads, past the press's window, and is answered for by nobody.
const loadsAndSends = (e) => {
  leaves(e.stand);
  setTimeout(() => e.stand.event('Page.frameNavigated', { frame: { id: 'F0', url: `${SITE}/next` } }, 'S0'), 300);
  setTimeout(() => e.stand.request('POST', `${SITE}/order`), 3000);
  setTimeout(() => e.stand.event('Page.frameStoppedLoading', { frameId: 'F0' }, 'S0'), 4000);
};
for (const [ms, want] of [[300, STOPPED], [1500, NOT_SURE]]) {
  row(async () => {
    const e = await engine({ check: silent });
    e.stand.hold(isStop, ms);
    e.stand.hold(released, 0, { times: 1, then: () => loadsAndSends(e) });
    const r = await e.press();
    is(`a write of the page the press went to, before the press is answered, and nobody answers for it, the answer to the stop ${ms} ms late: the same`, want, told(r, e));
  });
}
// That one is stopped in the second kept for it too: no later than one stopped at the limit, side by side with it.
row(async () => {
  const each = await Promise.all([false, true].map(async (next) => {
    const e = await engine({ check: silent });
    e.stand.hold(isStop, never);
    e.stand.hold(released, 0, { times: 1, then: () => (next ? loadsAndSends(e) : e.stand.request('POST', `${SITE}/order`)) });
    return e.press();
  }));
  is('… and it takes no longer than a press whose write was there from the start', [true, true, true], [...each.map((r) => UNSURE.test(r.text) || r.text), each[1].ms - each[0].ms < 600 || each.map((r) => r.ms)]);
});
row(async () => {
  const e = await engine({ check: silent });
  e.stand.hold(isStop, never);
  e.stand.hold(released, 0, { times: 1, no: 'Internal error', then: () => e.stand.request('POST', `${SITE}/order`) });
  const r = await e.press();
  is('a press the browser fails, whose write may have left: the owner is told of the write all the same', NOT_SURE, told(r, e));
});
row(async () => {
  const e = await engine({ check: silent });
  e.gb.killAll = () => {};
  e.stand.hold(isStop, never);
  let id = '';
  after(e, [2000, () => { id = order(e, '/order', 'Ping', 'S0', {}, 'F-unheard'); }]);
  await e.press();
  await until(() => id);
  await e.gb.serial(() => e.gb.stop()); await sleep(200);
  is('the browser goes while it is still being found out whose a late write is: it is stopped, and nobody is asked about it then', [1, 0], [e.stand.sent.filter((x) => isStop(x.method)).length, e.sents().length]);
});
// The browser goes with a write of an answered press still being asked about: `done`, or the owner takes it.
for (const [what, go] of [['the ghost is done', (e) => e.press('done', {})], ['the owner takes the browser', async (e) => { await e.gb.serial(() => e.gb.stop()); return e.press('signins', {}); }]]) {
  for (const [ms, sure] of [[300, true], [never, false]]) {
    row(async () => {
      const e = await engine({ check: silent });
      e.gb.killAll = () => {};
      let id = '';
      e.stand.hold(isStop, ms);
      after(e, [2000, () => { id = order(e); }]);
      await e.press();
      await until(() => id && e.sents().length);
      const t0 = Date.now(), r = await go(e), quick = Date.now() - t0 < 6000;
      is(`${what} while a late write is still being asked about, the answer to the stop ${ms === never ? 'never there' : `${ms} ms late`}: the ghost is told ${sure ? 'that it was stopped' : 'that it is not known whether it left'} with that answer, and so is the owner`,
         [true, sure, !sure, [['', [], []], sure ? ['late', ['/order'], []] : ['', [], ['/order']]]],
         [quick, /After its answer, your click on button "Save" still sent a POST to https:\/\/shop\.example\.com\/order: it was stopped before it left\./.test(r.text), UNSURE.test(r.text), ofSent(e)]);
    });
  }
}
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
    is('… the next press is not made while it has not, and says so, and what was stopped meanwhile', [true, true, true, n], [next.error, /has not taken the last press yet, so nothing was pressed/.test(next.text), /your click on button "Save" still sent a POST to .*\/order\/0:/.test(next.text), e.stand.inputs().length]);
    while (Date.now() - at < 25000) await sleep(100);
    is('… and every write of it after that is stopped, with nobody asked', [['stopped', 'stopped', 'stopped'], 0], [ids.map((x) => e.stand.became(x)), e.sents().length]);
    const then = await e.press();
    is('… then the next press is made, and says what else was stopped', [false, true, n + 3], [then.error, /After its answer, your click on button "Save" still sent a POST/.test(then.text), e.stand.inputs().length]);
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

// ── a write that comes late ──────────────────────────────────────────────────────────────────────
// The page takes the press, is quiet and free, and sends only after the press has been answered: watched for
// ten seconds from when it took it (lib/ghost-browser.mjs WATCHED). `tabs` is the ghost's next call, which
// asks nothing of the page.
const QUICK = 1700;              // a press on a quiet page, as above
const LATER = /After its answer, your click on button "Save" still sent a POST to https:\/\/shop\.example\.com\/order: it was stopped before it left\. HELD submit/;
const after = (e, ...plan) => e.stand.hold(released, 0, { times: 1, then: () => { for (const [ms, f] of plan) setTimeout(f, ms); } });
const until = async (f, ms = 4000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await sleep(20); return f(); };
const lands = (stand, url) => { stand.event('Page.frameNavigated', { frame: { id: 'F0', url } }, 'S0'); setTimeout(() => stand.event('Page.frameStoppedLoading', { frameId: 'F0' }, 'S0'), 200); };
const order = (e, path = '/order', ...more) => e.stand.request('POST', `${SITE}${path}`, ...more);
for (const ms of [2000, 3000]) {
  for (const [what, o, sid] of [['the page itself, from a timer', {}, 'S0'], ['a worker of no page', {}, 'W1'], ['a frame of another site than the button\'s', { frames: 2 }, 'S2']]) {
    row(async () => {
      const e = await engine({ ...o, check: held });
      let id = '';
      if (sid === 'W1') e.stand.starts(sid);      // a shared worker: a session of its own, and of no page
      after(e, [ms, () => { id = order(e, '/order', 'Fetch', sid); }]);
      const r = await e.press();
      await until(() => id && e.stand.became(id));
      const next = await e.press('tabs', {});
      is(`a write ${ms / 1000} s after the press, by ${what}: asked about with that press, held on a no, and the ghost's next answer says so and of which press`,
         [false, true, 1, 'click', 'stopped', true], [r.error, r.ms < QUICK, e.sents().length, e.sents()[0]?.action, e.stand.became(id), LATER.test(next.text)]);
    });
  }
  for (const [what, type, at] of [['by a script, as it loads', 'Fetch', 50], ['its form, by itself, as it loads', 'Document', 50], ['by a script, 1.5 s after it has loaded', 'Fetch', 1500]]) {
    row(async () => {
      const e = await engine({ check: held });
      let id = '';
      after(e, [0, () => { leaves(e.stand); e.stand.request('GET', `${SITE}/next`, 'Document'); }], [ms, () => lands(e.stand, `${SITE}/next`)], [ms + at, () => { id = order(e, '/order', type); }]);
      const r = await e.press();
      await until(() => id && e.stand.became(id));
      const next = await e.press('tabs', {}), said = at < 1000 ? /and the page then sent a POST to \S+\/order: it was stopped before it left\. HELD/.test(r.text) : LATER.test(next.text);
      is(`a press that goes to a page whose server takes ${ms / 1000} s, which then sends ${what}: asked about, held on a no, and said`, [1, 'stopped', true, true], [e.sents().length, e.stand.became(id), said, r.ms < ms + QUICK]);
    });
  }
}
row(async () => {
  const each = await Promise.all([['once', held, 'sent', 0], ['signin', held, 'sent', 0], ['', () => ({ verdict: 'allow' }), 'sent', 1], ['', (x) => ({ verdict: x.sent ? 'deny' : 'allow', text: 'NEVER' }), 'stopped', 1]].map(async ([by, check]) => {
    const e = await engine({ check: (x) => ({ ...check(x), ...(x.sent ? {} : { by }) }) }), ids = [];
    after(e, [2000, () => ids.push(order(e))], [2600, () => ids.push(order(e, '/order/lines'))]);
    await e.press();
    await until(() => ids.length === 2 && e.stand.became(ids[1]));
    return [ids.map((x) => e.stand.became(x)), e.sents().length, /After its answer/.test((await e.press('tabs', {})).text)];
  }));
  is('two late writes of a press the owner said yes to, or that signs in: both go, nobody is asked. Of one that is asked about then: one question for both, and they go on a yes and are stopped on a no',
     [[['sent', 'sent'], 0, false], [['sent', 'sent'], 0, false], [['sent', 'sent'], 1, false], [['stopped', 'stopped'], 1, true]], each);
});
row(async () => {
  const e = await engine({ check: held }), ids = [];
  after(e, [300, () => ids.push(order(e))], [3000, () => ids.push(order(e, '/order/again'))], [3100, () => ids.push(e.stand.request('GET', `${SITE}/news`))]);
  const r = await e.press();
  await until(() => ids.length === 3 && e.stand.became(ids[2]));
  is('a write in the first second, held, and another at 3 s: that has the same answer, with no second question. A read goes', [true, 1, ['stopped', 'stopped', 'sent']], [r.error, e.sents().length, ids.map((x) => e.stand.became(x))]);
});
row(async () => {
  const each = await Promise.all([[0, 9500], [0, 15000], [3000, 12000]].map(async ([taken, at]) => {
    const e = await engine({ check: held });
    let id = '';
    e.stand.hold(released, taken, { times: 1, then: () => setTimeout(() => { id = order(e); }, at) });
    await e.press();
    await until(() => id && e.stand.became(id), 16000);
    return [e.sents().length, e.stand.became(id)];
  }));
  is('the watch lasts ten seconds from when the page took the press: a write at 9.5 s is held, one at 15 s goes, and one at 12 s is held where the page took it at 3 s', [[1, 'stopped'], [0, 'sent'], [1, 'stopped']], each);
});

// ── what the page was sending by itself ──────────────────────────────────────────────────────────
// `every` ms from before the press: how many went and how many were stopped, by how long after the press.
const beats = (e, every, path = () => '/alive', body) => {
  const all = [], t = setInterval(() => all.push({ at: Date.now(), id: order(e, path(all.length), 'Fetch', 'S0', body?.(all.length)) }), every);
  return { all, stop: () => clearInterval(t), fates: (from = 0) => [...new Set(all.filter((x) => x.at >= from).map((x) => e.stand.became(x.id)))], since: (from) => all.filter((x) => x.at >= from).length };
};
for (const [what, path, body] of [['a keep-alive', () => '/alive'], ['one with another number in its address each time', (n) => `/session/${4100 + n}/alive`],
  ['one with another id in it each time', (n) => `/s/${String(n).padStart(8, '0')}-1b2c-4d5e-8f90-a1b2c3d4e5f6/alive`],
  ['its analytics, with the time in what they say', () => '/collect', (n) => ({ postData: JSON.stringify({ event: 'tick', at: 17000 + n, page: `/quote?${n}` }) })]]) {
  row(async () => {
    const e = await engine({ check: held }), b = beats(e, 3000, path, body);
    await sleep(3200);
    const t0 = Date.now(), r = await e.press();
    await sleep(9500); b.stop();
    is(`${what}, every 3 s from before the press: never held, never asked about, and the press is as quick`, [false, true, 0, ['sent'], true], [r.error, r.ms < QUICK, e.sents().length, b.fates(), b.since(t0) >= 3]);
  });
}
row(async () => {
  const e = await engine({ check: held });
  const beacon = order(e, '/collect', 'Ping'), first = e.stand.became(beacon), ids = [];
  after(e, [2500, () => ids.push(order(e, '/collect', 'Ping'))], [3000, () => ids.push(order(e))], [3500, () => ids.push(order(e, '/collect', 'Ping'))]);
  await e.press();
  await until(() => ids.length === 3 && e.stand.became(ids[2]));
  is('a beacon the page sent once before the press, and again after it, around a write that is held: the beacon goes, both times', ['sent', ['sent', 'stopped', 'sent'], 1], [first, ids.map((x) => e.stand.became(x)), e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held }), ids = [];
  order(e, '/collect', 'Ping');
  after(e, [0, () => { leaves(e.stand); e.stand.request('GET', `${SITE}/next`, 'Document'); }], [2000, () => lands(e.stand, `${SITE}/next`)],
    [2050, () => ids.push(order(e, '/collect', 'Ping'))], [2100, () => ids.push(order(e))], [5000, () => ids.push(order(e, '/collect', 'Ping'))]);
  await e.press();
  await until(() => ids.length === 3 && e.stand.became(ids[2]));
  is('a press that leads to another page, which sends to the analytics the first one had used, and an order: only the order is held', [['sent', 'stopped', 'sent'], 1], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held }), ids = [];
  lands(e.stand, `${SITE}/quote`); order(e, '/alive');
  after(e, [2000, () => { leaves(e.stand); lands(e.stand, `${SITE}/quote`); }], [2500, () => ids.push(order(e, '/alive'))]);
  await e.press();
  await until(() => ids.length && e.stand.became(ids[0]));
  after(e, [2500, () => ids.push(order(e, '/alive'))], [2800, () => ids.push(order(e))]);
  await e.press();
  await until(() => ids.length === 3 && e.stand.became(ids[2]));
  is('a page that loads itself again during the watch keeps what it was sending: its keep-alive is held neither then nor after the next press', [['sent', 'sent', 'stopped'], 1], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});
row(async () => {
  // Loaded again and pressed at once, before its keep-alive has come round: the list is still that page's.
  const e = await engine({ check: held }), ids = [];
  lands(e.stand, `${SITE}/quote`); order(e, '/alive');
  leaves(e.stand); lands(e.stand, `${SITE}/quote`); await sleep(300);
  after(e, [2500, () => ids.push(order(e, '/alive'))]);
  await e.press();
  await until(() => ids.length && e.stand.became(ids[0]));
  is('… nor after a press made before that page has sent it again', ['sent', 0], [e.stand.became(ids[0]), e.sents().length]);
});
row(async () => {
  const each = await Promise.all([['', 'stopped'], ['once', 'sent']].map(async ([by]) => {
    let n = 0;
    const e = await engine({ check: (x) => (x.sent ? held(x) : { verdict: 'allow', by: n++ ? '' : by }) }), ids = [];
    for (let i = 0; i < 2; i++) {
      after(e, [2000, () => ids.push(order(e))]);
      await e.press();
      await until(() => ids.length > i && e.stand.became(ids[i]));
      if (!i) await sleep(8500);
    }
    return [ids.map((x) => e.stand.became(x)), e.sents().length];
  }));
  is('the same button pressed twice, each time with its write 2 s late: what the first sent, stopped or with the owner\'s yes, is not the page\'s own, and the second is asked about', [[['stopped', 'stopped'], 2], [['sent', 'stopped'], 1]], each);
});

row(async () => {
  const e = await engine({ check: held });
  let id = '';
  lands(e.stand, `${SITE}/quote`); order(e);
  leaves(e.stand); lands(e.stand, `${SITE}/basket`); await sleep(300);
  after(e, [2000, () => { id = order(e); }]);
  await e.press();
  await until(() => id && e.stand.became(id));
  is('what the page before this one sent by itself is not this one\'s own: a press on this one that sends to the same address, late, is asked about', ['stopped', 1], [e.stand.became(id), e.sents().length]);
});

// ── the page's own contact, while a press lasts ──────────────────────────────────────────────────
// lib/ghost-browser.mjs repeated. `alive`: one write of the page's, to the byte what `o` says.
const alive = (e, { method = 'POST', url = `${SITE}/alive`, type = 'Fetch', sid = 'S0', body = {}, frame } = {}) => e.stand.request(method, url, type, sid, body, frame);
const said = (s) => ({ hasPostData: true, postData: s, postDataEntries: [{ bytes: Buffer.from(s).toString('base64') }] });      // as Chrome says a body
for (const [what, o] of [['a fetch with no body', {}], ['a beacon', { type: 'Ping', body: said('ping') }], ['a fetch with a body and headers of its own', { body: { ...said('{"op":"status"}'), headers: { 'X-Op': 'Status', Cookie: 'a=1' } } }]]) {
  row(async () => {
    const e = await engine({ check: held }), all = [];
    const t = setInterval(() => all.push({ at: Date.now(), id: alive(e, o) }), 1000);
    await sleep(2300);
    const t0 = Date.now(), r = await e.press();
    await sleep(Math.max(0, t0 + 10400 - Date.now())); clearInterval(t);
    const mine = all.filter((x) => x.at > t0);
    is(`a page that sends ${what} every 1 s: an ordinary press ends in its normal time, nobody is asked, and ten of ten go`, [false, true, 0, [10, 10], undefined],
       [r.error, r.ms < QUICK, e.sents().length, [mine.length, mine.filter((x) => e.stand.became(x.id) === 'sent').length], e.did()?.stopped]);
  });
}
row(async () => {
  const e = await engine({ check: held }), all = [];
  let n = 0;
  const t = setInterval(() => all.push({ at: Date.now(), id: alive(e, { body: said(`beat ${String.fromCharCode(65 + n++)}`) }) }), 1000);
  await sleep(2300);
  const t0 = Date.now(), r = await e.press(), end = t0 + r.ms;
  clearInterval(t);
  is('... and with one byte of it another each time: asked about, once, and stopped, as it was', [true, 1, true], [r.error, e.sents().length, all.filter((x) => x.at > t0 + 200 && x.at < end - 1000).every((x) => e.stand.became(x.id) === 'stopped')]);
});
row(async () => {
  // The page takes this press 4 s late, so its window is long: five beats in it, and an order.
  const e = await engine({ check: held }), all = [];
  const t = setInterval(() => all.push(alive(e)), 1000);
  await sleep(2300);
  let id = '';
  e.stand.hold(released, 4000, { times: 1, then: () => setTimeout(() => { id = order(e); }, 1500) });
  const r = await e.press();
  await sleep(1200); clearInterval(t);
  is('a page that takes the press late, and sends an order between its beats: the order alone is asked about and stopped, and is all the ghost is told of', [true, 1, 'stopped', ['sent'], true],
     [r.error, e.sents().length, e.stand.became(id), [...new Set(all.map((x) => e.stand.became(x)))], /then sent a POST to \S+\/order: it was stopped/.test(r.text)]);
});
row(async () => {
  const e = await engine({ check: held }), all = [];
  const t = setInterval(() => all.push(alive(e)), 1000), out = [];
  await sleep(2300);
  for (let i = 0; i < 4; i++) { const r = await e.press(); out.push([r.error, r.ms < QUICK]); await sleep(1300); }
  clearInterval(t);
  is('press after press on such a page: each is as quick, and nobody is asked', [Array(4).fill([false, true]), 0, ['sent']], [out, e.sents().length, [...new Set(all.map((x) => e.stand.became(x)))]]);
});

// What it takes. The page sends `own` twice by itself, unless `times` or `before` says otherwise; then, 0.2 s into a press,
// `then`. What became of that one, and how many questions there were.
async function repeats({ own = {}, then = own, times = 2, before = null, wait = 50, name, tool, args, ...o } = {}) {
  const e = await engine({ check: held, ...o });
  if (name !== undefined) e.stand.name = name;
  if (before) await before(e); else for (let i = 0; i < times; i++) { alive(e, own); await sleep(30); }
  await sleep(wait);
  let id = '';
  // As read again after whatever came before: a page that went somewhere takes what was read of it with it.
  e.gb.refs.set('e1', { sid: 'S0', node: 10, frameId: 'F0', page: 'T0', role: 'button', name: 'Save' });
  const go = () => setTimeout(() => { id = alive(e, then); }, 200), key = tool === 'key';
  e.stand.hold(key ? (m, p) => p.type === 'keyUp' : tool ? (m, p) => /'selectedIndex'/.test(p.functionDeclaration || '') : released, 0, { times: 1, then: go });
  await e.press(tool, args);
  await until(() => id && e.stand.became(id));
  return `${e.stand.became(id)} ${e.sents().length}`;
}
const GOES = 'sent 0', ASKED = 'stopped 1';
const all = async (o) => Object.fromEntries(await Promise.all(Object.entries(o).map(async ([k, x]) => [k, await repeats(x)])));
const every = (o, want) => Object.fromEntries(Object.keys(o).map((k) => [k, want]));
const each = (what, want, o) => row(async () => is(what, every(o, want), await all(o)));
const A = `${SITE}/alive`, body = said('n=1');
each('the same to the byte goes, whatever the browser wrote into it by itself', GOES, {
  'nothing in it': {}, 'a body': { own: { body } }, 'another method': { own: { method: 'PUT', body } },
  'another cookie and another address of the page': { own: { body: { ...body, headers: { Cookie: 'a=1', Referer: `${SITE}/a` } } }, then: { body: { ...body, headers: { Cookie: 'a=2', Referer: `${SITE}/b` } } } },
  'to another site': { own: { url: `${AD}/alive` } }, 'from a frame of another site': { frames: 1, own: { sid: 'S1' } } });
each('one thing of it another, and it is asked about', ASKED, {
  'its query': { own: { url: `${A}?n=1` }, then: { url: `${A}?n=2` } }, 'its path': { then: { url: `${SITE}/alivf` } }, 'its site': { then: { url: `${AD}/alive` } }, 'its method': { then: { method: 'PUT' } },
  'one byte of its body': { own: { body }, then: { body: said('n=2') } }, 'a body where there was none': { then: { body } }, 'none where there was one': { own: { body }, then: {} },
  'its kind, a beacon': { then: { type: 'Ping' } }, 'its kind, a form': { then: { type: 'Document' } }, 'a header of its own': { own: { body: { ...body, headers: { 'X-Op': 'Status' } } }, then: { body: { ...body, headers: { 'X-Op': 'Close' } } } },
  'the frame it comes from': { frames: 1, then: { sid: 'S1' } } });
each('a body that cannot be read whole is never the same as another', ASKED, {
  'a stream': { own: { body: { hasPostData: true, postDataEntries: [{}] } } }, 'a part of it': { own: { body: { hasPostData: true, postDataEntries: [{ bytes: 'YQ==' }, {}] } } }, 'said to be there and not shown': { own: { body: { hasPostData: true } } }, 'too large': { own: { body: said('x'.repeat(300000)) } } });

// By itself, twice, and not long before.
each('sent once before the press, or not for more than ten seconds, it is asked about', ASKED, { 'once': { times: 1 }, 'never': { times: 0 }, 'ten seconds and a half ago': { wait: 10500 } });
each('... and the last of them nine seconds ago, or many, it goes', GOES, { 'nine seconds ago': { wait: 9000 }, 'five times': { times: 5 } });
const twice = async (e) => { alive(e); await sleep(30); alive(e); };
each('what the ghost may have caused is never the page\'s own, however often it came', ASKED, {
  // The owner's yes lets that press's writes go. They were not the page's.
  'three times in an earlier press': { check: (() => { let n = 0; return (x) => (x.sent ? held(x) : { verdict: 'allow', by: n++ ? '' : 'once' }); })(), before: async (e) => { after(e, [100, () => twice(e)], [300, () => alive(e)]); await e.press(); } },
  // Past the watch nobody is asked about them.
  'by the clock, long after an earlier press': { before: async (e) => { after(e, [10500, () => twice(e)], [11000, () => twice(e)]); await e.press(); await sleep(10600); } },
  'once before an earlier press and often after': { before: async (e) => { alive(e); await e.press(); await sleep(9500); await twice(e); await twice(e); } },
  'after it typed': { target: { tag: 'input', type: 'text', editable: true }, before: async (e) => { await e.press('type', { ref: 'e1', text: 'x' }); await twice(e); } },
  'after a key': { before: async (e) => { await e.press('key', { key: 'tab' }); await sleep(10200); await twice(e); } },
  'after the owner pressed in it': { before: async (e) => { await e.gb.show('view'); await e.gb.input({ kind: 'mouse', type: 'mousePressed', x: 5, y: 5 }); await e.gb.hide(); await sleep(50); await twice(e); } },
  'while the owner has it': { before: async (e) => { await e.gb.show('view'); await twice(e); await e.gb.hide(); await sleep(50); } },
  // Its site is one the first page had sent to, so that press's watch lets them be.
  'on the page a press led to': { before: async (e) => { alive(e); after(e, [100, () => { leaves(e.stand); lands(e.stand, `${SITE}/next`); }], [4000, () => twice(e)]); await e.press(); await sleep(3500); } } });
each('... but on a page the ghost opened, or one a press led to once that press is not watched any more, it is', GOES, {
  'opened': { before: async (e) => { await e.press(); await opens(e, `${SITE}/other`); await twice(e); } },
  'led to': { before: async (e) => { after(e, [100, () => { leaves(e.stand); lands(e.stand, `${SITE}/next`); }]); await e.press(); await sleep(10200); await twice(e); } } });
each('another document in its place has sent nothing yet', ASKED, {
  'the same address again': { before: async (e) => { await twice(e); lands(e.stand, `${SITE}/quote`); } },
  'in a frame': { frames: 1, own: { sid: 'S1' }, before: async (e) => { alive(e, { sid: 'S1' }); alive(e, { sid: 'S1' }); e.stand.event('Page.frameNavigated', { frame: { id: 'F1', parentId: 'F0', url: `${AD}/part?i=2` } }, 'S1'); } },
  'a frame taken out': { frames: 1, own: { sid: 'S0', frame: 'F7' }, before: async (e) => { e.stand.event('Page.frameAttached', { frameId: 'F7', parentFrameId: 'F0' }, 'S0'); alive(e, { frame: 'F7' }); alive(e, { frame: 'F7' }); e.stand.event('Page.frameDetached', { frameId: 'F7', reason: 'remove' }, 'S0'); } },
  // As it was, with what a press on it began still going.
  'one brought back as it was': { before: async (e) => { e.stand.event('Page.frameNavigated', { frame: { id: 'F0', url: `${SITE}/quote` }, type: 'BackForwardCacheRestore' }, 'S0'); await twice(e); } } });
each('a worker of no page has nothing that goes', ASKED, { 'a shared one': { own: { sid: 'W1' }, before: async (e) => { e.stand.starts('W1'); await sleep(50); alive(e, { sid: 'W1' }); alive(e, { sid: 'W1' }); } } });

// Asked about even when it is the same.
each('money, deleting, a message to a person, a password or a card, in what the page repeats: asked about', ASKED, Object.fromEntries([
  ['a DELETE', { method: 'DELETE' }], ['/cart/alive', { url: `${SITE}/cart/alive` }], ['/v1/payments', { url: `${SITE}/v1/payments` }], ['/api/deleteAccount', { url: `${SITE}/api/deleteAccount` }], ['/chat', { url: `${SITE}/chat` }],
  ['a messenger\'s own site', { url: 'https://hooks.slack.com/x/alive' }], ['?do=place%20order', { url: `${A}?do=place%20order` }], ['?a=1&do=order', { url: `${A}?a=1&do=order` }], ['an operation in its body', { body: said('{"operationName":"placeOrder"}') }], ['a delete in it', { body: said('n=1&action=delete_account') }],
  ['a message in it', { body: said('{"op":"SendMessage"}') }], ['a password', { body: said('user=ana&password=x') }], ['a card', { body: said('{"cardNumber":"4111"}') }], ['a cvc', { body: said('a=1&cvc=123') }]].map(([k, own]) => [k, { own }])));
each('any, while a press lasts that pays, deletes or sends', ASKED, { 'Pay now': { name: 'Pay now' }, 'Eliminar': { name: 'Eliminar' }, 'Send': { name: 'Send' }, 'Pay, a choice of a list': { name: 'Pay with', tool: 'type', args: { ref: 'e1', text: 'Two' }, target: { tag: 'select', type: 'select-one', options: ['One', 'Two'] } }, 'the Delete key': { tool: 'key', args: { key: 'delete' } } });
each('... or of something in a form with a password or a card, or whose form could not be read', ASKED, {
  'a password': { beside: { password: true, fields: ' user', frames: '' } }, 'a card, by its label': { beside: { password: false, fields: ' f1 Card number', frames: '' } }, 'a card, by what it completes': { beside: { password: false, fields: ' f1 cc-csc', frames: '' } },
  'a card, in a frame of another site': { beside: { password: false, fields: '', frames: ' __f1 Secure payment input frame' } }, 'not read': { beside: null } });
each('... and an ordinary press with other fields beside it, or an ordinary key or choice, is none of these', GOES, {
  'other fields': { beside: { password: false, fields: ' email Your email message', frames: ' Advert' } }, 'a key': { tool: 'key', args: { key: 'pagedown' } }, 'a choice': { tool: 'type', args: { ref: 'e1', text: 'Two' }, target: { tag: 'select', type: 'select-one', options: ['One', 'Two'] } } });
const key = (key, target) => pressSays({ action: 'key', key, origin: SITE, target });
is('Enter in a field is the button it presses: Send, and not Search. In an editor, and any key on nothing, it cannot be told, and Delete on a row deletes; Down on it does not', [true, false, true, true, true, false],
   [...['Send', 'Search'].map((button) => key('enter', { tag: 'input', type: 'text', editable: true, name: 'Text', button, form: { method: 'get', action: SITE } })), key('enter', { tag: 'div', role: 'textbox', editable: true, name: 'Text' }), key('x', {}), key('delete', { tag: 'div', role: 'row', name: 'Ana' }), key('down', { tag: 'div', role: 'row', name: 'Ana' })]);
row(async () => {
  const e = await engine({ check: held }), ids = [], no = { url: 'http://127.0.0.1:9/alive' };
  ids.push(alive(e, no), alive(e, no)); await sleep(50);
  after(e, [200, () => ids.push(alive(e, no))]);
  await e.press();
  is('a place it may never reach is refused however often the page asks', [['stopped', 'stopped', 'stopped'], 0], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});

// ── one address for everything ───────────────────────────────────────────────────────────────────
// The page sent `own` by itself to an address, and the press leads to `late` on the same one.
const json = (x) => ({ hasPostData: true, postData: JSON.stringify(x) }), form = (s) => ({ hasPostData: true, postData: s }), blob = { hasPostData: true };
const multi = (o) => form(`${Object.entries(o).map(([k, v]) => `--b0\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('')}--b0--\r\n`);
const bytes = (s) => ({ hasPostData: true, postDataEntries: [{ bytes: Buffer.from(s).toString('base64') }] });
for (const [what, own, late, want] of [
  ['GraphQL, another operation', json({ operationName: 'Status', query: 'query Status { a }' }), json({ operationName: 'PlaceOrder', query: 'mutation PlaceOrder { b }' }), 'stopped'],
  ['GraphQL, the same operation about something else', json({ operationName: 'Status', variables: { n: 1 } }), json({ operationName: 'Status', variables: { n: 2 } }), 'sent'],
  ['GraphQL with no name, another query', json({ query: '{ status }' }), json({ query: 'mutation { order }' }), 'stopped'],
  ['GraphQL with no name, the same query', json({ query: '{ status  { a } }' }), json({ query: '{ status { a } }', variables: { n: 2 } }), 'sent'],
  ['GraphQL as a form of parts, another operation', multi({ operations: JSON.stringify({ operationName: 'Status' }) }), multi({ operations: JSON.stringify({ operationName: 'PlaceOrder' }) }), 'stopped'],
  ['JSON-RPC, another method', json({ jsonrpc: '2.0', method: 'status', id: 1 }), json({ jsonrpc: '2.0', method: 'order', id: 2 }), 'stopped'],
  ['JSON-RPC, the same method', json({ jsonrpc: '2.0', method: 'status', id: 1 }), json({ jsonrpc: '2.0', method: 'status', id: 2 }), 'sent'],
  ['a form\'s action, another one', form('action=heartbeat&n=1'), form('n=2&action=order'), 'stopped'],
  ['a form\'s action, the same one', form('action=heartbeat&n=1'), form('n=2&action=heartbeat'), 'sent'],
  ['the action of a form of parts, another one', multi({ n: 1, action: 'heartbeat' }), multi({ action: 'order', n: 2 }), 'stopped'],
  ['the action of a form of parts, the same one', multi({ n: 1, action: 'heartbeat' }), multi({ action: 'heartbeat', n: 2 }), 'sent'],
  ['an action in JSON, another one', json({ action: 'poll' }), json({ action: 'order' }), 'stopped'],
  ['a batch with one that is new', json([{ operationName: 'Status' }, { operationName: 'Cart' }]), json([{ operationName: 'Cart' }, { operationName: 'PlaceOrder' }]), 'stopped'],
  ['a batch of what it had sent', json([{ operationName: 'Status' }, { operationName: 'Cart' }]), json([{ operationName: 'Cart' }]), 'sent'],
  ['a name where there was none', json({ n: 1 }), json({ action: 'order' }), 'stopped'],
  ['a body given as bytes, another action', bytes('action=heartbeat'), bytes('action=order'), 'stopped'],
  ['a body that cannot be read, where names were', json({ action: 'poll' }), blob, 'stopped'],
  ['one too large to be read, where names were', json({ action: 'poll' }), json({ action: 'poll', x: 'x'.repeat(300000) }), 'stopped'],
  ['one that is no longer JSON, where names were', json({ action: 'poll' }), form('{"action":"poll"'), 'stopped'],
  ['a body that cannot be read, where no name ever was', blob, blob, 'sent'],
  ['a search\'s words, which are no operation', json({ query: 'red shoes' }), json({ query: 'blue shoes' }), 'sent']]) {
  row(async () => {
    const e = await engine({ check: held });
    order(e, '/api-all', 'Fetch', 'S0', own);
    let id = '';
    after(e, [2000, () => { id = order(e, '/api-all', 'Fetch', 'S0', late); }]);
    await e.press();
    await until(() => id && e.stand.became(id));
    is(`one address for everything: ${what}: ${want === 'sent' ? 'the page\'s own, and it goes' : 'asked about, and held on a no'}`, [want, want === 'sent' ? 0 : 1], [e.stand.became(id), e.sents().length]);
  });
}

// ── what else happens during the watch ───────────────────────────────────────────────────────────
row(async () => {
  // The page the press goes to sends as it loads, the owner's answer takes 3 s, and the page's own analytics go on.
  const e = await engine({ check: async (x) => { if (x.sent) await sleep(3000); return x.sent ? held(x) : { verdict: 'allow' }; } }), ids = [];
  order(e, '/collect', 'Ping');
  after(e, [0, () => { leaves(e.stand); e.stand.request('GET', `${SITE}/next`, 'Document'); }], [2000, () => lands(e.stand, `${SITE}/next`)],
    [2050, () => ids.push(order(e))], [3500, () => ids.push(order(e, '/collect', 'Ping'))]);
  const r = await e.press(), fate = e.stand.became(ids[0]);
  await until(() => ids.length === 2 && e.stand.became(ids[1]));
  const more = [await e.press('tabs', {}), await e.press('tabs', {})].map((x) => /sent a POST/.test(x.text));
  is('a write as the next page loads, whose question takes 3 s to answer: the press waits for that and says it, once, and what the page sends of its own meanwhile goes',
     ['stopped', true, 'sent', [false, false], 1], [fate, /and the page then sent a POST to \S+\/order: it was stopped before it left\. HELD/.test(r.text), e.stand.became(ids[1]), more, e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held });
  after(e, [1500, () => order(e)], [3200, () => order(e, '/order')]);
  await e.press();
  const heard = [];
  for (const ms of [1300, 0, 1700, 0]) { await sleep(ms); heard.push(((await e.press('tabs', {})).text.match(/still sent a POST/g) || []).length); }
  is('two late writes, and the ghost\'s calls around them: each is said once, with the first answer after it', [1, 0, 1, 0], heard);
});
row(async () => {
  let no;
  const e = await engine({ check: (x) => (x.sent ? new Promise((r) => { no = () => r(held(x)); }) : { verdict: 'allow' }) });
  let id = '';
  after(e, [1500, () => { id = order(e); }]);
  await e.press();
  await until(() => no);
  setTimeout(no, 500);
  const next = await e.press('tabs', {});
  is('the ghost\'s next call comes while a late write is being asked about: that answer waits for it, a second at most, and says it', ['stopped', true, true], [e.stand.became(id), LATER.test(next.text), next.ms < 1200]);
});
row(async () => {
  let no;
  const e = await engine({ check: (x) => (x.sent ? new Promise((r) => { no = () => r(held(x)); }) : { verdict: 'allow' }) });
  let id = '';
  after(e, [1500, () => { id = order(e); }]);
  await e.press();
  await until(() => no);
  const next = await e.press('tabs', {}), kept = e.stand.became(id), second = await e.press();
  no(); await until(() => e.stand.became(id));
  const then = await e.press('tabs', {});
  is('… and one not answered for in that time: the write is still kept back, the next press is made as ever, and the no is said when it has come', [false, '', false, true, 6, 'stopped', true, 1],
     [/still sent/.test(next.text), kept, second.error, second.ms < QUICK + 1000, e.stand.inputs().length, e.stand.became(id), LATER.test(then.text), e.sents().length]);
});
// Two presses, the second 2 s after the first; the write 1.5 s after the second has been answered.
for (const [what, by1, by2, sents, became, said] of [
  ['neither with a yes: asked about once, with the newer', '', '', ['Two'], 'stopped', 'Two'], ['both with the owner\'s yes', 'once', 'once', [], 'sent', ''],
  ['only the newer with a yes: asked about, with the older', '', 'once', ['One'], 'stopped', 'One'], ['only the older with a yes: asked about, with the newer', 'once', '', ['Two'], 'stopped', 'Two']]) {
  row(async () => {
    const e = await engine({ check: (x) => (x.sent ? held(x) : { verdict: 'allow', by: x.target.name === 'One' ? by1 : by2 }) });
    e.stand.name = 'One'; await e.press();
    e.stand.name = 'Two'; const r = await e.press();
    await sleep(1500);
    const id = order(e);
    await until(() => e.stand.became(id));
    const next = await e.press('tabs', {});
    is(`two presses within ten seconds, and a write that may be of either, ${what}`, [sents, became, true, true],
       [e.sents().map((x) => x.target.name), e.stand.became(id), said ? next.text.includes(`After its answer, your click on button "${said}" still sent a POST`) : !/still sent/.test(next.text), r.ms < QUICK]);
  });
}
row(async () => {
  let yes = false;
  const e = await engine({ check: (x) => (x.sent ? held(x) : { verdict: 'allow', by: yes ? 'once' : '' }) }), ids = [];
  after(e, [300, () => ids.push(order(e))]);
  await e.press(); yes = true;
  after(e, [2000, () => ids.push(order(e))]);
  const r = await e.press();
  await until(() => ids.length === 2 && e.stand.became(ids[1]));
  is('a press whose write was held, and the same press again with the owner\'s yes, its write 2 s late: it goes, and nobody is asked a second time', [['stopped', 'sent'], false, 1], [ids.map((x) => e.stand.became(x)), r.error, e.sents().length]);
});
row(async () => {
  // The shape of a sign-in: "Next", then a submit with the owner's yes that leads to a page which sends as it loads.
  const e = await engine({ check: (x) => (x.sent ? held(x) : { verdict: 'allow', by: x.target.name === 'Sign in' ? 'signin' : '' }) }), ids = [];
  e.stand.name = 'Next'; await e.press();
  e.stand.name = 'Sign in';
  after(e, [0, () => { leaves(e.stand); e.stand.request('GET', `${SITE}/in`, 'Document'); }], [2000, () => lands(e.stand, `${SITE}/in`)], [2100, () => ids.push(order(e, '/start'))], [4000, () => ids.push(order(e, '/start/2'))]);
  const r = await e.press();
  await until(() => ids.length === 2 && e.stand.became(ids[1]));
  is('a press let through whole that leads to another page, soon after an ordinary one: what that page sends is not taken for the ordinary one\'s', [false, ['sent', 'sent'], 0], [r.error, ids.map((x) => e.stand.became(x)), e.sents().length]);
});
const opens = (e, url) => { e.gb.reaches = async () => null; e.stand.hold((m) => m === 'Page.navigate', 0, { times: 1, then: () => { e.stand.event('Page.frameStartedLoading', { frameId: 'F0' }, 'S0'); lands(e.stand, url); e.stand.event('Page.loadEventFired', {}, 'S0'); } }); return e.press('open', { url }); };
row(async () => {
  const e = await engine({ check: held }), ids = [];
  await e.press();
  await sleep(500); ids.push(order(e, '/leaving'));
  await until(() => e.stand.became(ids[0]));
  const r = await opens(e, `${SITE}/other`);
  ids.push(order(e, '/hello')); await sleep(500); ids.push(order(e, '/hello/2'));
  await until(() => e.stand.became(ids[2]));
  is('a page the ghost opens during the watch: what it sends is no press\'s, and goes; what the pressed page sent before is asked about', [false, ['stopped', 'sent', 'sent'], 1], [r.error, ids.map((x) => e.stand.became(x)), e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held }), ids = [];
  await e.press();
  const shown = await e.gb.show('view');
  ids.push(order(e)); await until(() => e.stand.became(ids[0]));
  await e.gb.input({ kind: 'mouse', type: 'mouseMoved', x: 5, y: 5 }); ids.push(order(e, '/b')); await until(() => e.stand.became(ids[1]));
  await e.gb.input({ kind: 'mouse', type: 'mousePressed', x: 5, y: 5 }); ids.push(order(e, '/mine')); await until(() => e.stand.became(ids[2]));
  await e.gb.hide(); await sleep(50);
  after(e, [2000, () => ids.push(order(e, '/mine'))]);
  const next = await e.press();
  await until(() => ids.length === 4 && e.stand.became(ids[3]));
  is('the owner takes the browser during the watch: until they press, what the page sends is still the ghost\'s; from then on it is theirs, goes, and is not the page\'s own after', [true, ['stopped', 'stopped', 'sent', 'stopped'], true], [shown.ok, ids.map((x) => e.stand.became(x)), LATER.test(next.text) || /still sent a POST to \S+\/order, a POST/.test(next.text)]);
});
for (const how of ['the ghost closes it', 'it is lost']) {
  row(async () => {
    let no, threw = '';
    const e = await engine({ check: (x) => (x.sent ? new Promise((r) => { no = () => r(held(x)); }) : { verdict: 'allow' }) });
    process.on('unhandledRejection', (x) => { threw = String(x); });
    let id = '';
    after(e, [1500, () => { id = order(e); }]);
    await e.press();
    await until(() => no);
    const [r] = await Promise.all([how === 'it is lost' ? (e.gb.killAll = () => {}, e.gb.lost(), { text: '' }) : (e.gb.killAll = () => {}, e.press('done', {})), sleep(1300).then(() => (how === 'it is lost' ? '' : e.stand.became(id)))]);
    const closing = e.stand.sent.findIndex((x) => x.method === 'Browser.close'), at = e.stand.sent.findIndex((x) => x.p.requestId === id);
    no(); await sleep(100);
    const gone = e.stand.sent.some((x) => x.method === 'Fetch.continueRequest' && x.p.requestId === id), later = await e.press('signins', {});
    is(`the browser goes while a late write is being asked about, ${how}: it never leaves, ${how === 'it is lost' ? '' : 'it is stopped before the browser is told to close, '}nothing throws, and ${how === 'it is lost' ? 'the no is still said' : 'the ghost is told with that answer'}`,
       [false, true, '', true], [gone, how === 'it is lost' ? true : at > 0 && at < closing, threw, how === 'it is lost' ? LATER.test(later.text) : /still sent a POST to \S+\/order: it was stopped before it left\./.test(r.text)]);
  });
}
// ── whoever sent it can be gone ──────────────────────────────────────────────────────────────────
// A window that sends something and closes itself, or a frame taken out of the page: Chrome pauses such a write
// before the tab's end is heard of, or after. Held in the browser's own session, it is there either way.
const FATE = /whether it left is not known: the browser did not confirm that it was stopped, so it may have reached the site/;
for (const [ms, when] of [[1500, 'after the press was answered'], [300, 'in its first second']]) {
  for (const [yes, end] of [[false, 'it is stopped, and said to be'], [true, 'on a yes it goes, once']]) {
    row(async () => {
      let answer, threw = '';
      const e = await engine({ frames: 1, check: (x) => (x.sent ? new Promise((r) => { answer = () => r(yes ? { verdict: 'allow' } : held(x)); }) : { verdict: 'allow' }) });
      process.on('unhandledRejection', (x) => { threw = String(x); });
      let id = '';
      after(e, [ms, () => { id = order(e, '/order', 'Fetch', 'S1'); }]);
      const press = e.press();
      await until(() => answer);
      e.stand.closes();
      await sleep(50);
      const kept = e.stand.became(id);
      answer();
      const said = `${(await press).text} ${(await e.press('tabs', {})).text}`;
      is(`a window closes while its write is being asked about, ${when}: it is kept back all the same, and ${end}`,
         ['', yes ? 'sent' : 'stopped', 1, '', !yes, false], [kept, e.stand.became(id), e.sents().length, threw, /stopped before it left/.test(said), FATE.test(said)]);
    });
  }
}
for (const [what, goes, sid, frame] of [['a window that closes itself', (e) => e.stand.closes(), 'S0', 'F0'], ['a frame of another site that is taken out of the page', (e) => e.stand.gone('S1'), 'S1', 'F1']]) {
  for (const [ms, when] of [[300, 'in the press\'s first second'], [1500, 'after the press was answered']]) {
    row(async () => {
      const each = await Promise.all([false, true].map(async (first) => {
        const e = await engine({ frames: 1, check: held });
        let id = '';
        after(e, [ms, () => { if (first) goes(e); id = order(e, '/order', 'Ping', sid, {}, frame); if (!first) goes(e); }]);
        const r = await e.press();
        await until(() => id && e.stand.became(id));
        const said = `${r.text} ${(await e.press('tabs', {})).text}`;
        return [e.stand.became(id), e.sents().map((x) => [x.target.name, x.origin, x.sent.url]), (said.match(/stopped before it left/g) || []).length, FATE.test(said)];
      }));
      is(`${what} in the same breath as it sends, ${when}, the write heard of before its end and after: asked about by the button, its site and where it goes, stopped, and said once`,
         [0, 1].map(() => ['stopped', [['Save', SITE, `${SITE}/order`]], 1, false]), each);
    });
  }
  row(async () => {
    const e = await engine({ frames: 1, check: held });
    order(e, '/collect', 'Ping', sid);
    let id = '';
    after(e, [1500, () => { goes(e); id = order(e, '/collect', 'Ping', sid, {}, frame); }]);
    await e.press();
    await until(() => id && e.stand.became(id));
    is(`… and what ${what} was sending by itself before the press, sent once more as it goes: let through, and nobody is asked`, ['sent', 0], [e.stand.became(id), e.sents().length]);
  });
}
row(async () => {
  const said = await Promise.all([['Invalid InterceptionId.'], ['Fetch domain is not enabled']].map(async ([no]) => {
    const e = await engine({ check: held });
    e.stand.hold((m) => m === 'Fetch.failRequest', 0, { no });
    after(e, [1500, () => order(e)]);
    await e.press();
    await sleep(700);
    const { text } = await e.press('tabs', {});
    return [LATER.test(text), FATE.test(text)];
  }));
  is('a write that went with its page before it could be stopped never left, and is said to be stopped. One the browser was not holding at all may have left, and the ghost is told that and never that it was stopped', [[true, false], [false, true]], said);
});

// ── whose a request is ───────────────────────────────────────────────────────────────────────────
// It comes with the id of a frame or of a worker, and no session. What cannot be told is asked about.
row(async () => {
  const each = await Promise.all([['F77', 'a frame nobody has heard of'], ['', 'no frame at all'], ['F0', 'the page']].map(async ([frame]) => {
    const e = await engine({ check: held });
    order(e, '/alive');
    let id = '';
    after(e, [1500, () => { id = order(e, '/alive', 'Fetch', 'S0', {}, frame); }]);
    await e.press();
    await until(() => id && e.stand.became(id));
    return [e.stand.became(id), e.sents().length];
  }));
  is('a write to where the page keeps itself alive, from a frame nobody has heard of, and from none at all: asked about, never taken for the page\'s own. From the page itself it goes', [['stopped', 1], ['stopped', 1], ['sent', 0]], each);
});
row(async () => {
  const each = await Promise.all([['Page.frameAttached', 'S0'], ['Page.frameNavigated', 'S1']].map(async ([m, sid]) => {
    const e = await engine({ frames: 1, check: held });
    e.stand.event(m, m === 'Page.frameAttached' ? { frameId: 'F5', parentFrameId: 'F0' } : { frame: { id: 'F5', parentId: 'F1', url: `${AD}/in` } }, sid);
    order(e, '/alive');
    const ids = [];
    after(e, [1500, () => ids.push(order(e, '/alive', 'Fetch', 'S0', {}, 'F5'))], [1700, () => ids.push(order(e, '/order', 'Fetch', 'S0', {}, 'F5'))]);
    await e.press();
    await until(() => ids.length === 2 && e.stand.became(ids[1]));
    return [ids.map((x) => e.stand.became(x)), e.sents().length];
  }));
  is('a frame inside the page, and one inside another site\'s frame: what the page was sending by itself goes from there too, and an order is asked about', [0, 1].map(() => [['sent', 'stopped'], 1]), each);
});
row(async () => {
  const e = await engine({ check: held }), ids = [];
  e.stand.starts('W1'); e.stand.starts('W2');
  // Chrome attaches one worker to several sessions, and one of them ending is not the worker's end.
  e.stand.sessions.set('W1b', { frame: 'W1', url: `${SITE}/work.js`, origin: SITE });
  e.stand.event('Target.attachedToTarget', { sessionId: 'W1b', waitingForDebugger: false, targetInfo: { type: 'shared_worker', targetId: 'W1', url: `${SITE}/work.js` } }, 'S0');
  order(e, '/sync', 'Fetch', 'W1');
  e.stand.gone('W1b');
  after(e, [1500, () => ids.push(order(e, '/sync', 'Fetch', 'W1'))], [1700, () => ids.push(order(e, '/sync', 'Fetch', 'W2'))], [1900, () => ids.push(order(e, '/sync'))]);
  await e.press();
  await until(() => ids.length === 3 && e.stand.became(ids[2]));
  is('a worker of no page: what it was sending by itself goes, and the same from another worker or from the page is asked about', [['sent', 'stopped', 'stopped'], 1], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});

// ── the first request of a tab ───────────────────────────────────────────────────────────────────
const tabOpens = (stand, id, url = `${SITE}/new`) => { stand.sessions.set(id, { frame: id, url, origin: SITE }); stand.event('Target.attachedToTarget', { sessionId: id, waitingForDebugger: true, targetInfo: { type: 'page', targetId: id, url, title: '' } }); };
row(async () => {
  const e = await engine({ check: held }), ids = [], seen = [];
  after(e, [1500, () => { ids.push(order(e, '/order', 'Document', 'S0', {}, 'T7'), e.stand.request('GET', `${SITE}/new`, 'Document', 'S0', {}, 'T8')); }],
    [1700, () => { seen.push(...ids.map((x) => e.stand.became(x))); tabOpens(e.stand, 'T7'); }]);
  await e.press();
  await until(() => ids.length && e.stand.became(ids[0]));
  is('a form that sends to a new tab, its write heard of before the tab is: kept back, then asked about once and stopped. A read is not kept', [['', 'sent'], 'stopped', 1], [seen, e.stand.became(ids[0]), e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held });
  order(e, '/alive');
  let id = '', kept;
  after(e, [1500, () => { id = order(e, '/alive', 'Fetch', 'S0', {}, 'F6'); }], [1800, () => { kept = e.stand.became(id); e.stand.event('Page.frameAttached', { frameId: 'F6', parentFrameId: 'F0' }, 'S0'); }]);
  await e.press();
  await until(() => kept === '' && e.stand.became(id));
  is('… and a frame heard of 0.3 s after its first write, which is one the page sends by itself: kept back until then, and let through', ['', 'sent', 0], [kept, e.stand.became(id), e.sents().length]);
});
row(async () => {
  const e = await engine({ frames: 1, check: held }), FLEET = 'http://127.0.0.1:1/api/ghosts';
  const get = (url, type, sid, frame) => e.stand.request('GET', url, type, sid, {}, frame), last = () => { const { page, top } = e.gb.refused.at(-1); return [page, top]; };
  const main = get(FLEET, 'Document', 'S0'), a = last(), inner = get(FLEET, 'Document', 'S1'), b = last(), part = get(FLEET, 'Image', 'S0'), c = last();
  const early = get(FLEET, 'Document', 'S0', 'T7'), kept = e.stand.became(early);
  tabOpens(e.stand, 'T7'); await sleep(50);
  is('a place no page of a ghost\'s may go: refused in the page, in a frame of another site, as a part of the page, and as the first a new tab asks for, each put down to the right tab, and as that tab\'s own page or not',
     [['stopped', ['T0', true]], ['stopped', ['T0', false]], ['stopped', ['T0', false]], ['', 'stopped', ['T7', true]]], [[e.stand.became(main), a], [e.stand.became(inner), b], [e.stand.became(part), c], [kept, e.stand.became(early), last()]]);
});
row(async () => {
  const e = await engine({ check: held }), ids = [], get = (url, frame) => ids.push(e.stand.request('GET', url, 'Script', 'S0', {}, frame));
  e.stand.starts('U1', 'browser_ui', 'chrome://omnibox-popup.top-chrome/'); e.stand.starts('U2', 'service_worker', 'chrome-extension://aaaa/bg.js');
  after(e, [1500, () => { get('chrome://omnibox-popup.top-chrome/a.js', 'U1'); get('chrome-extension://aaaa/lib.js', 'U2'); ids.push(order(e, '/sync', 'Fetch', 'U2')); get('chrome://tab-search.top-chrome/b.js', 'U3'); get('chrome-extension://aaaa/lib.js', 'F0'); }],
    [1700, () => e.stand.starts('U3', 'browser_ui', 'chrome://tab-search.top-chrome/')]);
  await e.press();
  await until(() => ids.length === 5 && e.stand.became(ids[3]));
  is('what the browser starts by itself (its own bars, a built-in extension\'s worker) is let be, heard of before its first request or after. A page that asks for the same is refused', [['sent', 'sent', 'sent', 'sent', 'stopped'], 0], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});

row(async () => {
  // Chrome calls a tab's own page by the tab's id, and its first write can come while the engine is still asking.
  const e = await engine({ check: held }), ids = [];
  e.stand.hold((m, p, sid) => m === 'Page.getFrameTree' && sid === 'T7', 0, { no: 'not yet' });
  tabOpens(e.stand, 'T7'); await sleep(50);
  order(e, '/alive', 'Fetch', 'S0', {}, 'T7');
  after(e, [1500, () => ids.push(order(e, '/alive', 'Fetch', 'S0', {}, 'T7'))], [1700, () => ids.push(order(e, '/order', 'Fetch', 'S0', {}, 'T7'))]);
  await e.press();
  await until(() => ids.length === 2 && e.stand.became(ids[1]));
  is('a tab whose frames could not be read is still known by its own id: what it was sending by itself goes, and an order is asked about', [['sent', 'stopped'], 1], [ids.map((x) => e.stand.became(x)), e.sents().length]);
});
row(async () => {
  const e = await engine({ check: held });
  e.gb.killAll = () => {};
  let id = '', kept = null;
  after(e, [1500, () => { id = order(e, '/order', 'Fetch', 'S0', {}, 'F9'); }]);
  await e.press();
  await until(() => id);
  kept = e.stand.became(id);
  await e.gb.stop();
  const closing = e.stand.sent.findIndex((x) => x.method === 'Browser.close'), at = e.stand.sent.findIndex((x) => x.p.requestId === id);
  await sleep(1100);
  is('the browser closes while a write waits for whose it is: it is stopped before that, nobody is asked about it, and nothing of that browser is kept', ['', 'stopped', true, 0, 0], [kept, e.stand.became(id), at > 0 && at < closing, e.sents().length, e.gb.senders.size + e.gb.unheard.size]);
});

// ── no hold, no tab ──────────────────────────────────────────────────────────────────────────────
const isHold = (m, p, sid) => m === 'Fetch.enable' && !sid;
row(async () => {
  const e = await engine({ first: (stand, gb) => { stand.hold(isHold, 0, { no: 'not here' }); gb.killAll = () => {}; } });
  const opened = await e.gb.call('open', { url: 'https://shop.example.com/quote' });
  is('the browser cannot hold what its tabs send: it is not started, no page is opened, and it is said', [true, true, false, null, 0],
     [/the browser did not start: .*not here/.test(e.why), !!opened.isError, e.stand.sent.some((x) => x.method === 'Page.navigate'), e.gb.b, e.gb.pages.size]);
});
row(async () => {
  const e = await engine(), at = (f) => e.stand.sent.findIndex(f), holds = () => e.stand.sent.filter((x) => x.method === 'Fetch.enable').map((x) => x.sid || 'the browser');
  const first = at((x) => x.method === 'Fetch.enable') < at((x) => x.method === 'Target.setAutoAttach'), once = holds();
  e.gb.guarded = false;
  const no = await e.gb.attach('T0').then(() => '', (x) => x.message);
  is('it is one hold, the browser\'s own, turned on before any tab is reached; and with it off no tab is used', [true, ['the browser'], 'what the browser sends could not be guarded'], [first, once, no]);
});
row(async () => {
  const e = await engine();
  e.gb.killAll = () => {};
  const n = e.stand.sent.length;
  e.stand.fetch.clear(); e.stand.closed();
  const held0 = [e.gb.guarded, e.gb.pages.size];
  await e.press('signins', {}); await e.gb.call('tree', {});
  const again = e.stand.sent.slice(n).filter((x) => /^(Fetch\.enable|Page\.navigate|Target\.setAutoAttach)$/.test(x.method)).map((x) => x.method);
  is('the browser\'s session drops: no tab of it is left to use, and the browser started next holds before it reaches one', [[false, 0], ['Fetch.enable', 'Target.setAutoAttach', 'Target.setAutoAttach']], [held0, again]);
});
row(async () => {
  const each = await Promise.all([`${SITE}/quote`, 'about:blank', 'chrome://newtab/'].map(async (there) => {
    const e = await engine({ first: (stand) => { stand.there = there; } });
    await sleep(50);
    return e.stand.sent.filter((x) => x.method === 'Page.navigate').map((x) => [x.sid, x.p.url]);
  }));
  is('a page that was there before the hold sends past it, so it is loaded again. A blank one, and one of the browser\'s own, are left', [[['S0', `${SITE}/quote`]], [], []], each);
});
row(async () => {
  const e = await engine({ check: held });
  after(e, [2000, () => order(e)]);
  await e.press();
  await until(() => e.asked.some((x) => x.did?.stopped));
  is('the owner is told of it as of one stopped in the press\'s own time', [[{ method: 'POST', where: `${SITE}/order` }], 'held'], [e.did()?.stopped, e.did()?.stop]);
});

row(async () => {
  const e = await engine({ check: held });
  let id = '';
  after(e, [1500, () => { id = e.stand.request('POST', `https://${LATE}/order`); }]);
  await e.press();
  await until(() => late.asked); await sleep(700);
  const meanwhile = [late.asked, e.stand.became(id), e.sents().length];
  late.found?.();
  await until(() => e.stand.became(id));
  is('a late write to a site whose name is not found yet: kept back for as long as that takes, with nobody asked. Then asked about, and held on a no', [[true, '', 0], 'stopped', 1], [meanwhile, e.stand.became(id), e.sents().length]);
});

// ── a page that went somewhere after it was read ─────────────────────────────────────────────────
// The window can stay open for longer than the second after which the page is read. It asks for something every
// 0.4 s for 4 s here, and starts for another page at 2.5 s.
for (const [what, lands1, words, effect] of [['arrives at 3 s', 3000, /The page went to \S+\/next\./, 'navigated'], ['has not arrived when the press is answered', 0, /on its way somewhere and had not arrived/, 'unknown']]) {
  row(async () => {
    const e = await engine();
    after(e, ...Array.from({ length: 11 }, (_, i) => [i * 400, () => e.stand.request('GET', `${SITE}/part/${i}`)]), [2500, () => leaves(e.stand)], ...(lands1 ? [[lands1, () => lands(e.stand, `${SITE}/next`)]] : []));
    const r = await e.press();
    is(`a page that goes on asking for things, and starts for another page that ${what}: said, never that nothing changed`, [false, true, false, effect, true], [r.error, words.test(r.text), NOTHING.test(r.text), e.did()?.effect, r.ms < 6000]);
  });
}

await Promise.all(checks.map((f) => f().catch((e) => is('the row ran to its end', '', `${f.toString().slice(0, 120)}: ${String(e && e.stack || e).slice(0, 300)}`))));
process.stdout.write(`${rows.join('\n')}\n`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);
