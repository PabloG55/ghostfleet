// web/ui/browser-view.jsx — the live view of a ghost's browser (docs/ghosts/browser.md §10).
//
// A machine with no display cannot open the ghost's browser in a window, so the owner sees it here:
// the page as a picture that the server sends a frame at a time, into which a tap is a click, a drag
// is a scroll and the keyboard types. It is the one way past a captcha or a manual step there.
//
// WHO MAY SHOW IT. The sheet asks the server to show the browser (browser-show {how:'view'}) only
// when the owner's press opened it: `pressed`, from a tap on Show or on the ghost's accepted ask
// (ghost-logins.jsx useBrowserView). Mounted any other way (a restored screen, a reload, a poll) it
// only looks: a browser that is not shown says so, with Show, and that tap is the press. A
// reconnect never shows it either; it only looks again.
//
// WHAT THE OWNER TYPES goes into a field that holds it for one event and then into the socket
// (api.js ghostViewSocket), and nowhere else: not state, not storage, not a draft, not a toast, not
// the call log. It may be a password. The field is cleared after each send and on close, as
// secrets.jsx clears its own, and it is a password field so a phone's keyboard learns nothing from
// it. A frame is a blob URL for as long as it is on screen, revoked when the next one is drawn.
//
// CLOSING IS NOT HIDING. Closing the sheet stops the frames; the browser stays shown, and the owner
// keeps it, until Hide gives it back to the ghost (the server's rule, §5).
import { useState, useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Modal, Btn, toast } from './ui.jsx';
import { t } from './i18n.js';
import './browser-view.css';

