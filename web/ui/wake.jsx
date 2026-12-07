import { useState, useRef } from 'preact/hooks';
import { Modal, Btn } from './ui.jsx';
import { useFleet } from './adapter.jsx';
import { t } from './i18n.js';

// AN ASLEEP SESSION WAKES BEFORE IT OPENS, as its pill promises ("one click wakes it") and as the
// desk's grid does it (bin/ghostfleet: ⏎ on an asleep card is fleet-hibernate --wake, then the
// attach). The old phone client did the same, and the shared screens that replaced it opened the
// asleep session's page and stopped there: a tap that changed nothing, on a session that stayed
// asleep, with the one wake left an unnamed sun in the header. So every place a person taps a
// session to go to it — a card, a row of the tree, a boat on the board — goes through here when
// that session is asleep, and the page opens only once the wake has answered yes.
//
// A WAKE THAT FAILS SAYS WHY, in a sheet: a bottom sheet on a phone and a dialog at a desk (Modal
// `sheet`), never a toast that is gone in seven seconds and never a card in the page. What it says
// is what fleet-hibernate printed (fleet-serve strips its "FAILED —" prefix): which way the agent
// died and its last lines, and that it is still asleep, so trying again is safe.
//   The same sheet takes a send that could not wake its session (fleet-send: "asleep and did not
// wake"), because that is the same failure reached by another verb, and the person needs the same
// answer: it is asleep, here is why, try the wake again.
export const ASLEEP_FAILED = /asleep and did not wake/;

// `wake(project, name, then)` → true once it is up (and `then` has run), false when it is not; a
// second tap while one is out is ignored, since fleet-hibernate would only wait on the first.
// `fail(project, name, why, then)` opens the sheet for a failure some other verb met.
//   fleet.act is called with nothing awaited before it: on a phone the passkey ceremony behind a
// write keeps the tap's activation only if the call is made in the tap's own turn (adapter.js).
//
// `start(project, name, then)` is the same tap on a lead that is not there at all. The sea draws a
// project with no lead session as one whose lead is asleep (sea.jsx fleetsOf), so a tap on that
// lead has to bring it up, and it does it with the start the project page's "Start the lead" makes:
// fleet.lead (adapter.jsx), which the phone runs by the project's NAME (web/src/lead.js), the one
// form a paired machine accepts. fleet.lead is called the way the wake is, in the tap's own turn;
// the verb it ends in comes after two fresh reads, as it does from the project page, and is not one
// that asks for a passkey (adapter.js PASSKEY), so no ceremony waits on the tap's activation. If it
// ever joins that set, this tap and the project page's button need the same change.
// `then` gets the answer, which names the lead it brought up. The person was shown an asleep lead,
// so a start that fails says why in the wake's own sheet, and the sheet's "Try again" starts it
// again: a retry that woke instead would ask fleet-hibernate for a session that was never there.
export function useWake() {
  const fleet = useFleet();
  const [waking, setWaking] = useState(null);
  const [failed, setFailed] = useState(null);
  const out = useRef(null);
  // `call` is made before anything here awaits: an async function runs to its first await in the
  // caller's turn, and the first await here is on what `call` returned.
  const run = async (project, name, call, then) => {
    if (out.current) return false;
    const key = `${project}\0${name}`;
    out.current = key; setWaking(key);
    try {
      const r = await call();
      out.current = null; setWaking(null);
      then?.(r);
      return true;
    } catch (e) {
      out.current = null; setWaking(null);
      setFailed({ project, name, why: e.message, then, call });
      return false;
    }
  };
  const wakeCall = (project, name) => () => fleet.act('fleet_wake', { project, session: name });
  const wake = (project, name, then) => run(project, name, wakeCall(project, name), then);
  const start = (project, name, then) => run(project, name, () => fleet.lead(project), then);
  const fail = (project, name, why, then) => setFailed({ project, name, why, then, call: wakeCall(project, name) });
  const sheet = failed ? (
    <WakeFailed name={failed.name} why={failed.why} onClose={() => setFailed(null)}
                onRetry={() => { const f = failed; setFailed(null); run(f.project, f.name, f.call, f.then); }} />
  ) : null;
  return { wake, start, fail, sheet, waking: (project, name) => waking === `${project}\0${name}` };
}

export function WakeFailed({ name, why, onClose, onRetry }) {
  return (
    <Modal sheet title={t('wake.failedTitle', { name })} onClose={onClose}>
      <div class="modal-body wake-failed">
        <p>{t('wake.failedBody')}</p>
        <pre class="wake-why">{why || t('wake.noWhy')}</pre>
      </div>
      <footer>
        <Btn onClick={onClose}>{t('common.close')}</Btn>
        <Btn kind="primary" icon="sun" onClick={onRetry}>{t('wake.again')}</Btn>
      </footer>
    </Modal>
  );
}
