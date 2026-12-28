// web/ui/phonepair.jsx — "Connect a phone": the QR a phone's camera opens, the one-use code under
// it for typing, and how long both are good for. The app hands this part to the computer's own app
// and to a device with a passkey here (web/src/adapter.js); the passkey one is asked again for each
// code, and fleet-serve holds the rule whatever is drawn.
//
// A SHEET, so raising it moves nothing under it. Opening it is what asks for a code: the server
// keeps only a digest, so a code can be shown once, by the request that made it. The QR's box has
// one size in every state, so a code arriving, running out or being used moves nothing either.
//
// TWO WAYS IN, ONE SHEET. Through the tailnet the QR opens this computer's own address; through a
// relay (docs/relay.md) it opens the published client, which reaches this computer from any
// network. A computer on a relay shows that QR first and the tailnet's one tap away; one that is
// not shows the tailnet's as before, and offers to join one with the code the relay's owner handed
// out: as words under a QR that works, and as the sheet's own button when the tailnet has no way
// to this computer, which is the case for most computers outside a developer's. Which of those it
// is on is read when the section is drawn (part.relay.state), so the tap that raises the sheet
// already knows which code to ask for, and a passkey sheet that code needs is still the tap's own.
//
// AND A COMPUTER THAT JOINS OUR RELAY BY ITSELF (`self`, lib/relay/join-code.mjs RELAY_BY_ITSELF): the tap that
// shows the QR joins it, nothing is pasted, and the sheet says whose server that is and what it sees. The
// tailnet's way is a link under it where that works, and what leads when the server has no room.
import { useState, useEffect, useRef } from 'preact/hooks';
import { Btn, Modal } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';