// The engine's viewport (lib/ghost-browser-engine VIEWPORT) until the server says otherwise.
const SIZE = { w: 1280, h: 900 };
const onHost = (g, body) => (g && g.host_key ? { ...body, host: g.host_key } : body);
// What the server takes as `key` (lib/ghost-view.mjs KEYS), from the browser's KeyboardEvent.key.
const KEYS = { Enter: 'enter', Backspace: 'backspace', Tab: 'tab', Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down',
  ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown' };
// Past this a finger is scrolling, not tapping (CSS px).
const SLOP = 8;
// A paste goes in pieces the server accepts (1 KB of UTF-8): 250 code points is at most 1000 bytes.
const PIECE = 250;
// Close codes that mean "do not come back" (lib/ghost-view.mjs): not shown, the session ended, and
// the three a protocol refusal uses. Anything else is a dropped line, and it reconnects.
const NOT_SHOWN = 4009, SESSION = 4003, FINAL = new Set([1003, 1007, 1008, SESSION]);
// TAKEN: the ghost's browser has one stream, and a newer view of it took it. Never followed by a
// reconnect of our own: two open sheets would take it from each other in a loop. Only Open here,
// the owner's press, takes it back.
const TAKEN = 4010;
const BACKOFF = [1000, 2000, 4000, 8000, 15000];

export function BrowserView({ g, onClose, pressed = false }) {
  const fleet = useFleet();
  // 'connecting' | 'live' | 'reconnecting' | 'hidden' (not shown) | 'busy' (too many open) | 'failed'
  // | 'taken' (opened on another device)
  const [phase, setPhase] = useState('connecting');
  const [page, setPage] = useState({ title: '', url: '' });
  const [size, setSize] = useState(SIZE);
  const [frame, setFrame] = useState('');            // the blob URL on screen, never the bytes
  const [typing, setTyping] = useState(false);
  const [working, setWorking] = useState('');        // '' | 'show' | 'hide'
  const [away, setAway] = useState('');              // while not shown here: 'window', 'headless', 'stopped' or unknown
  const sock = useRef(null), field = useRef(null), pic = useRef(null);
  const gone = useRef(false), timer = useRef(0), tries = useRef(0), showed = useRef(false);
  const sizeNow = useRef(SIZE);
  sizeNow.current = size;

  const send = (o) => { const s = sock.current; if (s && s.readyState === 1) try { s.send(JSON.stringify(o)); } catch {} };
  const drop = () => {
    const s = sock.current; sock.current = null;
    if (s) { s.onopen = s.onmessage = s.onclose = s.onerror = null; try { s.close(1000); } catch {} }
  };
  const later = () => {
    if (gone.current) return;
    clearTimeout(timer.current);
    setPhase('reconnecting');
    timer.current = setTimeout(() => connect(false), BACKOFF[Math.min(tries.current++, BACKOFF.length - 1)]);
  };
  // One ticket, one socket. `mayShow` is true only for the first try of a pressed mount and for the
  // Show button: the two places the owner's own press is behind it.
  const connect = async (mayShow) => {
    if (gone.current) return;
    drop();
    let j;
    try { j = await fleet.ghostViewOpen(onHost(g, { slug: g.slug })); }
    catch (e) {
      if (gone.current) return;
      if (e?.status === 409 && e.why === 'not-view') {
        if (mayShow && !showed.current) { showed.current = true; return show(true); }
        setAway(e.mode || ''); setPhase('hidden'); return;
      }
      if (e?.status === 429) { setPhase('busy'); return; }
      if (e?.status >= 400 && e.status < 500) { setPhase('failed'); return; }
      return later();
    }
    if (gone.current) return;
    if (j.title || j.url) setPage({ title: j.title || '', url: j.url || '' });
    const s = fleet.ghostViewSocket(j.ticket, g.slug);
    sock.current = s;
    s.onmessage = (m) => {
      if (sock.current !== s) return;
      if (typeof m.data !== 'string') {
        const url = URL.createObjectURL(new Blob([m.data]));
        setFrame(url);
        return;
      }
      let o; try { o = JSON.parse(m.data); } catch { return; }
      if (o.t === 'hello') { tries.current = 0; setPage({ title: o.title || '', url: o.url || '' }); if (o.w && o.h) setSize({ w: o.w, h: o.h }); setPhase('live'); }
      else if (o.t === 'size' && o.w && o.h) setSize({ w: o.w, h: o.h });
      else if (o.t === 'page') setPage({ title: o.title || '', url: o.url || '' });
      // Dropped at once, so the close that follows reaches no handler that would come back.
      else if (o.t === 'taken') { drop(); clearTimeout(timer.current); setPhase('taken'); }
    };
    s.onclose = (e) => {
      if (sock.current !== s) return;
      sock.current = null;
      if (gone.current) return;
      if (e.code === NOT_SHOWN) { setAway(''); setPhase('hidden'); }
      else if (e.code === TAKEN) setPhase('taken');
      else if (FINAL.has(e.code)) setPhase('failed');
      else later();
    };
    s.onerror = () => {};
  };
  // The owner's press: show it as the view, then look again. A refusal says so and leaves the sheet
  // where it was, with its Show still there.
  const show = async (fromMount = false) => {
    if (working) return;
    setWorking('show'); setPhase('connecting');
    try { await fleet.ghostVerb('browser-show', onHost(g, { slug: g.slug, how: 'view' })); }
    catch (e) { if (!gone.current) { setWorking(''); setPhase('hidden'); if (!fromMount) toast(t('browserView.showFailed'), 'bad'); } return; }
    if (gone.current) return;
    setWorking('');
    tries.current = 0;
    connect(false);
  };
  const hide = async () => {
    if (working) return;
    setWorking('hide');
    try {
      await fleet.ghostVerb('browser-hide', onHost(g, { slug: g.slug }));
      toast(t('browserView.hiddenDone', { name: g.name }), 'good');
      onClose();
    } catch { if (!gone.current) { setWorking(''); toast(t('browserView.hideFailed'), 'bad'); } }
  };

  useEffect(() => {
    gone.current = false;
    connect(pressed);
    // Back from the background: a line that dropped meanwhile is tried now, not at its backoff.
    const back = () => { if (document.visibilityState === 'visible' && !sock.current && timer.current) { clearTimeout(timer.current); timer.current = 0; connect(false); } };
    document.addEventListener('visibilitychange', back);
    const f = field.current;
    return () => {
      gone.current = true;
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', back);
      drop();
      if (f) f.value = '';
    };
  }, [g.slug]);
  // The frame on screen is the only one kept; the one before it goes when it is replaced.
  useLayoutEffect(() => () => { if (frame) URL.revokeObjectURL(frame); }, [frame]);

  const live = phase === 'live';
  // A field that is disabled under the owner's fingers does not always say blur.
  useEffect(() => { if (!live) { flush(); setTyping(false); } }, [live]);
  // ── the picture: a tap is a click, a drag scrolls, a wheel scrolls ─────────────────────────────
  const down = useRef(null), wheel = useRef({ dx: 0, dy: 0, at: null, raf: 0 });
  const at = (cx, cy) => {
    const r = pic.current.getBoundingClientRect(), { w, h } = sizeNow.current;
    const x = Math.min(w, Math.max(0, ((cx - r.left) / r.width) * w));
    const y = Math.min(h, Math.max(0, ((cy - r.top) / r.height) * h));
    return { x: Math.round(x), y: Math.round(y), k: w / r.width };
  };
  const scroll = (p, dx, dy) => {
    const q = wheel.current;
    q.dx += dx; q.dy += dy; q.at = p;
    if (q.raf) return;
    q.raf = requestAnimationFrame(() => {
      q.raf = 0;
      const clip = (d) => Math.max(-5000, Math.min(5000, Math.round(d)));
      if (q.dx || q.dy) send({ t: 'input', kind: 'mouse', type: 'mouseWheel', x: q.at.x, y: q.at.y, deltaX: clip(q.dx), deltaY: clip(q.dy) });
      q.dx = q.dy = 0;
    });
  };
  const onDown = (e) => {
    if (!live || e.button > 0) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    down.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, p: at(e.clientX, e.clientY), moved: false, kind: e.pointerType };
  };
  const onMove = (e) => {
    const d = down.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > SLOP) d.moved = true;
    if (d.moved) scroll(d.p, -(e.clientX - d.x) * d.p.k, -(e.clientY - d.y) * d.p.k);
    d.x = e.clientX; d.y = e.clientY;
  };
  const onUp = (e) => {
    const d = down.current;
    if (!d || d.id !== e.pointerId) return;
    down.current = null;
    if (d.moved || !live) return;
    const { x, y } = d.p;
    send({ t: 'input', kind: 'mouse', type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    send({ t: 'input', kind: 'mouse', type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    // At a desk the keys are already there: a click puts them on the page. On a phone only the
    // Keyboard button brings one up, so a tap on a link does not cover the page with it.
    if (d.kind === 'mouse') field.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const el = pic.current;
    if (!el) return;
    const w = (e) => {
      if (phase !== 'live') return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 600 : 1;
      scroll(at(e.clientX, e.clientY), e.deltaX * k, e.deltaY * k);
    };
    el.addEventListener('wheel', w, { passive: false });
    return () => { el.removeEventListener('wheel', w); cancelAnimationFrame(wheel.current.raf); wheel.current.raf = 0; };
  }, [phase]);

  // ── the keys: the field holds a keystroke for one event, then it is the page's ─────────────────
  const type = (text) => {
    const cps = Array.from(String(text || '').replace(/[\u0000-\u001f\u007f]/g, ''));
    for (let i = 0; i < cps.length; i += PIECE) send({ t: 'input', kind: 'text', text: cps.slice(i, i + PIECE).join('') });
  };
  const flush = () => { const f = field.current; if (!f) return; const v = f.value; f.value = ''; if (v) type(v); };
  const onKey = (e) => {
    if (e.isComposing) return;
    const k = e.key === 'Tab' && e.shiftKey ? 'shift+tab' : KEYS[e.key];
    if (!k) return;
    e.preventDefault(); e.stopPropagation();
    flush();
    send({ t: 'input', kind: 'key', key: k });
  };
  const onBefore = (e) => {
    if (e.isComposing || !e.cancelable) return;
    const it = e.inputType || '';
    if (it === 'deleteContentBackward') { e.preventDefault(); send({ t: 'input', kind: 'key', key: 'backspace' }); return; }
    if (it === 'deleteContentForward') { e.preventDefault(); send({ t: 'input', kind: 'key', key: 'delete' }); return; }
    if (it === 'insertLineBreak' || it === 'insertParagraph') { e.preventDefault(); send({ t: 'input', kind: 'key', key: 'enter' }); return; }
    const text = e.data != null ? e.data : e.dataTransfer?.getData('text/plain');
    if (it.startsWith('insert') && text) { e.preventDefault(); type(text); }
  };
  const onInput = (e) => { if (!e.isComposing) flush(); };
  const keyboard = () => {
    const f = field.current;
    if (!f) return;
    if (typing) f.blur(); else f.focus({ preventScroll: true });
  };

  const where = page.title || page.url;
  // The line under the picture says the state in a word or two, in a box of its own height, so a
  // change of state moves nothing. Where the picture cannot be used, it says why in full, in the
  // picture's place, with the one thing to do about it.
  const said = t(`browserView.state.${phase}`);
  const over = phase === 'hidden' || phase === 'failed' || phase === 'busy' || phase === 'taken';
  return <div class="browser-view"><Modal sheet wide title={t('browserView.title', { name: g.name })} onClose={onClose}>
    <div class="modal-body bv-body" data-phase={phase}>
      <div class="bv-where">
        <div class="bv-page">
          <b class="bv-title">{where || ' '}</b>
          <span class="bv-url">{page.title && page.url ? page.url : ' '}</span>
        </div>
        {/* Nothing to hide when it is shown nowhere: only a browser shown as a window elsewhere is. */}
        {phase === 'hidden' && away !== 'window' ? null : <Btn kind="ghost bv-hide" onClick={hide} disabled={!!working} aria-busy={working === 'hide'}>
          {t(working === 'hide' ? 'browserView.hiding' : 'browserView.hide')}
        </Btn>}
      </div>
      <div class={`bv-frame${live ? ' live' : ''}`} style={`--bv-w:${size.w};--bv-h:${size.h}`}>
        <img ref={pic} class="bv-pic" alt={t('browserView.picture', { name: g.name, page: where || '' })}
             src={frame || undefined} hidden={!frame} draggable={false}
             onLoad={() => send({ t: 'ack' })} onError={() => send({ t: 'ack' })}
             onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { down.current = null; }}
             onContextMenu={(e) => e.preventDefault()} />
        {over ? <div class="bv-over">
          <p>{t(`browserView.over.${phase}`, { name: g.name })}</p>
          {phase === 'hidden' ? <Btn kind="primary" onClick={() => show(false)} disabled={!!working}>{t(working === 'show' ? 'browserView.showing' : 'browserView.show')}</Btn>
            : phase === 'failed' ? <Btn onClick={() => { setPhase('connecting'); tries.current = 0; connect(false); }}>{t('browserView.retry')}</Btn>
            // Open here takes the stream back, and never shows: the browser is still shown as the view.
            : phase === 'taken' ? <Btn kind="primary" onClick={() => { setPhase('connecting'); tries.current = 0; connect(false); }}>{t('browserView.openHere')}</Btn>
            : null}
        </div> : null}
      </div>
      <div class="bv-foot">
        <p class="bv-state" role="status" aria-live="polite">{said}</p>
        <span class="bv-keys">
          <input ref={field} class="bv-type" type="password" aria-label={t('browserView.typeLabel')}
                 autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
                 tabIndex={-1} disabled={!live}
                 onKeyDown={onKey} onBeforeInput={onBefore} onInput={onInput} onCompositionEnd={flush}
                 onFocus={() => setTyping(true)} onBlur={() => { flush(); setTyping(false); }} />
          <Btn kind="ghost bv-kbd" icon="keyboard" onMouseDown={(e) => e.preventDefault()} onClick={keyboard}
               disabled={!live} aria-pressed={typing}>{t('browserView.keyboard')}</Btn>
        </span>
      </div>
      <p class="muted small bv-kept">{t('browserView.kept')}</p>
    </div>
  </Modal></div>;
}
