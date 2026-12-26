// ONE WAY THINGS MOVE. The timings and curves are ui.css's `--ease-*` / `--t-*`; this file only
// decides WHEN a change of screen or a closing dialog is drawn as a transition, and of which kind.
//
// INPUT FIRST, MOTION AFTER, and that decides how it is built. A view transition draws pictures
// over the page, and a picture takes no tap: whatever lies under a captured element cannot be
// hit, and the tap goes to <html>. `::view-transition { pointer-events: none }` does not change
// that. Measured in Chrome: with the root captured (the browser's default), every tap made while a
// change of screen moved landed on <html>, so a swipe on a picture opened over a closing one did
// nothing and a click on Settings' index never scrolled. So:
//   - the root is never captured (ui.css `:root { view-transition-name: none }`), and the page
//     is live and takes taps the whole time;
//   - only what LEAVES is pictured: it is named while the old state is captured and nowhere in
//     the new one, so its picture plays out over a page whose every element can already be hit;
//   - what ARRIVES is the live DOM, moved by an ordinary CSS animation (data-vt-in), so a tap on
//     it while it moves reaches it.
// A tap during any of it acts at once, on the new screen. The frames before the first of it are the exception (held, below).
//
// Not at all, with the change made at once: without the API, under prefers-reduced-motion, and
// for a change started from the keyboard (ui-design motion.md: what the keyboard starts is never
// animated; Esc closing a dialog and the desk's keys moving between chats are instant).
const reducedQ = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
export const reduced = () => !!reducedQ?.matches;
export const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 900px)').matches;

// The last hand on the controls. A key that is only a modifier is not a hand yet.
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS']);
let byKey = false;
if (typeof document !== 'undefined') {
  addEventListener('pointerdown', () => { byKey = false; }, true);
  addEventListener('keydown', (e) => { if (!MODIFIERS.has(e.key)) byKey = true; }, true);
}
const canMove = () => typeof document !== 'undefined' && typeof document.startViewTransition === 'function' && !reduced() && !byKey;

// The live animations a change of screen starts (ui.css). Its kind stays on <html> until they end
// as well as the pictures, since a desk's old pane goes quicker than the new one comes.
const ENTERS = new Set(['from-right', 'from-aside', 'settle']);
let seq = 0, busy = 0;

// BEFORE THE FIRST FRAME OF A CHANGE THE BROWSER HITS NOTHING. From the capture of the old screen until the new one is
// drawn, every tap goes to <html>, wherever it lands and whatever is captured. That is a frame or two, 19 to 35 ms
// measured at 60 a second, and as long as a frame takes where they are slow: 1.6 s at one a second. A request's place
// tapped then, in the list beside a page that was changing by itself, looked live and did nothing.
//   So a press or a release that lands there ends the motion, which gives the page its taps back at once, and the click
// is passed on to what was under the press. Only in the columns beside the page, which are the same before and after: of
// the screen that is changing, the person cannot have seen what they would press. A finger's click finds its own way
// once the page takes taps again; without that, Chrome kept it until the first frame and WebKit never sent one.
const STAYS = '.rail, .assistant, .side';
let held = null, pressed = null;      // the transition whose first frame is awaited; what the last press was on
if (typeof document !== 'undefined') {
  const root = document.documentElement, under = (e) => document.elementFromPoint(e.clientX, e.clientY);
  const free = () => { if (held) { held.skipTransition(); held = null; } };
  addEventListener('pointerdown', (e) => {
    free();
    const el = e.target === root ? under(e) : e.target;
    pressed = el?.closest?.(STAYS) ? el : null;
  }, true);
  addEventListener('pointerup', free, true);
  addEventListener('click', (e) => {
    const el = pressed;
    pressed = null;
    if (!el || e.target !== root || under(e) !== el) return;
    e.stopPropagation();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail, clientX: e.clientX, clientY: e.clientY }));
  }, true);
}

// Run `update` (a state change Preact will draw) as a transition of `kind`. Three attributes on
// <html> drive ui.css: data-vt is the kind, for as long as anything moves; data-vt-old is there
// only while the old state is captured, which is what names the leaving element; data-vt-in
// starts the live page's entrance as the new state is drawn. A second change started on top of a
// running one ends the first where it stands (the browser's rule); the token keeps the first's
// cleanup from clearing the second's attributes. Returns whether it moved.
export function move(kind, update) {
  if (!kind || !canMove()) { update(); return false; }
  const root = document.documentElement, tok = ++seq;
  root.dataset.vt = kind; root.dataset.vtOld = ''; delete root.dataset.vtIn;
  busy = tok;
  // `screen-still` on window when it is over: what measures the page (the Assistant's button, over
  // the composer) does not measure a screen that is still being moved into place.
  const done = () => { if (seq !== tok) return; busy = 0; delete root.dataset.vt; delete root.dataset.vtOld; delete root.dataset.vtIn; dispatchEvent(new Event('screen-still')); };
  let vt;
  try {
    vt = document.startViewTransition(() => {
      delete root.dataset.vtOld;
      if (seq === tok) root.dataset.vtIn = kind;
      update();
      // Preact draws a state change on the next microtask; the timeout after it is the first
      // moment the new screen is in the DOM.
      return new Promise(r => setTimeout(r, 0));
    });
  } catch { done(); update(); return false; }
  held = vt;
  const drawn = () => { if (held === vt) held = null; };
  vt.ready.then(drawn, drawn);
  vt.finished.catch(() => {})
    .then(() => Promise.all(document.getAnimations().filter(a => ENTERS.has(a.animationName)).map(a => a.finished.catch(() => {}))))
    .finally(done);
  return true;
}

