// web/ui/passkey-setup.jsx — a passkey for this computer's own app, made in a sheet.
//
// The owner's switches that hand a ghost more than a session (Use this computer, Use the screen,
// Use a browser, this Mac's Messages) take a passkey touched now, which local trust never stands in
// for (lib/ghosts.mjs PASSKEY_ON). A person at their own computer with none was left with a toast
// that sent them to their phone. Now the switch's refusal opens this sheet instead
// (web/src/adapter-extras.js turns that 428 into `needs: 'passkey-setup'`), the sheet makes the
// passkey, and its last button asks the switch again, which then asks for the passkey it just made:
// a second touch, for the switch's own purpose, through the switch's own path.
//
// THE ROUND TRIPS HAPPEN WHEN IT OPENS, NOT IN THE TAP. A browser refuses to show the passkey prompt
// once a round trip has spent the tap (web/passkey.js enrolNow), so opening the sheet asks fleet-serve
// for the one-use code and a challenge (part.prepare), and the button only calls create(). The code
// stays in the page; nobody types it.
//
// A SHEET, like the update's and Connect a phone's, and it keeps one size in every state: every
// sentence it can say is laid in the same cell, invisible, so the one it says takes the room of the
// longest and nothing moves as the state changes.
//
// ONLY THE FIRST PASSKEY IS MADE HERE ON LOCAL TRUST (fleet-serve windowGate). Once one is set up
// on any device, this computer's app alone opens no window (`elsewhere`): any program on it could
// make one the same way, and then touch it for every switch. The sheet says so and where the switch
// can be turned on instead, as its whole answer, since nothing here can change it. And a window is
// never opened in a phone's place (`phoneOpen`, the server's 409): one being connected keeps its
// code, and the sheet asks for the other to be finished first.
import { useState, useEffect, useRef } from 'preact/hooks';
import { Btn, Modal } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { useFleet } from './adapter.jsx';

// Each switch's own name, as its row says it.
const WHAT = { computer: 'ghosts.computer', skip: 'ghosts.skip', screen: 'ghosts.screen', browser: 'ghosts.browser', 'sms-mac': 'ghosts.sms.macSwitch' };
// A key for texts is made, not turned on (fleet-serve gateWindow, 'sms-token'): its own sentences
// where a switch's say "turn on {what}", and its own last button.
const KEY = { body: 'passkeySetup.key.body', elsewhere: 'passkeySetup.key.elsewhere', unsupported: 'passkeySetup.key.unsupported',
  done: 'passkeySetup.key.done', turnOn: 'passkeySetup.key.again' };
// And one of the three asked before a press on the screen is turned OFF, not on (lib/ghosts.mjs
// screenLoosened), so its sentences say that.
const OFF = { body: 'passkeySetup.off.body', elsewhere: 'passkeySetup.off.elsewhere', unsupported: 'passkeySetup.off.unsupported',
  done: 'passkeySetup.off.done', turnOn: 'passkeySetup.off.again' };
const word = (verb, k, dflt) => (verb === 'sms-token' ? KEY : verb === 'guard' ? OFF : {})[k] || dflt;
// What the line under the words says in each state, and its mark. `ready` says nothing.
const SAID = { getting: 'passkeySetup.getting', waiting: 'passkeySetup.waiting', cancelled: 'passkeySetup.cancelled',
  failed: 'passkeySetup.failed', unsupported: 'passkeySetup.unsupported', done: 'passkeySetup.done', phoneOpen: 'passkeySetup.phoneOpen' };
const MARK = { getting: 'hourglass', waiting: 'hourglass', failed: 'warning', unsupported: 'warning', done: 'check', phoneOpen: 'warning' };
// The server's refusal to open a window, as a state of the sheet.
const refusal = (e) => (e && e.why === 'phone-open' ? 'phoneOpen' : e && e.why === 'enrolled' ? 'elsewhere' : '');

// The screen's half: `take(error, retry)` opens the sheet for a switch's refusal and says whether it
// did, so the caller toasts only what it did not take; `sheet` goes in the screen's `over` slot.
export function usePasskeySetup() {
  const fleet = useFleet();
  const [open, setOpen] = useState(null);                 // { verb, retry }
  const take = (x, retry) => {
    if (!x || x.needs !== 'passkey-setup' || !fleet.passkeySetup) return false;
    setOpen({ verb: x.verb, retry });
    return true;
  };
  const sheet = open ? (
    <PasskeySetup key="passkey-setup" part={fleet.passkeySetup} verb={open.verb}
                  onTurnOn={() => { const again = open.retry; setOpen(null); again(); }}
                  onClose={() => setOpen(null)} />
  ) : null;
  return { sheet, take };
}