// What a developer types for each missing reason: not words, so not translated, and shown only in
// the sheet behind "How to fix it on the computer".
const FIX_CMD = { name: 'fleet-serve init --bind … --rp-id <name>.ts.net', tls: 'tailscale cert <name>.ts.net', serve: 'tailscale serve --bg', down: '' };
const QUIET = 4;                     // light modules on every side: a scanner needs them
export function Qr({ rows, label }) {
  const n = rows.length + QUIET * 2;
  let d = '';
  rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '1') d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`; });
  // Black on white whatever the app's colours are: a camera reads ink on paper.
  return (
    <svg class="pair-qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shape-rendering="crispEdges">
      <rect width={n} height={n} fill="#fff" /><path d={d} fill="#000" />
    </svg>
  );
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const unconfirmed = (e) => !!e && (e.name === 'NotAllowedError' || e.name === 'NotReady');

// One QR and its countdown, for either way in. `first` is the answer the raising tap already asked
// for. With none the box waits for a tap of its own, because the passkey's sheet needs one: that is
// the state a device with a passkey lands in just after joining, when no tap is left to spend.
// `swap` is the other way in ({ label, go }), drawn under the code, or null when there is none.
// `itself`: the relay is ours, and joined by itself; `code` is then the way to a code somebody was given.
function Code({ way, part, first, ready, swap, itself, code, onClose }) {
  const relay = way === 'relay';
  const open = relay ? () => part.relay.open(itself) : part.open;
  const status = relay ? part.relay.status : part.status;
  const [got, setGot] = useState(null);          // the server's answer, with `until` in this clock
  const [err, setErr] = useState('');
  const [full, setFull] = useState(false);       // our server has no room for one more computer
  const [sees, setSees] = useState(false);       // what our server sees, in a sheet of its own
  // A passkey is set up here and this browser holds none (fleet-serve windowGate `enrolled`): the
  // code cannot come from here, and the sheet says where it can, with the terminal's command.
  const [enrolled, setEnrolled] = useState(null);
  const [ended, setEnded] = useState('');        // '' | 'expired' | 'used' | 'replaced'
  // The phone has scanned the code and is making its passkey. The window is spent but not yet
  // used, and the countdown running out under it must not call it expired.
  const [pending, setPending] = useState(false);
  const [idle, setIdle] = useState(!first);
  const [now, setNow] = useState(() => Date.now());
  const [fix, setFix] = useState(false);       // the developer's way to mend a missing reason, in a sheet of its own
  const busy = useRef(false);
  const ask = async (asked) => {
    if (busy.current) return;
    busy.current = true;
    // Asked before anything is drawn, so a passkey sheet is raised by the tap itself.
    const answer = asked || open();
    setIdle(false); setErr(''); setFull(false); setEnrolled(null); setGot(null); setEnded(''); setPending(false);
    try {
      const r = await answer;
      if (relay && !r.qr) throw new Error(t('pair.noQr'));
      setNow(Date.now());
      setGot({ ...r, until: Date.now() + (r.left || 0) * 1000 });
    } catch (e) {
      if (e && e.why === 'enrolled') setEnrolled({ cmd: e.cmd || '' });
      else if (itself && e && e.why === 'no_room') setFull(true);
      else if (itself && e && ITSELF_WHY[e.why]) setErr(t(ITSELF_WHY[e.why]));
      else setErr(unconfirmed(e) || (e && e.why === 'purpose') ? t('pair.unconfirmed') : String((e && e.message) || e));
    }
    busy.current = false;
  };
  useEffect(() => { if (first) ask(first); }, []);
  const live = !!got && !got.missing && !ended;
  const left = live ? Math.max(0, Math.ceil((got.until - now) / 1000)) : 0;
  useEffect(() => {
    if (!live) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    // Whether the phone has used it, or something else replaced it. A read that fails says
    // nothing about the code, so the countdown goes on.
    let on = true;
    const poll = setInterval(async () => {
      let s;
      try { s = await status(); } catch { return; }
      if (!on) return;
      if (s.window?.id === got.id) { setPending(!!s.window.pending); return; }
      setPending(false);
      setEnded(s.used === got.id ? 'used' : Date.now() >= got.until - 2000 ? 'expired' : 'replaced');
    }, 3000);
    return () => { on = false; clearInterval(tick); clearInterval(poll); };
  }, [live, got]);
  useEffect(() => { if (live && left === 0 && !pending) setEnded('expired'); }, [live, left, pending]);
  const showing = live && !pending;
  // Under our own QR the tailnet is offered where it works, and always once ours gave no code.
  const other = swap && (!swap.spare || err) ? swap : null;

  // A passkey is set up and this browser holds none (fleet-serve windowGate): the sentence says
  // where it is done instead, and the terminal's command is behind a button, as a missing reason's
  // is below, never in the sentence. The other way in is not offered here: the relay's QR, joining
  // a relay and the tailnet's code all take the same passkey, so the link could only lead to this
  // sentence again, and under it it read as the sentence's own next step.
  if (enrolled) return <>
    <p class="pair-missing" role="status">{t('pair.enrolled')}</p>
    {enrolled.cmd ? <div class="row wrap"><Btn kind="ghost" onClick={() => setFix(true)}>{t('pair.doHow')}</Btn></div> : null}
    {fix && enrolled.cmd ? <Modal title={t('pair.doHow')} onClose={() => setFix(false)} sheet>
      <div class="modal-body">
        <p class="pair-fix">{t('pair.fix.enrolled')}</p>
        <pre class="pair-cmd"><code>{enrolled.cmd}</code></pre>
      </div>
    </Modal> : null}
  </>;
  // Our server is full: there is nothing to scan here today, so the other ways are what the sheet has.
  if (full) return <>
    <p class="pair-missing" role="status">{t('pair.itself.full')}</p>
    <div class="row wrap">
      {swap ? <Btn kind="primary" onClick={swap.go}>{swap.label}</Btn> : null}
      <Btn kind="ghost" onClick={code}>{t('pair.itself.code')}</Btn>
    </div>
  </>;
  if (got?.missing) return <>
    <p class="pair-missing" role="status">{t(`pair.missing.${got.missing}`)}</p>
    {/* The commands a developer would type are behind this, never in the sentence: a person
        who has never opened a terminal reads the sentence and stops there. A sheet, so
        nothing under it moves. With no tailnet the other way in is what is left, so it is the
        button that leads. */}
    <div class="row wrap">
      {swap ? <Btn kind="primary" onClick={swap.go}>{swap.label}</Btn> : null}
      <Btn kind="ghost" onClick={() => setFix(true)}>{t('pair.fixHow')}</Btn>
    </div>
    {fix ? <Modal title={t('pair.fix.title')} onClose={() => setFix(false)} sheet>
      <div class="modal-body">
        <p class="pair-fix">{t(`pair.fix.${got.missing}`)}</p>
        {FIX_CMD[got.missing] ? <pre class="pair-cmd"><code>{FIX_CMD[got.missing]}</code></pre> : null}
      </div>
    </Modal> : null}
  </>;
  return <>
    {/* The app has to scan it itself: the camera opens the link in the browser, whose page spends the
        one use on a passkey of its own, and the app is left with none. The app does not read the
        relay's link, so there the camera is still the way. */}
    <p class="muted">{t(!relay ? 'pair.scanApp' : itself ? 'pair.itself.scan' : 'pair.scan')}</p>
    <div class="pair-box" aria-busy={!got && !err && !idle}>
      {live && pending ? <div class="pair-over" role="status"><p>{t('pair.pending')}</p></div>
        : live ? <Qr rows={got.qr} label={t('pair.qr')} />
        : ended ? <div class="pair-over" role="status">
            {ended === 'used' ? <Icon name="check" /> : null}
            <p>{t(`pair.${ended}`)}</p>
            {ended === 'used' ? <Btn kind="primary" onClick={onClose}>{t('pair.done')}</Btn>
              : <Btn kind="primary" onClick={() => ask()}>{t('pair.again')}</Btn>}
          </div>
        : err ? <div class="pair-over">
            <p class="err" role="alert">{err}</p>
            <Btn kind="primary" onClick={() => ask()}>{t('pair.retry')}</Btn>
          </div>
        : idle ? <div class="pair-over" role="status">
            {ready ? <p>{ready}</p> : null}
            <Btn kind="primary" onClick={() => ask()}>{t('pair.showQr')}</Btn>
          </div>
        : <div class="pair-over"><p class="muted">{t(part.passkey ? 'pair.confirming' : 'pair.making')}</p></div>}
    </div>
    {/* Kept in place when there is nothing to type, so the sheet keeps its height. The relay's
        link carries its code inside the QR and nowhere a person could type it, so its way has
        only the countdown here. */}
    <div class={`pair-words${showing ? '' : ' pair-gone'}`} aria-hidden={!showing}>
      {relay ? null : <code class="pair-code">{live ? got.code : 'XXXXX-XXXXX'}</code>}
      <p class="muted small pair-left">{t('pair.left', { time: mmss(left) })}</p>
      {relay ? null : <p class="muted small pair-url">{t('pair.type', { url: live ? got.url : '' })}</p>}
    </div>
    {itself && relay ? <p class="muted small pair-ours">{t('pair.itself.how')} <button type="button" class="link-btn" onClick={() => setSees(true)}>{t('pair.itself.sees')}</button></p> : null}
    {other ? <button type="button" class="link-btn" onClick={other.go}>{other.label}</button> : null}
    {sees ? <Modal title={t('pair.itself.sees')} onClose={() => setSees(false)} sheet>
      <div class="modal-body"><p class="pair-fix">{t('pair.itself.seesText')}</p></div>
    </Modal> : null}
  </>;
}

// Why our own relay gave no code (bin/fleet-serve.mjs relayJoinItself), in words.
const ITSELF_WHY = { offline: 'pair.join.err.offline', busy: 'pair.join.err.busy', refused: 'pair.itself.refused' };

// A join code is base64url JSON with a version (lib/relay/join-code.mjs). It is read here only so a
// half-copied paste is caught before the passkey is asked for, which would otherwise spend a face or
// a fingerprint on a request that cannot succeed. The daemon reads it again and is the one that
// decides.
function joinCheck(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (!s) return 'empty';
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return 'bad';
  let j;
  try { j = JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/'))); } catch { return 'bad'; }
  if (!j || typeof j !== 'object') return 'bad';
  if (j.v !== 1) return Number.isInteger(j.v) ? 'version' : 'bad';
  return [j.r, j.i, j.c].every((x) => typeof x === 'string' && x) ? '' : 'bad';
}
// The daemon's reason, put into words (bin/fleet-serve.mjs relayJoin). Each says what to do next.
// `elsewhere` is a code naming a page this computer does not open for its phones (relayPages): to
// the person, the same as a code made for another computer — ask for a new one.
// `enrolled`: a passkey is set up here and this browser holds none (fleet-serve windowGate), said
// in words, with the terminal's command behind a button of its own.
const JOIN_WHY = { empty: 'empty', bad: 'bad', version: 'version', used: 'used', refused: 'refused', offline: 'offline',
                   client: 'elsewhere', url: 'elsewhere', elsewhere: 'elsewhere', busy: 'busy', enrolled: 'enrolled' };

function Join({ part, onJoined, onEnrolled }) {
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const [cmd, setCmd] = useState('');
  const [how, setHow] = useState(false);
  const [busy, setBusy] = useState(false);
  const field = useRef(null);
  const submit = (e) => {
    e.preventDefault();
    if (busy) return;
    const bad = joinCheck(text);
    if (bad) { setWhy(bad); field.current?.focus(); return; }
    // Asked before anything is drawn, so a passkey sheet is raised by the tap itself.
    const asked = part.relay.join(text);
    setBusy(true); setWhy(''); onEnrolled(false);
    asked.then((r) => { setBusy(false); onJoined(r); }, (x) => {
      setBusy(false);
      if (x && x.why === 'joined') { onJoined(null); return; }
      // What was pasted stays, so a retry is one tap.
      setCmd(x && x.why === 'enrolled' ? x.cmd || '' : '');
      onEnrolled(!!x && x.why === 'enrolled');
      setWhy(x && x.why === 'enrolled' ? 'enrolled' : unconfirmed(x) || (x && x.needs === 'passkey') ? 'unconfirmed' : JOIN_WHY[x && x.why] || 'other');
    });
  };
  return (
    <form class="pair-join" onSubmit={submit} noValidate>
      <p class="muted">{t('pair.join.hint')}</p>
      <label class="field">
        <span>{t('pair.join.label')}</span>
        <textarea ref={field} rows={4} value={text} spellcheck={false} autocomplete="off" autocapitalize="off" autocorrect="off"
          aria-invalid={why ? 'true' : undefined} aria-describedby={why ? 'pair-join-err' : undefined}
          onInput={(e) => { setText(e.currentTarget.value); if (why) setWhy(''); }} />
      </label>
      {why ? <p id="pair-join-err" class="err" role="alert">{t(why === 'unconfirmed' ? 'pair.unconfirmed' : `pair.join.err.${why}`)}</p> : null}
      {why === 'enrolled' && cmd ? <div class="row wrap"><Btn kind="ghost" onClick={() => setHow(true)}>{t('pair.doHow')}</Btn></div> : null}
      {how && why === 'enrolled' && cmd ? <Modal title={t('pair.doHow')} onClose={() => setHow(false)} sheet>
        <div class="modal-body">
          <p class="pair-fix">{t('pair.fix.joinEnrolled')}</p>
          <pre class="pair-cmd"><code>{cmd}</code></pre>
        </div>
      </Modal> : null}
      <footer><Btn kind="primary" type="submit" disabled={busy} aria-busy={busy ? 'true' : undefined}>{t(busy ? 'pair.join.going' : 'pair.join.go')}</Btn></footer>
    </form>
  );
}

// `rs` is what this computer is on ({ joined, tailnet }), or null/false where that is not known:
// then the sheet is the tailnet's alone, as it was before there was a relay.
function Sheet({ part, rs, onState, start, first, onClose }) {
  const [way, setWay] = useState({ to: start, first, n: 0, ready: '' });
  // Joining was refused `enrolled`: the tailnet's code takes the same passkey, so it is not offered
  // under that refusal either (Code's enrolled state says why).
  const [stuck, setStuck] = useState(false);
  const itself = !!rs && !!rs.self;
  const go = (to, ready = '') => {
    // Asked inside the tap that chose the way, for the passkey sheet's sake. Just after a join no
    // tap is left, so a device with a passkey is offered one (Code's idle box) instead.
    const f = to === 'tailnet' ? part.open() : to === 'relay' && !(ready && part.passkey) ? part.relay.open(itself) : null;
    if (f) f.catch(() => {});
    setWay((w) => ({ to, first: f, n: w.n + 1, ready }));
  };
  const other = !rs ? null
    : way.to === 'relay' ? (rs.tailnet || itself ? 'tailnet' : null)
    : way.to === 'tailnet' ? (rs.joined || itself ? 'relay' : 'join')
    : 'tailnet';
  const swap = other ? { label: t(other === 'tailnet' ? 'pair.viaTailnet' : 'pair.anywhere'), go: () => go(other), spare: itself && !rs.tailnet && other === 'tailnet' } : null;
  return (
    <Modal title={t('pair.title')} onClose={onClose} sheet>
      <div class="modal-body pair-body">
        {way.to === 'join' ? <>
          <Join part={part} onEnrolled={setStuck} onJoined={() => { onState({ ...rs, joined: true, self: false }); go('relay', t('pair.joined')); }} />
          {swap && !stuck ? <button type="button" class="link-btn" onClick={swap.go}>{swap.label}</button> : null}
        </> : <Code key={way.n} way={way.to} part={part} first={way.first} ready={way.ready} swap={swap} itself={itself} code={() => go('join')} onClose={onClose} />}
      </div>
    </Modal>
  );
}

export function PhonePair({ part }) {
  const [open, setOpen] = useState(null);          // the way and the first answer's promise while the sheet is up
  const [rs, setRs] = useState(null);              // null until read; false where there is no relay to offer
  // Read again when the sheet closes, in case the computer joined or left meanwhile; a read that
  // fails then leaves what was known, since it says nothing about the computer.
  const read = (first) => { if (!part.relay) setRs(false); else part.relay.state().then(setRs, () => { if (first) setRs(false); }); };
  useEffect(() => { part.prepare().catch(() => {}); read(true); }, []);
  const raise = () => {
    const start = rs && (rs.joined || rs.self) ? 'relay' : 'tailnet';
    const first = start === 'relay' ? part.relay.open(!!rs.self) : part.open();
    first.catch(() => {});
    setOpen({ start, first });
  };
  return (
    <section class="panel">
      <h2><Icon name="link" /> {t('pair.section')}</h2>
      <p class="muted small">{t('pair.hint')}{part.passkey ? ` ${t('pair.hintPasskey')}` : ''}</p>
      <div class="row wrap"><Btn kind="primary" onClick={raise}>{t('pair.title')}</Btn></div>
      {open ? <Sheet part={part} rs={rs} onState={setRs} start={open.start} first={open.first}
        onClose={() => { setOpen(null); read(); }} /> : null}
    </section>
  );
}
