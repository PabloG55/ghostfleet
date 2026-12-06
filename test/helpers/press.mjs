// test/helpers/press.mjs — a real press on an element found by its text: a tap with touch, a click
// with a mouse. It waits until the press can reach its target, and says whether it did: a press
// that made no click, or one that landed on something else, is `false` and a line on stderr (the
// suite shows that as "...without complaining"), so the rows after it are not left to explain it.
//
// Shared by every browser check that presses a button on a page that is still arriving: the phone
// client's settings draws its sections as their reads land, and a change of screen holds its first
// frame back.
import { sleep } from '../../lib/browser.mjs';

// `text` is what the element's words start with, '' for the first match of `sel`.
// `scroll: false` leaves the page where it is, for a row that measures what the press scrolled.
// `measured` runs between the last measure and the press (paired-check's late read).
export async function press(b, sel, text, { touch = false, scroll = true, measured = null } = {}) {
  const found = await b.evaluate((s, tx, sc) => {
    const n = [...document.querySelectorAll(s)].find(x => x.textContent.replace(/\s+/g, ' ').trim().startsWith(tx));
    if (!n) return null;
    if (sc) n.scrollIntoView({ block: 'center', behavior: 'instant' });
    n.setAttribute('data-pp', '1');
    return true;
  }, sel, text, scroll);
  if (!found) return false;
  // Measured once it has stopped moving: settings draws its sections as their reads land, so
  // a section above can push this one down between the measure and the press — which then
  // lands on a heading, and the row reads as a button that does nothing.
  // ...and NOTHING IT ASKED FOR IS STILL OUT. Still alone left the press's own round trips (the
  // last measure, then the mouse's events) as a window, and a read landing in it moved the
  // target all the same: on a macOS runner Connected apps' list came in there, the panel grew
  // 244 px, and the press meant for Unpair… landed on Connected apps (PAIRED_LATE_READ=1).
  // ...and it is WHAT IS UNDER THE POINT. A section landing between the scroll and the first
  // measure leaves the target still and below the fold (y=1031 in an 844 px phone): a tap
  // there reaches nothing and makes no click.
  // A change of screen is the same question: the new screen is in the DOM, measurable and still,
  // before its first frame, and until that frame nothing is under any point but <html>. On a
  // runner slow to draw it, a press on settings' index made no click and the page stayed at 0
  // (SETTINGS_LATE_FRAME=600). The check below covers it, and so does the mouseMoved sent before
  // a mouse press, which is answered only once a frame is drawn: 20 runs red with both taken out,
  // none with either alone. A finger has no mouseMoved, so the check is not spare.
  const at = () => b.evaluate(() => {
    const n = document.querySelector('[data-pp]'); if (!n) return null;
    const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    return r.width && r.height ? { x, y, on: n.contains(document.elementFromPoint(x, y)), out: window.__out || 0 } : null;
  });
  let was = await at(), p = was;
  for (let i = 0; i < 20; i++) {
    await sleep(120); p = await at();
    if (p && was && p.x === was.x && p.y === was.y && p.on && !p.out && !was.out) break;
    if (scroll) await b.evaluate(() => { document.querySelector('[data-pp]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); return null; });
    was = await at();
  }
  if (!p) return false;
  if (measured) await measured();
  // Where the press went, kept for after it.
  await b.evaluate(() => {
    window.__hit = null;
    addEventListener('click', (e) => {
      const n = document.querySelector('[data-pp]'), x = e.target;
      const sec = x.closest && x.closest('section, .panel, header, nav, aside');
      window.__hit = n && n.contains(x) ? '' : `${x.tagName.toLowerCase()} "${(x.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"${sec && sec.querySelector('h2') ? ` in ${sec.querySelector('h2').textContent.trim()}` : ''}`;
    }, { capture: true, once: true });
    return null;
  });
  if (touch) {
    await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
    await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
  await sleep(300);
  const t0 = Date.now();
  while (await b.evaluate(() => window.__hit === null) && Date.now() - t0 < 3000) await sleep(80);
  const hit = await b.evaluate(() => { document.querySelector('[data-pp]')?.removeAttribute('data-pp'); return window.__hit; });
  if (hit === null) console.error(`press "${text}" made no click`);
  else if (hit) console.error(`press "${text}" landed on ${hit}, not on what it was aimed at`);
  return hit === '';
}
