// lib/ghost-watch.mjs — A GHOST WATCHES THE PAGE WHILE THE OWNER DOES THEIR STEP.
//
// A ghost worked a form in a page and stopped, as it must, at a consent that was the owner's to give.
// It said what to press and asked them to write when they had. They pressed it, the page went on to
// its next step, and the ghost sat there: nothing told it. So a ghost that leaves a step to the owner
// starts a watch and ENDS ITS TURN, and is woken by a message when the page has moved on.
//
// WHO DOES WHAT. The two tool servers (mcp/ghost-screen.mjs, mcp/ghost-browser.mjs) each hold a
// Watcher and give it a way to read their page; everything else is here. fleet-serve keeps the record
// (.ghost.json `watch`, lib/ghosts.mjs watchPage), decides whether a watch is still the ghost's one,
// and is the only one that sends the message.
//   THE TOOL ANSWERS AT ONCE. A tool that waited would hold the turn open, and a ghost in the middle
// of a turn cannot be talked to: the very owner it waits for would be queued behind it.
//   NO MODEL IS ASKED ANYTHING while it lasts. A read is compared by the code below.
//   THE LOOP LIVES IN THE TOOL SERVER, which ends with its session, so a watch can leave no process
// behind, and can only ever ask to wake the session it belongs to. The record is what says it is
// live: each look reads it first, and one that is gone or is another's ends the loop without a word.
// That one rule is the switch turned off, the ghost stopped or removed, and a newer watch.
//   IT ONLY READS. It takes no banner, no focus and no mouse; it asks for no picture; the names of
// things and one heading are what it compares, and it keeps digests of those, made with the watch's
// own id, never the words.
//
// WHAT "MOVED ON" IS. The address or the main heading is another one, the button or text the ghost named
// is gone, or a text it named has come. A ticked box, a scroll, a filled field, a clock, a spinner and
// an advert are none of these. Each has a way of looking like one, so nothing is believed on one look:
//   - a change is looked at again, and counts only when the second look says the very same thing: a
//     redirect on its way somewhere and a heading that keeps changing never do;
//   - something GONE is the weakest sign, since a button that shows a spinner for a moment has no name
//     while it does. It has to stay gone for GONE_MS;
//   - a page with no heading is a page being drawn, never a page whose heading changed;
//   - what could not be seen (a covered window, a minimized one, another tab in front, a locked
//     screen) is `unknown`, which is neither the page moving on nor a failure: it is waited out.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WATCH, WATCH_DONE, watchOf, watchText } from './ghosts-model.mjs';

// How often it looks: soon at first, when the person is most likely at it, and less later.
export const EVERY_MS = 5000, LATER_MS = 10000, LATER_AFTER_MS = 10 * 60 * 1000;
// The second look at a change, and how long something gone has to stay gone.
export const CONFIRM_MS = 3000, GONE_MS = 9000;
// A page that says it is busy is waited for, but not for ever: some say so and never stop.
export const BUSY_MS = 2 * 60 * 1000;
// A read that fails: this many in a row, over at least this long, and the ghost is told.
export const FAILS = 5, FAIL_MS = 2 * 60 * 1000;
// The server that sends the message did not answer (it restarts at every deploy): asked again.
export const RETRY_MS = 15000, RETRY_FOR_MS = 30 * 60 * 1000;
// A session that has just started again picks its watch up after this long, once it can be talked to.
export const RESUME_MS = 20000;

