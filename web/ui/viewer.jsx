// web/ui/viewer.jsx — a picture, full screen, over the chat. An overlay (position: fixed), so
// nothing under it moves. Closed by ✕, Esc, a tap on the dark around the picture, or a drag down.
// Two fingers zoom it, a double tap zooms and unzooms, and a finger moves it while zoomed.
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icon.jsx';
import { finePointer } from './keys.js';
import { t } from './i18n.js';
import { leaveFrom } from './motion.js';
import { useCover } from './ui.jsx';

const MAX = 4, DOUBLE_MS = 300, SLOP = 10, CLOSE_PX = 90;

export function ImageViewer({ src, alt, onClose }) {
  const root = useRef(null), img = useRef(null), shut = useRef(null);
  const z = useRef({ s: 1, x: 0, y: 0 });
  const g = useRef({ pts: new Map(), start: null, tapAt: 0, moved: false, swiped: false });
  // CLOSED, IT GOES THE WAY IT CAME (motion.js leaveFrom), from wherever a drag had taken the
  // picture: the dark fades and the picture shrinks a little as it goes. It is gone from the page
  // at the close, so a tap right after it reaches the chat.
  const leave = () => onClose();
  useCover(root);
  useLayoutEffect(() => { const node = root.current; return () => leaveFrom(node); }, []);
  // Its own Esc, taken first: it is over everything, so nothing under it hears this one.
  const shutNow = useRef(leave); shutNow.current = leave;
  useLayoutEffect(() => {
    const esc = (e) => { if (e.key !== 'Escape' || e.isComposing) return; e.preventDefault(); e.stopImmediatePropagation(); shutNow.current(); };
    addEventListener('keydown', esc, true);
    return () => removeEventListener('keydown', esc, true);
  }, []);
  useEffect(() => {
    const was = document.activeElement;
    // A phone's keyboard goes: the picture is what is being looked at.
    was?.blur?.();
    shut.current?.focus({ preventScroll: true });
    return () => { if (finePointer() && was?.isConnected) was.focus({ preventScroll: true }); };
  }, []);
  const paint = (drag = 0) => {
    const { s, x, y } = z.current;
    if (img.current) img.current.style.transform = `translate(${x}px, ${y + drag}px) scale(${s})`;
    if (root.current) root.current.style.setProperty('--fade', String(Math.max(0.35, 1 - Math.abs(drag) / 400)));
  };
  const two = () => { const [a, b] = [...g.current.pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }; };
  const begin = () => {
    const s = g.current;
    s.start = s.pts.size === 2 ? { ...two(), ...z.current } : s.pts.size === 1 ? { ...[...s.pts.values()][0], z: { ...z.current } } : null;
  };
  const down = (e) => {
    if (e.target.closest('button')) return;
    const s = g.current;
    if (!s.pts.size) { s.moved = false; s.swiped = false; }
    s.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { root.current.setPointerCapture(e.pointerId); } catch {}
    begin();
  };
  const move = (e) => {
    const s = g.current;
    if (!s.pts.has(e.pointerId) || !s.start) return;
    s.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (s.pts.size === 2) {
      const now = two();
      const scale = Math.min(MAX, Math.max(1, s.start.s * now.d / (s.start.d || 1)));
      z.current = { s: scale, x: scale === 1 ? 0 : s.start.x + now.cx - s.start.cx, y: scale === 1 ? 0 : s.start.y + now.cy - s.start.cy };
      s.moved = true; paint();
      return;
    }
    const dx = e.clientX - s.start.x, dy = e.clientY - s.start.y;
    if (Math.hypot(dx, dy) > SLOP) s.moved = true;
    if (!s.moved) return;
    if (z.current.s > 1) { z.current = { s: z.current.s, x: s.start.z.x + dx, y: s.start.z.y + dy }; paint(); }
    else paint(Math.max(0, dy));
  };
  const up = (e) => {
    const s = g.current;
    if (!s.pts.has(e.pointerId)) return;
    const from = s.start;
    s.pts.delete(e.pointerId);
    if (s.pts.size) { begin(); return; }
    s.start = null;
    if (e.type === 'pointercancel') { paint(); return; }
    if (s.moved) {
      s.swiped = true;
      if (z.current.s === 1 && from?.z && e.clientY - from.y > CLOSE_PX) leave();
      else paint();
      return;
    }
    // a tap on the picture: two of them zoom
    const r = img.current?.getBoundingClientRect();
    if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    s.swiped = true;
    if (Date.now() - s.tapAt < DOUBLE_MS) { z.current = z.current.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2.5, x: 0, y: 0 }; s.tapAt = 0; paint(); }
    else s.tapAt = Date.now();
  };
  // The dark closes on the CLICK, not the pointer's release: closing on release lets the click
  // that follows land on whatever was under the picture.
  const click = (e) => {
    if (e.target.closest('button') || g.current.swiped) { g.current.swiped = false; return; }
    const r = img.current?.getBoundingClientRect();
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
    leave();
  };
  return (
    <div class="viewer" ref={root} role="dialog" aria-modal="true" aria-label={alt} onPointerDown={down} onPointerMove={move}
         onPointerUp={up} onPointerCancel={up} onClick={click}>
      <img ref={img} src={src} alt={alt} draggable={false} />
      <button type="button" class="viewer-x" ref={shut} aria-label={t('img.close')} onClick={leave}><Icon name="close" size={24} /></button>
    </div>
  );
}
