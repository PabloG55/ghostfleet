// EVERY REASON A GHOST RESTARTS FOR HAS ITS WORDS, in both languages. web/ui/ghosts.jsx says each
// reason in the chat line after a restart as t(`ghosts.reload.<why>`), and a reason with no key
// shows the key itself: Use a browser had none from when it shipped, and Use this computer none
// when it was added. The reasons are read from lib/ghosts.mjs RELOAD_WHY itself, not a copy of the
// list, so the next one added is asked about too.
// Prints one row, name \x1f want \x1f got.
import './isolated.mjs';
import { RELOAD_WHY } from '../../lib/ghosts.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const said = (W, k) => typeof W[k] === 'string' && W[k].trim() !== '' && W[k] !== k;
const got = !Array.isArray(RELOAD_WHY) || !RELOAD_WHY.length ? 'no RELOAD_WHY in lib/ghosts.mjs'
  : RELOAD_WHY.flatMap(w => [['en', en], ['es', es]].filter(([, W]) => !said(W, `ghosts.reload.${w}`)).map(([l]) => `${l}: ghosts.reload.${w}`));
console.log(['every reason a ghost restarts for (lib/ghosts.mjs RELOAD_WHY) has its words in English and in Spanish',
  JSON.stringify([]), JSON.stringify(got)].join('\x1f'));