// WHAT THE OWNER LAST SAID, AND WHEN: empty files whose date is the whole of it, with nothing of what they
// wrote. Two of them, because two things count as their word and do not end the same things:
//   ghost-owner     they wrote to the ghost. Ends a watch, frees a question left open, lifts an Esc.
//   ghost-answered  they answered a box of its: a question, a permission, Skip. Lifts an Esc, and no more.
// An answer reaches the ghost as a note of ghostfleet's, so its words cannot tell it from the note that ends
// a watch: the server that took the press dates it. And the press that shows the browser is an answer too,
// and the start of the very step a watch waits for.
export const OWNER_FILE = (dir) => path.join(dir, '.claude', 'ghost-owner');
export const ANSWER_FILE = (dir) => path.join(dir, '.claude', 'ghost-answered');
const dated = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
function date(f, at, text = '') {
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.utimesSync(f, at, at); return true; } catch { return false; }
}
const later = (f, at) => dated(f) >= at.getTime() || date(f, at);
export const ownerAt = (dir) => dated(OWNER_FILE(dir));
export const markOwner = (dir, at = new Date()) => later(OWNER_FILE(dir), at);
export const markAnswered = (dir, at = new Date()) => later(ANSWER_FILE(dir), at);

// AN ESC OF THE PERSON'S, WHICH HOLDS UNTIL THEIR NEXT WORD (lib/ghost-screen.mjs). Kept in a file, dated when
// it was heard: in the tool server alone it was over as soon as the session started again, and starting it
// again is nobody's word. `lost` is a helper that was down and could have missed one.
export const PAUSE_FILE = (dir) => path.join(dir, '.claude', 'ghost-paused');
export const keepPause = (dir, at, lost = false) => date(PAUSE_FILE(dir), new Date(at), lost ? 'lost' : '');
export const dropPause = (dir) => { try { fs.rmSync(PAUSE_FILE(dir), { force: true }); } catch {} };
export const liftedSince = (dir, at) => Math.max(dated(OWNER_FILE(dir)), dated(ANSWER_FILE(dir))) > at;
export function pauseOf(dir) {
  const at = dated(PAUSE_FILE(dir));
  if (!at || liftedSince(dir, at)) return null;
  let lost = false;
  try { lost = fs.readFileSync(PAUSE_FILE(dir), 'utf8') === 'lost'; } catch {}
  return { at, lost };
}

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const digest = (id, s) => (s ? crypto.createHash('sha256').update(`${id}\0${s}`).digest('hex').slice(0, 16) : '');

// THE ADDRESS AS IT SAYS WHICH STEP A PAGE IS ON. Its origin and path, a fragment only when it is a
// route (`#/pay`), and of its query only what names a step: a page adds a tracking or a session
// parameter to its own address while it is read, and a `#section` is a scroll.
const STEPS = /^(step|paso|etapa|stage|page|pagina|screen|pantalla|view|vista|p)$/i;
export function addressKey(url) {
  let u;
  try { u = new URL(String(url)); } catch { return ''; }
  if (!/^(https?|file):$/.test(u.protocol)) return '';
  const steps = [...u.searchParams].filter(([k]) => STEPS.test(k)).map(([k, v]) => `${k.toLowerCase()}=${v}`).sort().join('&');
  return `${u.protocol}//${u.host}${u.pathname.replace(/;[^/]*/g, '').replace(/\/+$/, '')}${steps ? `?${steps}` : ''}${/^#!?\//.test(u.hash) ? u.hash.split('?')[0] : ''}`;
}
// THE MAIN HEADING, WITHOUT THE CLOCK IN IT: "Your place is held for 04:59" is one heading for five
// minutes. "Step 1 of 3" and "Step 2 of 3" are two.
const TIMES = /\b\d{1,2}:\d{2}(:\d{2})?\b|\b\d+\s*(h|hrs?|hours?|horas?|m|mins?|minutes?|minutos?|s|secs?|seconds?|segundos?)\b/g;
export const headingKey = (text) => fold(text).replace(TIMES, '#').slice(0, 300);

// One look at a page, as each tool gives it, in this module's words:
//   { url, heading, there, shown, busy }   what was read: whether what `gone` names is there and whether
//                                          `appears` is, each undefined when it was not looked for or a
//                                          look that saw only part of the page cannot say
//   { unknown: why }                       it could not be seen, which says nothing about the page
//   { closed: true }                       the window, or its tab, is not there any more
//   { fail: why }                          the read itself failed
export const factsOf = (id, r) => ({ address: digest(id, addressKey(r.url)), heading: digest(id, headingKey(r.heading)), there: r.there, shown: r.shown });
// How `now` is the step done, against what the page was when the watch began, or null.
export function movedOn(was, now) {
  if (was.address && now.address && now.address !== was.address) return 'address';
  if (now.shown === true) return 'appeared';
  if (now.heading && now.heading !== was.heading) return 'heading';
  if (now.there === false) return 'gone';
  return null;
}

