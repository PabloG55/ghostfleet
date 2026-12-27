// web/ui/mode.jsx — which app a person uses: Ghostfleet (everything) or Ghosts (only their ghosts).
//
// Asked once, right after the gate (gate.jsx: the phone's passkey lock, the team's sign-in), as a
// card in the gate's own style, and never again: the answer is the SERVER's to keep (fleet-serve
// /api/ui-mode for the owner of a machine, the team server's per-account `uiMode`), so a reload,
// another browser and the phone all open on the same app. Settings changes it (views.jsx).
//
// One read per sign-in, shared: the app's frame and the Settings row read the same answer, and a
// change in Settings re-draws the frame at once. The app resets it when it unmounts (a lock, a
// sign-out), so the next person to sign in on this page is asked about their own.
//
// Only where Ghosts exist at all: an adapter without `ghosts` (a team member who is not an admin,
// a server older than the feature) has no choice to make, and is Ghostfleet. An adapter whose
// server has only one app to offer says which in `fixedMode` (a team server in spaces mode is
// Ghosts and nothing else): that is the app, with nothing to ask and nothing to switch.
import { useState, useEffect } from 'preact/hooks';
import { Gate, LangToggle } from './gate.jsx';
import { Ship } from './fleet.jsx';
import { LateGate, later } from './late.jsx';
import { t } from './i18n.js';

export const MODES = ['ghostfleet', 'ghosts'];
export const offersMode = (fleet) => !fleet.fixedMode && typeof fleet.uiMode === 'function' && typeof fleet.setUiMode === 'function' && typeof fleet.ghosts === 'function';

// state: 'idle' (not read yet) | 'loading' | 'ready'. mode: null until chosen. `late`: not read yet, and the page says so.
let cur = { state: 'idle', mode: null };
const subs = new Set();
const emit = (next) => { cur = next; for (const f of subs) f(cur); };

// A READ THAT IS NEVER ANSWERED IS SAID, AND OPENS NOTHING. Until this read is in there is no app to draw,
// and it has no time limit: a computer asleep or far away left the page empty, with no word, for as long as
// the request hung. So after a few seconds the card says the computer isn't answering (late.jsx).
//   The read goes on under it, and the first answer to come opens the app, whichever read it was of. Nothing
// but an answer does: somebody who chose Ghosts must not be shown the fleet on a guess. A read that ends with
// no answer once that is said is asked again by itself, so the app still opens when the computer is back.
//   `of` is whose reading it is: an answer to somebody who has signed out decides nothing for the next one.
let whose = 0;

async function ask(fleet, of, again) {
  const open = () => of === whose && cur.state === 'loading';
  if (!open()) return;
  try {
    // { mode, ask }: a stored choice wins; with none, only a server that asks gets the chooser, and
    // anything else (an older daemon, a stub) is the whole app, as it was before there was a choice.
    const r = await fleet.uiMode();
    if (!open()) return;
    const m = r && typeof r === 'object' ? r.mode : r;
    emit({ state: 'ready', mode: MODES.includes(m) ? m : r && r.ask === true ? null : 'ghostfleet' });
  } catch (e) {
    if (!open()) return;
    if (cur.late && !e?.status) { if (again) later(() => ask(fleet, of, true)); return; }
    // A read that fails before that is not a choice: the full app, with no chooser in the way, and
    // the next sign-in asks the server again.
    emit({ state: 'ready', mode: 'ghostfleet', unread: true });
  }
}

function load(fleet) {
  const of = whose;
  emit({ state: 'loading', mode: null, late: cur.late });
  if (MODES.includes(fleet.fixedMode)) return emit({ state: 'ready', mode: fleet.fixedMode });
  if (!offersMode(fleet)) return emit({ state: 'ready', mode: 'ghostfleet' });
  later(() => { if (of === whose && cur.state === 'loading') emit({ ...cur, late: true }); });
  ask(fleet, of, true);
}

export const askModeAgain = (fleet) => ask(fleet, whose, false);
export const ModeLate = ({ name, sub, fleet }) => <LateGate name={name} sub={sub} ask={() => askModeAgain(fleet)} />;

// ONE CARD FOR TWO READS. An app whose sign-in was late too has the card up already (web/src/phone.jsx): it says so
// here before it draws the app, draws that same card on while this read is late, and gives FleetApp `late={false}`.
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
  if (!MODES.includes(mode)) throw new Error(`unknown mode '${mode}'`);
  await fleet.setUiMode(mode);
  emit({ state: 'ready', mode });
}

export { skipsChooser, awaitsProjects } from './mode-skip.js';

export function resetUiMode() { whose++; cur = { state: 'idle', mode: null }; }

// The card. Two true peers (data-hick="equal"): neither is the default, so neither is drawn as
// the primary; each says what the person will see, in a sentence, beside a picture of it.
export function ModeChooser({ name, sub, fleet }) {
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState('');
  const pick = async (m) => {
    setBusy(m); setErr('');
    try { await chooseMode(fleet, m); }
    catch (e) { setErr(e.message || String(e)); setBusy(null); }
  };
  return (
    <Gate name={name} sub={sub} top={<LangToggle />}>
      <div class="mode-pick">
        <h1>{t('mode.title')}</h1>
        <div class="mode-opts" role="group" aria-label={t('mode.title')} data-hick="equal">
          <button type="button" class="mode-opt" onClick={() => pick('ghostfleet')} disabled={!!busy} aria-busy={busy === 'ghostfleet' ? 'true' : undefined}>
            <span class="mode-pic" aria-hidden="true"><Ship state="work" size={30} /><Ship state="wait" size={30} /><Ship state="done" size={30} /></span>
            <b>{t('mode.ghostfleet')}</b>
            <span class="muted">{t('mode.ghostfleetBody')}</span>
          </button>
          <button type="button" class="mode-opt" onClick={() => pick('ghosts')} disabled={!!busy} aria-busy={busy === 'ghosts' ? 'true' : undefined}>
            <span class="mode-pic" aria-hidden="true"><Ship state="done" size={30} hull="teal" /><Ship state="work" size={30} hull="yellow" /><Ship state="idle" size={30} hull="red" /></span>
            <b>{t('mode.ghosts')}</b>
            <span class="muted">{t('mode.ghostsBody')}</span>
          </button>
        </div>
        {err ? <p class="err" role="alert">{err}</p> : <p class="muted small">{t('mode.later')}</p>}
      </div>
    </Gate>
  );
}