// A DIALOG THAT IS GOING, SEEN GOING, whoever closed it: its ✕, a tap beside it, Cancel, a Save,
// or the screen that drew it. Called from the dialog's own cleanup, while its node is still in
// the page. Preact takes the node out right after; on the next microtask it is put back exactly
// where it was, inert and marked to leave, for the one frame a transition needs to picture it, and
// the transition's update takes it out again. Nothing can tap it, focus it or read it in that
// frame, and the page under it is live from the first.
//   Only the dialog's own box comes back, or the wrappers that held nothing but it: a dialog that
// went with its whole screen went with a change of screen, which has a transition of its own.
export function leaveFrom(node) {
  if (!node?.isConnected || !canMove() || busy) return;
  const chain = [];
  for (let el = node; el && el.parentNode && el !== document.body; el = el.parentElement) chain.push([el, el.parentNode, el.nextSibling]);
  queueMicrotask(() => {
    if (node.isConnected || busy || !canMove()) return;
    const at = chain.findIndex(([el, parent]) => !el.isConnected && parent.isConnected);
    if (at < 0 || chain.slice(1, at + 1).some(([el]) => el.childElementCount !== 1)) return;
    const [top, parent, next] = chain[at];
    node.dataset.leaving = '';
    top.inert = true; top.setAttribute('aria-hidden', 'true'); top.style.pointerEvents = 'none';
    parent.insertBefore(top, next && next.parentNode === parent ? next : null);
    if (!move('close', () => top.remove())) top.remove();
  });
}

// THE KIND OF A CHANGE OF SCREEN. A screen is its view, project, session and item; a Terminal tab or
// a search's words change the address without changing the screen, and move nothing.
//   phone: a chat (or any screen) opened is PUSHED in from the right, and back reverses it, which
//          is the order the person walked; a replace (the swipe to the next session) is a swap.
//   desk:  the whole page never slides. Another chat beside the same list settles its own pane
//          (`sess`): a session of the same project, or another ghost beside the roster (ghosts.jsx,
//          whose pane is its chat). Any other screen settles the main column (`page`).
const screenOf = (r) => r ? [r.view, r.project || '', r.session || '', r.id || ''].join('\u001f') : '';
const paneOf = (r) => (r.view === 'ghosts' ? 'ghosts' : r.session ? `s\u001f${r.project || ''}` : '');
export function navKind(from, to, intent) {
  if (!from || screenOf(from) === screenOf(to) || intent === 'replace') return null;
  if (narrow()) return intent === 'back' ? 'pop' : 'push';
  return paneOf(from) && paneOf(from) === paneOf(to) ? 'sess' : 'page';
}

// A ROW THAT CHANGES HEIGHT IN PLACE, by the person's own tap: a ghost's question answered, its box
// giving way to the answer in the same row (ghosts.jsx AskCard, HoldCard). The row goes from the
// height it had to the one it has, and what took the place fades in, so the rows above it glide
// rather than jump (the chat holds its end, session.jsx Chat). `from` is its height before the
// change, measured by the caller. Instant under reduced motion and when the keyboard answered.
const ms = (v, d) => { const x = parseFloat(v); return Number.isFinite(x) ? (/ms\s*$/.test(v) ? x : x * 1000) : d; };
const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export function settleHeight(node, from, fresh = null) {
  if (!node?.isConnected || !(from > 0) || typeof node.animate !== 'function' || reduced() || byKey) return false;
  const to = node.offsetHeight;
  const dur = ms(token('--t-in'), 220), ease = token('--ease-out') || 'ease-out';
  if (Math.abs(to - from) >= 1) {
    const was = node.style.overflow;
    node.style.overflow = 'clip';
    const a = node.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: dur, easing: ease });
    a.finished.catch(() => {}).finally(() => { node.style.overflow = was; });
  }
  if (fresh) fresh.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: ease, delay: ms(token('--t-out'), 160) / 3, fill: 'backwards' });
  return true;
}
