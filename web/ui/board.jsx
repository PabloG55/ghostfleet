// web/ui/board.jsx — what a session's state looks like on the home page's sea (sea.jsx) and its
// counts: the few looks a person needs to tell apart at a glance, and which one a session has.
// The board these once drew, a grid of project tiles, is the sea now; the looks outlived it.
import { worded } from './i18n.js';

const FRESH_S = 15 * 60;        // "just finished": ready, and its turn ended this recently

// What a person needs to tell apart at a glance, in order of urgency. Each look is drawn with
// a status light (lights.js), so the sea speaks the same colours as every LED in the app.
export const LOOKS = worded({
  need:  { color: 'yellow', light: 'wait' },
  work:  { color: 'green',  light: 'work' },
  fresh: { color: 'cyan',   light: 'done' },
  warn:  { color: 'red',    light: 'error' },
  open:  { color: 'white',  light: 'idle' },
  off:   { color: 'grey',   light: 'off' },
}, 'look');

export function lookOf(s, now = Date.now() / 1000) {
  switch (s.status) {
    case 'need-you': return 'need';
    case 'working': case 'starting': return 'work';
    case 'ready': return s.ts && now - s.ts < FRESH_S ? 'fresh' : 'open';
    case 'limit': case 'unknown': return 'warn';
    case 'idle': case 'interrupted': return 'open';   // stopped halfway is not a fault (lights.js)
    default: return 'off';                     // lost, asleep, parked
  }
}
