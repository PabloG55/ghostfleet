// web/ui/mode.jsx — which app a person uses: Ghosts (only their ghosts) or Ghostfleet (everything).
//
// Nobody is asked. Without a choice the app opens in the default (lib/ui-mode.mjs: Ghosts), and the
// two ways to the other one are a row at the foot of the ghosts' menu (ToFleet, below) and the
// switch in Settings (views.jsx). A choice is the SERVER's to keep (fleet-serve /api/ui-mode for
// the owner of a machine, the team server's per-account `uiMode`), so a reload, another browser
// and the phone all open on the same app.
//
// One read per sign-in, shared: the app's frame and the Settings row read the same answer, and a
// change in Settings re-draws the frame at once. The app resets it when it unmounts (a lock, a
// sign-out), so the next person to sign in on this page gets their own.
//
// Only where Ghosts exist at all: an adapter without `ghosts` (a team member who is not an admin,
// a server older than the feature) has no choice to make, and is Ghostfleet. An adapter whose
// server has only one app to offer says which in `fixedMode` (a team server in spaces mode is
// Ghosts and nothing else): that is the app, with nothing to read and nothing to switch.
import { useState, useEffect } from 'preact/hooks';
import { MODES, knownMode, modeOf } from '../../lib/ui-mode.mjs';
import { useFleet } from './adapter.jsx';
import { toast } from './ui.jsx';
import { Icon } from './icon.jsx';
import { later } from './late.jsx';
import { t } from './i18n.js';

export { MODES };
export const offersMode = (fleet) => !fleet.fixedMode && typeof fleet.uiMode === 'function' && typeof fleet.setUiMode === 'function' && typeof fleet.ghosts === 'function';

// state: 'idle' (not read yet) | 'loading' | 'ready'. `guess`: drawn before the server has said. `late`: the sign-in
// before it was late, and its card is still up (modeLateAlready).
let cur = { state: 'idle', mode: null };
const subs = new Set();
const emit = (next) => { cur = next; for (const f of subs) f(cur); };

// WHAT THIS BROWSER SHOWED LAST, for the machine or the account the adapter names (`uiModeFor`): what is drawn when the
// server does not say. A browser that keeps nothing, and an adapter that names nobody, have none.
const lastKey = (fleet) => { const who = fleet.uiModeFor?.(); return who ? `gf.uiMode.last:${who}` : ''; };
const lastSeen = (fleet) => { try { const k = lastKey(fleet); return k ? localStorage.getItem(k) : null; } catch { return null; } };
const keepLast = (fleet, mode) => { try { const k = lastKey(fleet); if (k) localStorage.setItem(k, mode); } catch {} };

// A READ THAT FAILS OR IS NEVER ANSWERED DOES NOT HOLD THE APP BACK, and it has no time limit of its own: a computer
// asleep or far away left the page empty for as long as the request hung. The app opens as it was seen last here, else
// in Ghosts (lib/ui-mode.mjs modeOf), and the server is asked again until it says; that answer is then the app, whichever
// read it was of. At most two are out at once: the one that hangs, and the one asked after it.
//   `of` is whose reading it is: an answer to somebody who has signed out decides nothing. Nor does one that comes in when
// the app is no guess any more: the server has said, or the person has switched, since it was asked.
let whose = 0;

async function ask(fleet, of, again) {
  const open = () => of === whose && (cur.state === 'loading' || cur.guess);
  if (!open()) return;
  let read;
  try { read = { said: await fleet.uiMode() }; } catch (e) { read = { status: e?.status }; }
  if (!open()) return;
  const v = modeOf({ ...read, last: lastSeen(fleet) });
  if (!v.guess) { keepLast(fleet, v.mode); emit({ state: 'ready', mode: v.mode }); return; }
  const first = cur.state === 'loading';
  if (first) emit({ state: 'ready', ...v });
  if (first || again) later(() => ask(fleet, of, true));
}

function load(fleet) {
  const of = whose;
  emit({ state: 'loading', mode: null, late: cur.late });
  if (knownMode(fleet.fixedMode)) return emit({ state: 'ready', mode: fleet.fixedMode });
  if (!offersMode(fleet)) return emit({ state: 'ready', mode: 'ghostfleet' });
  later(() => {
    if (of !== whose || cur.state !== 'loading') return;
    emit({ state: 'ready', ...modeOf({ last: lastSeen(fleet) }) });
    ask(fleet, of, true);
  });
  ask(fleet, of, false);
}

// ONE CARD FOR TWO READS. An app whose sign-in was late has the card up that says so (web/src/phone.jsx, late.jsx). It
// says that here before it draws the app, and keeps that same card up until there is an app to draw.
export const askModeAgain = (fleet) => ask(fleet, whose, false);
export function modeLateAlready() { cur = { ...cur, late: true }; }
export function useModeLate() {
  const [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw(n => n + 1); subs.add(f); return () => subs.delete(f); }, []);
  return cur.state !== 'ready' && !!cur.late;
}

export function useUiMode(fleet) {
  const [v, setV] = useState(cur);
  useEffect(() => {
    subs.add(setV);
    if (cur.state === 'idle') load(fleet); else setV(cur);
    return () => { subs.delete(setV); };
  }, []);
  return v;
}

export async function chooseMode(fleet, mode) {
  if (!knownMode(mode)) throw new Error(`unknown mode '${mode}'`);
  await fleet.setUiMode(mode);
  keepLast(fleet, mode);
  emit({ state: 'ready', mode });
}

export function resetUiMode() { whose++; cur = { state: 'idle', mode: null }; }

// THE WAY TO THE REST, at the foot of the ghosts' menu (the roster, and the phone's drawer): whoever has projects sees
// that they are here too, and one press goes there and says where the way back is. It is the choice Settings makes, made
// from here, so it is kept like that one. FleetApp draws it only for somebody who has projects.
export function ToFleet({ cls = '', close }) {
  const fleet = useFleet();
  const [busy, setBusy] = useState(false);
  const press = async () => {
    if (busy) return;
    setBusy(true);
    try { await chooseMode(fleet, 'ghostfleet'); }
    catch (e) { toast(e.message || String(e), 'bad'); setBusy(false); return; }
    close?.();
    fleet.go('/');
    toast(t('mode.wayBack'), '', 'gear', 7000);
  };
  return (
    <button type="button" class={`${cls} to-fleet`} onClick={press} aria-busy={busy ? 'true' : undefined}>
      <Icon name="map" /><span class="grow ellipsis">{t('mode.toFleet')}</span><Icon name="chevron" /></button>
  );
}
