// web/src/lock.jsx — the phone's door: a passkey, on web/ui's gate card (the team app's sign-in is
// the same card). Everything below is the old lock screen's rules, kept because each one was paid
// for on a real phone:
//
//   NO ACTION UNTIL THE PROBE ANSWERS. "Register a passkey" means one thing against a server and
//   another against fixtures, and the fixture bypass must never be offered on a page that turns
//   out to be served BY the daemon — which is exactly the window a probe is open for. An origin
//   somebody chose waits too: until it has answered, nobody knows whether this page is on that
//   computer itself, where no passkey is asked for. `late`: it has not for a few seconds, and the
//   card says so, with Try again (`ask`).
//   THE UNLOCK TAP IS SYNCHRONOUS. passkey.js open() has to reach navigator.credentials.get()
//   inside the tap, so nothing awaits before it; the challenge it signs is fetched ahead (prepare).
//   ONE AUTOMATIC ATTEMPT per open or resume (passkey.js autoUnlock), silent when WebKit wants a
//   tap — the button is the answer to that.
//   WHAT WENT WRONG STAYS ON THE CARD until the next tap: a refusal said only in a toast looked
//   exactly like a dead button.
//   AGAINST A SERVER, REGISTERING IS ENROLLING: the server refuses a passkey no enrolment window
//   authorised, so the card has the field for the one-time code the Mac printed.
//   A SCANNED CODE (scan.js) fills that field and goes straight to the passkey. The server is
//   asked about it first, so one that expired or was used says which, before Face ID. A browser
//   that wants a tap for a new passkey gets the button, with the code already in.
import { useState, useEffect } from 'preact/hooks';
import * as api from '../api.js';
import * as pk from '../passkey.js';
import { Gate, LangToggle } from '../ui/gate.jsx';
import { Late } from '../ui/late.jsx';
import { Btn } from '../ui/ui.jsx';
import { Connection } from '../ui/views.jsx';
import { devKind } from './adapter.js';
import { t } from '../ui/i18n.js';
import { scannedCode, spendScan, dropScan, onScan } from './scan.js';