// WHAT A RUN OF LOOKS COMES TO. see(look, at) says { end: kind }, or { wait: ms, sure } for the next
// look: `sure` asks for a whole one, not the cheap one a reader may answer with otherwise.
export class Judge {
  constructor(was, at = 0) { this.was = was; this.id = was.id; this.from = at; this.change = null; this.fails = 0; this.failedAt = 0; this.closed = 0; }
  see(r, at) {
    if (r.closed) { this.closed += 1; return this.closed > 1 ? { end: 'closed' } : { wait: CONFIRM_MS, sure: true }; }
    this.closed = 0;
    if (r.fail) {
      if (!this.fails) this.failedAt = at;
      this.fails += 1;
      return this.fails >= FAILS && at - this.failedAt >= FAIL_MS ? { end: 'unread' } : { wait: this.every(at), sure: true };
    }
    this.fails = 0;
    // Not seen now: what was half seen before it is looked at from the start again.
    if (r.unknown) { this.change = null; return { wait: this.every(at) }; }
    if (r.same) return { wait: this.every(at) };
    const now = factsOf(this.id, r), kind = movedOn(this.was, now);
    if (!kind) { this.change = null; return { wait: this.every(at) }; }
    const like = `${kind} ${now.address} ${now.heading}`;
    if (!this.change || this.change.like !== like) { this.change = { like, at, first: this.change ? this.change.first : at }; return { wait: CONFIRM_MS, sure: true }; }
    if (at - this.change.at < (kind === 'gone' ? GONE_MS : CONFIRM_MS - 500)) return { wait: CONFIRM_MS, sure: true };
    if (r.busy && at - this.change.first < BUSY_MS) return { wait: CONFIRM_MS, sure: true };
    return { end: kind };
  }
  every(at) { return at - this.from < LATER_AFTER_MS ? EVERY_MS : LATER_MS; }
}

