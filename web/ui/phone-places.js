// Names for these shared routes. Both apps can compose screenPlace with their own place().
import { t } from './i18n.js';
import { WAITS } from './ghost-waits.js';
const keys = {
  '/ghosts': 'phone.nav.ghosts',
  '/automations': 'phone.nav.automations',
  '/reviews': 'phone.reviews',
  '/stack-picker': 'phone.stackPlace',
  '/stack': 'phone.stackPlace',
  '/queue': 'phone.queue',
  '/status': 'state.title',
  '/held': 'phone.held',
  '/search': 'phone.search',
  '/sign-ins': 'phone.signIns',
};
// Getters keep an existing map in sync with language changes.
export const SCREEN_PLACES = Object.freeze(Object.defineProperties({}, Object.fromEntries(
  Object.entries(keys).map(([route, key]) => [route, { enumerable: true, get: () => t(key) }]),
)));
export function screenPlace(route) {
  const parts = String(route || '').replace(/^#?\/?/, '').split(/[/?#]/);
  // What the ghosts wait for is a page of its own under Ghosts (ghosts.jsx GhostWaits).
  if (parts[0] === 'ghosts' && parts[1] === WAITS) return t('ghosts.waits.title');
  const root = '/' + parts[0];
  return Object.hasOwn(SCREEN_PLACES, root) ? SCREEN_PLACES[root] : null;
}
