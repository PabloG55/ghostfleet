// test/helpers/press-timing.mjs — loaded into a ghost's browser tool (node --import) to put a press's
// moments where a loaded machine puts them, on purpose, so the rows that read where a press went
// are run with those moments where they have to be and not only where a quiet machine puts them.
//
// GF_PRESS_TIMING names a file. Each press reads it as it is made, and what it says applies to that
// press (the press's last event: a mouse button's release, a key's release):
//   after <ms>   the event is answered, and the tool hears of it <ms> later: everything after the
//                press (settle's reads, any timer set after it) starts that late, while the tool goes
//                on reading what the browser sends in the meantime
//   before <ms>  the event is sent <ms> after the one before it: the page's handler runs that much
//                after anything the tool set up before the press
//   stall <ms>   as after, but the tool's thread is held for those <ms> and reads nothing: whatever
//                the browser sent in the meantime is read at once, in one go, as a starved process
//                reads it
// No file, or nothing in it: the press is as it is.
import './isolated.mjs';
import fs from 'node:fs';
import { GhostBrowser } from '../../lib/ghost-browser.mjs';

const FILE = process.env.GF_PRESS_TIMING || '';
const last = (m, p) => (m === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased') || (m === 'Input.dispatchKeyEvent' && p.type === 'keyUp');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const callOn = GhostBrowser.prototype.callOn;
GhostBrowser.prototype.callOn = function (sid, m, p = {}, ...rest) {
  if (!FILE || !last(m, p)) return callOn.call(this, sid, m, p, ...rest);
  let how = '', ms = 0;
  try { const [h, n] = fs.readFileSync(FILE, 'utf8').trim().split(/\s+/); how = h || ''; ms = Number(n) || 0; } catch {}
  if (!ms) return callOn.call(this, sid, m, p, ...rest);
  if (how === 'before') return sleep(ms).then(() => callOn.call(this, sid, m, p, ...rest));
  return callOn.call(this, sid, m, p, ...rest).then(async (r) => {
    if (how === 'after') await sleep(ms);
    if (how === 'stall') { const end = Date.now() + ms; while (Date.now() < end) { /* held, reading nothing */ } }
    return r;
  });
};