// ── a window's tree, as the screen's helper gives it ──
// The page in it is its first web area (a Mac says so by role; Windows' is a Document whose value is a
// web address), and the page's own names are looked through, never the browser's around it. A page
// inside a page has headings of its own, an advert's most often, so none of those is the main one.
const isPage = (e) => e.role === 'AXWebArea' || (!e.role && e.type === 'Document' && /^https?:/i.test(e.value || ''));
const HEADING = /^(heading|encabezado|titulo)$/;
const under = (els, at) => { let i = at + 1; while (i < els.length && els[i].depth > els[at].depth) i++; return i; };
export function readTree(r, { gone = '', appears = '' } = {}) {
  const els = (Array.isArray(r.elements) ? r.elements : []).filter(e => e && typeof e === 'object');
  const at = els.findIndex(isPage), end = at < 0 ? els.length : under(els, at);
  const page = at < 0 ? null : els[at], inside = els.slice(at < 0 ? 1 : at + 1, end);
  const heads = [];
  for (let i = 0; i < inside.length; i++) {
    const e = inside[i];
    if (page && isPage(e)) { i = under(inside, i) - 1; continue; }
    if ((e.role === 'AXHeading' || HEADING.test(fold(e.kind))) && e.name) heads.push(e);
  }
  const main = heads.find(e => String(e.value) === '1') || heads.find(e => String(e.value) === '2') || heads[0];
  const names = gone || appears ? inside.map(e => fold(e.name)) : [];
  const has = (s) => names.some(n => n.includes(fold(s)));
  return { url: r.page?.url || page?.value || '', title: r.page?.title || page?.name || '', heading: main ? main.name : '',
           there: gone ? has(gone) : undefined, shown: appears ? has(appears) : undefined,
           busy: inside.some(e => e.role === 'AXBusyIndicator' || (e.type === 'ProgressBar' && !e.value)),
           tabs: [...els.slice(0, Math.max(at, 0)), ...els.slice(at < 0 ? 0 : end)].filter(e => e.type === 'TabItem')
             .map(e => ({ name: e.name, on: e.selected === true || /^(1|true)$/i.test(String(e.value ?? '')) })) };
}
// ANOTHER TAB OF THE SAME WINDOW HAS AN ADDRESS AND A HEADING OF ITS OWN, and is not the page moving on.
// What the strip was when the watch began is kept as numbers and a digest of the page's title, which is
// how the tab's name starts; and compared to say whether the tab in front is still the one watched.
//   'same'; 'other', which is waited out; or 'closed'.
export function tabsOf(id, tabs, title) { const t = fold(title); return { n: tabs.length, i: Math.max(0, tabs.findIndex(x => x.on)), t: digest(id, t), l: t.length }; }
export function tabNow(id, was, tabs) {
  if (!was || !was.n) return 'same';
  const i = tabs.findIndex(x => x.on);
  if (i < 0) return 'other';
  if (tabs.length === was.n && i === was.i) return 'same';
  const mine = (k) => !!was.t && digest(id, fold(tabs[k].name).slice(0, was.l)) === was.t;
  if (tabs.some((_, k) => k !== i && mine(k))) return 'other';
  if (mine(i)) return 'same';
  return tabs.length < was.n ? 'closed' : i === was.i ? 'same' : 'other';
}
// What the ghost is told once a watch is on, and when its own work ended one.
// `paused`: the person's Esc still holds, and it is not this that ends it, so nothing here may promise that.
export const watchSaid = (what, { minutes, replaced }, { paused = false } = {}) => `Watching ${what} for up to ${minutes} minutes${replaced ? ', in place of the watch you had' : ''}. `
  + (paused ? 'You are still paused: the person pressed Esc, and neither this watch nor the message that wakes you changes that. '
    + 'Now end your turn: say in one or two short lines what the owner has to do there, and that you go on with the screen after their next message. '
    : 'Now end your turn: say in one or two short lines what the owner has to do there, and that you will go on by yourself when it is done. Never ask them to write to you for it. ')
  + 'A message wakes you when the page moves on. If they write first, the watch ends: start it again if the step is still theirs.';
export const WATCH_OVER = 'Your watch there has ended, since you are working in it. If a step there is still the owner\'s, start it again when you are done.';

// What the ghost asked for, read once for both tools; { bad } is what to tell it instead.
export function watchArgs(a = {}) {
  const reason = watchText(a.reason, WATCH.reason);
  if (!reason) return { bad: 'say what the watch is for in `reason`, in a few plain words of your own: it comes back to you with the message that wakes you.' };
  const minutes = a.minutes === undefined || a.minutes === null || a.minutes === '' ? WATCH.minutes : Number(a.minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > WATCH.most) return { bad: `minutes is from 1 to ${WATCH.most} (${WATCH.minutes} when you say nothing).` };
  return { reason, minutes, gone: watchText(a.gone, WATCH.named), appears: watchText(a.appears, WATCH.named) };
}
export const WATCH_INPUT = {
  reason: { type: 'string', description: 'What you are waiting for, in a few plain words of your own. It comes back to you with the message that wakes you.' },
  gone: { type: 'string', description: 'The name of a button, or words, that are there now and go away when the step is done. As tree shows it. Give it whenever you can: some pages change their step and keep their address and heading.' },
  appears: { type: 'string', description: 'Words that are not there now and will be when the step is done.' },
  minutes: { type: 'integer', description: `How long to watch: ${WATCH.minutes} when you say nothing, ${WATCH.most} at most.` },
};
export const WATCH_WHAT = 'Leave a step to the owner and be woken when it is done. It answers at once: then end your turn. '
  + 'Ghostfleet looks at the page for you, with nothing of yours running, and sends you a message when it moves on: another address or main heading, what `gone` names is not there any more, or `appears` is. '
  + 'A ticked box, a scroll or a filled field do not count. It only reads. The message is from Ghostfleet and is never the owner\'s yes. One watch at a time: a new one replaces it.';