export function PasskeySetup({ part, verb, onTurnOn, onClose }) {
  const [st, setSt] = useState('getting');
  const [armed, setArmed] = useState(false);              // a code and a challenge are in hand
  const [arming, setArming] = useState(false);            // ...being asked for: the button waits for them
  const now = useRef(st);
  now.current = st;
  const live = useRef(true);
  const arm = () => {
    setArming(true);
    return part.prepare().then(
      () => { if (!live.current) return; setArmed(true); setArming(false); if (now.current === 'getting') setSt('ready'); },
      (e) => { if (!live.current) return; setArmed(false); setArming(false); if (now.current !== 'done') setSt(refusal(e) || 'failed'); });
  };
  useEffect(() => {
    live.current = true;
    part.able().then((ok) => { if (!live.current) return; if (ok) arm(); else setSt('unsupported'); }, () => live.current && setSt('unsupported'));
    // A challenge lasts two minutes and the code fifteen: a sheet left open asks again before either
    // runs out, so the tap that comes later still finds one in hand.
    const keep = setInterval(() => {
      if ((now.current === 'ready' || now.current === 'cancelled' || now.current === 'failed') && !part.ready()) { setArmed(false); arm(); }
    }, 5000);
    return () => { live.current = false; clearInterval(keep); };
  }, []);
  // create() is called here, inside the tap, with nothing awaited before it.
  const make = () => {
    if (st === 'waiting') return;
    let made;
    try { made = part.make(); } catch (e) { made = Promise.reject(e); }
    setSt('waiting'); setArmed(false);
    made.then(() => { if (live.current) setSt('done'); }, (e) => {
      if (!live.current) return;
      const name = e && e.name;
      // Closed by the person: the sheet stays, says so, and is ready for another tap.
      if (name === 'NotAllowedError' || name === 'AbortError') setSt('cancelled');
      else if (name === 'NotReady') setSt('getting');
      else setSt('failed');
      arm();
    });
  };
  // With nothing in hand (the round trips failed) the button asks for them again, and the next tap
  // makes the passkey.
  const go = () => { if (armed) make(); else if (!arming && st !== 'waiting') { setSt('getting'); arm(); } };
  const what = t(WHAT[verb] || 'ghosts.computer');
  const said = (k) => (k ? t(word(verb, k, SAID[k]), { what }) : '');
  const bad = st === 'failed' || st === 'unsupported' || st === 'phoneOpen';
  const end = st === 'done' || st === 'unsupported' || st === 'elsewhere';
  const nothing = st === 'unsupported' || st === 'elsewhere';     // nothing to make here: Close leads
  const busy = st === 'getting' || st === 'waiting' || arming;
  // Elsewhere is a dead end that says it all in the sentence above: the line under it says nothing
  // more, so it keeps no room (the room for its longest sentence was a blank above Close), and it
  // stays mounted, out of the flow, for a screen reader.
  const quiet = st === 'elsewhere';
  return (
    <Modal title={t(st === 'elsewhere' ? 'passkeySetup.elsewhereTitle' : 'passkeySetup.title')} onClose={onClose} sheet>
      <div class="modal-body passkey-setup">
        <p>{t(st === 'elsewhere' ? word(verb, 'elsewhere', 'passkeySetup.elsewhere') : word(verb, 'body', 'passkeySetup.body'), { what })}</p>
        <div class={`passkey-said${quiet ? ' quiet' : ''}`}>
          {quiet ? null : Object.keys(SAID).map(k => <p key={k} class="passkey-room" aria-hidden="true"><Icon name="check" /><span>{said(k)}</span></p>)}
          <p class={`passkey-now${bad ? ' err' : ''}`} data-state={st} role={bad ? 'alert' : 'status'}>
            {MARK[st] ? <Icon name={MARK[st]} /> : null}<span>{said(SAID[st] ? st : '')}</span>
          </p>
        </div>
        <footer>
          {/* Nothing to make here: Close is all there is, so it is the primary. */}
          <Btn kind={nothing ? 'primary' : ''} onClick={onClose}>{t(end ? 'common.close' : 'common.cancel')}</Btn>
          {nothing ? null
            : st === 'done' ? <Btn kind="primary" onClick={onTurnOn}>{t(word(verb, 'turnOn', 'passkeySetup.turnOn'))}</Btn>
            : <Btn kind="primary" disabled={busy} aria-busy={busy ? 'true' : undefined} onClick={go}>
                {t(st === 'failed' || st === 'phoneOpen' ? 'passkeySetup.retry' : 'passkeySetup.make')}</Btn>}
        </footer>
      </div>
    </Modal>
  );
}
