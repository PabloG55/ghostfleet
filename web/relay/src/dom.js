// web/relay/src/dom.js — the few pieces of the phone client's look the bootstrap draws, as plain DOM.
//
// THE SAME MARKUP AS web/ui's COMPONENTS, CLASS FOR CLASS, AND THE SAME STYLESHEETS: the gate card
// (web/ui/gate.jsx Gate), the harbour and its boats (web/ui/fleet.jsx Harbor, Ship), the pixel logo
// (web/ui/ui.jsx Logo), the dialog (ui.jsx Modal) and the buttons (ui.jsx Btn). build-relay.mjs
// bundles brand/tokens.css, web/ui/ui.css and web/ui/skin.css as they are, so the look follows
// theirs and nothing here sets a colour.
//
// WHY NOT THE COMPONENTS THEMSELVES. They bring preact, the client's whole vocabulary in two
// languages (web/ui/i18n.js) and its motion helpers with them, and this page is the phone's trust
// root: it holds the device keys, runs the passkey ceremony and owns the sandbox boundary, so it is
// kept to what a reader can audit in one sitting. The sprite (web/ui/sprite.js) is imported as it
// is, since it is data.
//
// NO INLINE STYLE ATTRIBUTES: the page's policy is style-src 'self' (build-relay.mjs), which refuses
// a style="" in markup. Custom properties are set through the CSSOM, which a policy does not govern.
import { PIXELS, PIXEL_PATH, MAST } from '../../ui/sprite.js';

const SVG = 'http://www.w3.org/2000/svg';

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'vars') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of kids) el.append(c);
  return el;
}

export const btn = (kind, label, onClick, attrs = {}) => h('button', { type: 'button', class: `btn ${kind}`.trim(), onclick: onClick, ...attrs }, label);

// web/ui/ui.jsx Logo.
export function logo(size = 44) {
  const svg = s('svg', { viewBox: '-4 -10 40 36', width: size, height: size, 'shape-rendering': 'crispEdges' },
    ...PIXELS.map(([x, y]) => s('rect', { x, y, width: 1, height: 1 })));
  return h('span', { class: 'logo', 'aria-hidden': 'true', vars: { width: `${size}px`, height: `${size}px` } }, svg);
}

// web/ui/fleet.jsx Ship. The light's colour and motion are web/ui/lights.js's for these four
// states; the table is not imported because it brings the client's words with it.
const LIGHT = { done: ['cyan', 'moored'], work: ['green', 'sail'], wait: ['yellow', 'signal'], off: ['grey', 'ghost'] };
export function ship(state, size) {
  const [color, motion] = LIGHT[state];
  const hgt = Math.round(size * 19 / 32);
  const svg = s('svg', { class: 'fship-hull', viewBox: '0 -3 32 19', width: size, height: hgt, 'shape-rendering': 'crispEdges', 'aria-hidden': 'true' },
    s('g', { class: 'fship-body' }, s('path', { d: PIXEL_PATH })),
    s('rect', { class: 'fship-lamp', x: MAST[0] - 1, y: MAST[1] - 3, width: 3, height: 3 }));
  return h('span', { class: `fship l-${state} m-${motion} c-${color}`, vars: { '--w': `${size}px`, '--h': `${hgt}px` } },
    h('span', { class: 'fship-sea', 'aria-hidden': 'true' }),
    motion === 'sail' ? h('span', { class: 'fship-wake', 'aria-hidden': 'true' }) : null,
    svg,
    state === 'off' ? h('span', { class: 'fship-z', 'aria-hidden': 'true' }, 'z') : null);
}

// web/ui/fleet.jsx Harbor.
export const harbor = () => h('div', { class: 'harbor', 'aria-hidden': 'true' },
  h('div', { class: 'harbor-sky' }, h('span', { class: 'harbor-ghost' }, ship('done', 96))),
  h('div', { class: 'harbor-fleet' }, ship('work', 32), ship('wait', 32), ship('off', 32)),
  h('div', { class: 'harbor-waves' }));

// web/ui/gate.jsx Gate: the card in front of the app.
export const gate = ({ sub, body }) => h('div', { class: 'auth' },
  h('div', { class: 'auth-card' },
    harbor(),
    h('div', { class: 'brand big' }, logo(44), h('div', {}, h('b', {}, 'ghostfleet'), sub ? h('small', {}, sub) : null)),
    body));

// web/ui/icon.jsx's `close` sprite, the ✕ of every dialog.
const CLOSE = 'M1 1h2v1h-2zM9 1h2v1h-2zM2 2h2v1h-2zM8 2h2v1h-2zM3 3h2v1h-2zM7 3h2v1h-2zM4 4h4v1h-4zM5 5h2v1h-2zM5 6h2v1h-2zM4 7h4v1h-4zM3 8h2v1h-2zM7 8h2v1h-2zM2 9h2v1h-2zM8 9h2v1h-2zM1 10h2v1h-2zM9 10h2v1h-2z';

// web/ui/ui.jsx Modal, as a sheet (a bottom sheet at a phone's width): everything the app raises
// opens here, over the page, and nothing is drawn inline where it would move the layout.
// Returns the scrim; `close()` takes it away and gives focus back to what had it.
// `label` is what a screen reader announces, when the visible title alone would not say it.
export function modal({ title, label = title, body, actions = [], onClose, closable = true, role = 'dialog' }) {
  const previous = document.activeElement;
  let scrim;
  const close = () => {
    if (!scrim.isConnected) return;
    scrim.remove();
    removeEventListener('keydown', key);
    if (previous?.isConnected) previous.focus({ preventScroll: true });
    onClose?.();
  };
  const key = (e) => { if (e.key === 'Escape' && closable) close(); };
  const box = h('div', { class: 'modal sheet', role, 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' },
    h('header', {}, h('h2', {}, title),
      closable ? h('button', { type: 'button', class: 'x', 'aria-label': 'Close', onclick: close },
        s('svg', { class: 'px-ico', viewBox: '0 0 12 12', width: 12, height: 12, 'aria-hidden': 'true' }, s('path', { d: CLOSE }))) : null),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('footer', {}, ...actions) : null);
  scrim = h('div', { class: 'scrim sheet-scrim', onmousedown: (e) => { if (e.target === scrim && closable) close(); } }, box);
  addEventListener('keydown', key);
  document.body.append(scrim);
  box.focus({ preventScroll: true });
  return { el: scrim, box, close };
}