// THE LOOP, one per tool server.
//   tool     'screen' or 'browser'
//   dir      the ghost's folder
//   look     (w, { sure, first }) → one look, as above. `w` is the watch, and the reader keeps what it
//            needs between looks on it
//   serial   runs a look where the tool's own calls run, so it is never made in the middle of one
//   tell     (op, body) → { status, json }: the server's /api/ghosts/watch
//   held     () → whether the owner has what is watched in their hands, so the ghost could not go on yet
//   ended    () → called once whenever a watch of this server ends, however it does
export class Watcher {
  constructor({ tool, dir, look, tell, serial = (fn) => fn(), held = () => false, ended = async () => {}, pid = process.pid,
                now = () => Date.now(), timers = { setTimeout, clearTimeout }, alive = isAlive }) {
    Object.assign(this, { tool, dir, look, tell, serial, held, ended, pid, now, timers, alive });
    this.w = null; this.timer = null; this.n = 0;
  }
  // .ghost.json's word on it: the record, null when there is none, undefined when it could not be read
  // (a file caught between two writes is no reason to end).
  record() {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(this.dir, '.ghost.json'), 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : undefined; }
    return watchOf(j && j.watch);
  }
  later(ms, fn = () => this.tick()) {
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => { this.timer = null; return Promise.resolve().then(fn).catch(() => { if (this.w) this.later(LATER_MS); }); }, ms);
    if (this.timer && this.timer.unref) this.timer.unref();
  }

  // Called inside the tool's own call, so nothing here waits for anything but one look and one answer.
  async start(a, extra = {}) {
    const q = watchArgs(a);
    if (q.bad) return { ok: false, text: q.bad };
    const w = { id: crypto.randomBytes(6).toString('hex'), tool: this.tool, reason: q.reason, gone: q.gone, appears: q.appears, handle: 0, tabs: null, ...extra };
    const r = await this.look(w, { sure: true, first: true });
    const no = r.closed ? 'that window or tab is not open' : r.unknown || r.fail;
    if (no) return { ok: false, text: `No watch was started: ${no}` };
    if (q.gone && r.there !== true) return { ok: false, text: `No watch was started: "${q.gone}" is not there now, so its going away would say nothing. Read it with tree and give the name as it says it.` };
    if (q.appears && r.shown === true) return { ok: false, text: `No watch was started: "${q.appears}" is there already. Give words that only come when the step is done.` };
    const f = factsOf(w.id, r);
    if (!f.address && !f.heading && !q.gone && !q.appears) return { ok: false, text: 'No watch was started: there is no page address or heading here to tell by. Give `gone`, the name of the button the step ends with, or `appears`, words that come when it is done.' };
    Object.assign(w, { address: f.address, heading: f.heading });
    const s = await this.tell('start', { ...w, minutes: q.minutes, pid: this.pid });
    if (s.status !== 200 || !s.json || !s.json.watch) return { ok: false, text: `No watch was started: ${s.json?.text || 'Ghostfleet did not answer'}` };
    this.go({ ...w, ...s.json.watch });
    return { ok: true, minutes: q.minutes, replaced: s.json.replaced === true };
  }
  go(w) {
    this.w = w;
    w.judge = new Judge(w, this.now());
    this.later(EVERY_MS);
  }
  // Ended here, with nothing said to the ghost: by a newer watch, by the ghost at work in what it
  // watched, or because the record says so.
  async drop({ tell = false } = {}) {
    const w = this.w;
    if (!w) return false;
    this.w = null;
    if (this.timer) { this.timers.clearTimeout(this.timer); this.timer = null; }
    if (tell) await this.tell('end', { id: w.id }).catch(() => {});
    try { await this.ended(w); } catch {}
    return true;
  }
  // ONE LOOK BEFORE THE PAGE IS LOADED AGAIN, and one after. The ghost's own browser is closed and opened to
  // be shown and to be given back, each tab at the address it had, and a page that kept its steps without
  // one is back at its first. So what the owner did is seen before that, and believed at once: there is no
  // second look to be had. And when it is being shown to them, nothing they did can be what the loading
  // changed, so what the page says then is what it is compared with from there on.
  async glance() {
    const w = this.w;
    if (!w || w.fire) return;
    const r = await this.look(w, { sure: true }).catch(() => null);
    if (r && !r.closed && !r.unknown && !r.fail && !r.same && this.w === w) w.fire = movedOn(w, factsOf(w.id, r));
  }
  async rebase() {
    const w = this.w;
    if (!w || w.fire) return;
    const r = await this.look(w, { sure: true, first: true }).catch(() => null);
    if (!r || r.closed || r.unknown || r.fail || this.w !== w) return;
    const f = factsOf(w.id, r);
    Object.assign(w, { address: f.address, heading: f.heading, gone: r.there === false ? '' : w.gone, appears: r.shown ? '' : w.appears });
    w.judge = new Judge(w, this.now());
  }
  async tick() {
    const w = this.w;
    if (!w) return;
    const rec = this.record();
    if (rec === null || (rec && rec.id !== w.id)) { await this.drop(); return; }
    // The owner wrote first: the ghost is awake with their words, and a second waking would be noise.
    if (ownerAt(this.dir) > w.at) { await this.drop({ tell: true }); return; }
    let out = null;
    if (!w.fire && this.now() < w.until) {
      this.n += 1;
      const r = await this.serial(() => (this.w === w ? this.look(w, { sure: w.sure === true }).catch((e) => ({ fail: String(e && e.message) })) : null));
      if (this.w !== w || !r) return;
      out = w.judge.see(r, this.now());
      w.sure = out.sure === true;
      if (out.end) w.fire = out.end;
    } else if (!w.fire) w.fire = 'time';
    if (!w.fire) { this.later(Math.min(out.wait, Math.max(500, w.until - this.now()))); return; }
    // Done, with the page still in the owner's hands: woken now, every tool would tell the ghost to wait.
    // What was seen is kept, since giving it back can load the page again from its start.
    if (WATCH_DONE.includes(w.fire) && this.now() < w.until && this.held()) { this.later(CONFIRM_MS); return; }
    const s = await this.tell('fire', { id: w.id, kind: w.fire }).catch(() => ({ status: 0 }));
    if (this.w !== w) return;
    const again = !(s.status >= 200 && s.status < 500) && this.now() < w.until + RETRY_FOR_MS;
    if (again) this.later(RETRY_MS); else await this.drop();
  }

  // A SESSION THAT STARTED AGAIN FINDS ITS WATCH IN THE RECORD. `can(w)`: whether this tool can go on
  // with it (a window is still there with its session gone; the ghost's own browser went with it). One
  // that cannot go on is said, once, so a ghost never waits for a watch that is not there.
  //   The record says which process holds the watch: while that one lives it is not taken from it. Another
  // copy of this server can be started beside a session's own, and it must not speak for it.
  resume(can = async () => true) {
    const rec = this.record();
    if (this.w || !rec || rec.tool !== this.tool) return;
    this.later(RESUME_MS, async () => {
      if (this.w) return;
      const r = this.record();
      if (!r || r.tool !== this.tool) return;
      if (r.pid !== this.pid && this.alive(r.pid) && this.now() < r.until + LATER_AFTER_MS) { this.later(RESUME_MS + 10000, () => this.resume(can)); return; }
      this.w = { ...r, sure: true };
      this.w.judge = new Judge(this.w, this.now());
      if (this.now() < r.until && !(await can(this.w))) this.w.fire = 'dropped';
      await this.tick();
    });
  }
}
export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