export function Lock({ onIn, connection, late, ask }) {
  const [, bump] = useState(0);
  const redraw = () => bump(n => n + 1);
  const [err, setErr] = useState('');
  const [code, setCode] = useState('');
  const [window_, setWindow] = useState(null);     // the server's enrolment window, asked before Face ID
  const [where, setWhere] = useState(false);
  const [scan, setScan] = useState('');            // '' | checking | creating | tap | used | expired | wrong | closed
  const r = api.resolution();
  const probing = !api.known() || api.localTrusted();      // the computer itself: the app is on its way, with nothing to press
  const server = r.mode === 'server' && !probing;

  // The button says what the passkey is doing, however that began: the app's own attempt can be up
  // before this card is drawn, and closed long after. One that ended before this listened is caught
  // by the redraw below it.
  useEffect(() => {
    const off = pk.onUnlocking(redraw);
    api.found().then(redraw);
    return off;
  }, []);
  // The challenge the tap will sign, fetched NOW so the tap has nothing to wait for. Once per
  // failure: a failed fetch is shown and the next tap asks again.
  useEffect(() => {
    if (probing || api.localTrusted() || !pk.available() || !pk.registered()) return;
    if (!pk.prepared() && !pk.preparing() && !pk.prepareError()) pk.prepare().then(redraw, (e) => setErr(pk.describe(e)));
  });
  // Asked before anything is typed: a closed window is knowable in advance, and finding out
  // afterwards means biometrics spent on a refusal.
  useEffect(() => {
    if (!server || api.localTrusted() || !pk.available() || pk.registered()) return;
    pk.enrolmentState().then(setWindow, (e) => setWindow({ error: String((e && e.message) || e) }));
  }, [server]);

  // Why the server will not take a scanned or typed code, as a state of the card. The code is
  // dropped: it cannot work again, and the field is left empty for the new one.
  const refused = (e) => {
    const why = e && e.json && e.json.reason;
    if (!why) return false;
    dropScan(); setCode(''); setScan(why);
    return true;
  };
  const pair = async (c) => {
    setErr(''); setCode(c); setScan('checking');
    try { await api.checkEnrolCode(c); }
    catch (e) { if (!refused(e)) { setScan('tap'); setErr(String((e && e.message) || e)); } return; }
    setScan('creating');
    try { await pk.register(c); dropScan(); onIn('enrol'); }
    catch (e) {
      if (refused(e)) return;
      setScan('tap');
      // NotAllowedError is a browser wanting a tap (or a sheet dismissed): the button is the
      // answer, and the line above it already says so.
      if (!e || e.name !== 'NotAllowedError') setErr(String((e && e.message) || e));
    }
  };
  const [scans, setScans] = useState(0);
  useEffect(() => onScan(() => setScans(n => n + 1)), []);
  useEffect(() => {
    if (!server || api.localTrusted() || !pk.available() || !scannedCode()) return;
    // A phone that already has a passkey unlocks as usual, and is offered the scan below.
    if (pk.registered()) return;
    if (spendScan()) pair(scannedCode());
    else if (!scan) { setCode(scannedCode()); setScan('tap'); }
  }, [server, scans]);
  const dead = scan === 'used' || scan === 'expired' || scan === 'wrong' || scan === 'closed';
  const busy = scan === 'checking' || scan === 'creating';

  const unlock = () => {
    if (pk.unlocking()) return;
    setErr('');
    pk.open().then(() => onIn('passkey'), (e) => setErr(pk.describe(e)));
  };
  const enrol = async () => {
    setErr('');
    try { await pk.register(server ? code : ''); dropScan(); onIn('enrol'); }
    catch (e) { if (!(scan && refused(e))) setErr(String((e && e.message) || e)); }
  };
  const dev = pk.device(), kind = devKind();
  // The line under the name says where this app is talking to, and nothing else: whichever way
  // that was settled (probed, set, demo data), the how of it is not the person's to read here.
  const origin = r.base || (/^https?:$/.test(location.protocol) ? location.origin : '');
  // Inside the relay's frame there is one machine, chosen on the page around this one, and its
  // address is a local one the person has never seen. The card names the machine and offers no
  // other server to ask for: the card in the frame answered "Which server?" with a field that
  // could only point at something this frame would refuse.
  const framed = api.bridged();

  return (
    <Gate name="ghostfleet" sub={t('lock.tagline')} top={<LangToggle />}>
      <div class="gate-notes">
        {framed ? <p class="muted small gate-origin" data-machine>{api.bridgeMachine().name}</p>
          : origin ? <p class="muted small gate-origin">{origin}</p> : null}
        {!probing && !pk.available() ? <p class="warn">{t('lock.unavailable', { why: pk.unavailableReason() })}</p> : null}
        {r.mode === 'fixtures' ? <p class="warn small">{t('lock.fixturesGate')}</p> : null}
      </div>
      {probing ? late ? <Late ask={ask} /> : null : (
        <div class="stack">
          {pk.available() && !pk.registered() && server ? <>
            {dead ? <p class="warn" role="alert">{t(`lock.scan.${scan}`)} {t('lock.scan.again')}</p>
              : scan ? <p class="ok" role="status">{t(`lock.scan.${scan}`)}</p> : null}
            {scan ? null : <p class={window_?.open ? 'ok' : 'muted'}>
              {window_ == null ? t('lock.asking', { where: api.modeLabel() })
                : window_.error ? t('lock.askFailed', { why: window_.error })
                : window_.open ? t('lock.windowOpen', { client: window_.client }) : t('lock.windowClosed', { how: t(`dev.${kind}.enrol`) })}
            </p>}
            <label class="field"><span>{t('lock.code')}</span>
              <input value={code} placeholder="GP7CX-ZRDR5" autocapitalize="characters" autocomplete="one-time-code"
                     onInput={(e) => setCode(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code) enrol(); }} /></label>
            <Btn kind="primary" disabled={!code || busy} onClick={enrol}>{t(`dev.${kind}.enrolBtn`)}</Btn>
          </> : null}
          {pk.available() && !pk.registered() && !server ? <Btn kind="primary" onClick={enrol}>{t('lock.register')}</Btn> : null}
          {pk.available() && pk.registered()
            ? <Btn kind="primary" disabled={pk.unlocking()} onClick={unlock}>{pk.unlocking() ? t('lock.unlocking') : t('lock.unlock', { sensor: dev.sensor })}</Btn>
            : null}
          {pk.available() && pk.registered() && server && scannedCode() ? <>
            <p class="muted small">{t('lock.scan.have')}</p>
            <Btn kind="ghost" disabled={busy} onClick={() => pair(scannedCode())}>{t('lock.scan.pairAgain')}</Btn>
          </> : null}
          {pk.registered() && dead ? <p class="warn" role="alert">{t(`lock.scan.${scan}`)} {t('lock.scan.again')}</p> : null}
          {pk.bypassAllowed() ? <Btn kind="ghost" onClick={() => { pk.bypass(); onIn('bypass'); }}>{t('lock.bypass')}</Btn> : null}
          {r.mode === 'fixtures' && r.source === 'probe'
            ? <Btn kind="ghost" onClick={async () => { await connection.choose('auto'); redraw(); }}>{t('lock.lookAgain')}</Btn> : null}
        </div>
      )}
      {err ? <p class="err" role="alert">{err}</p> : null}
      {framed ? null : <button type="button" class="link-btn" aria-expanded={where} onClick={() => setWhere(!where)}>{t('lock.where')}</button>}
      {!framed && where ? <Connection part={connection} onChange={redraw} /> : null}
    </Gate>
  );
}
