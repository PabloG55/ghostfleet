// web/ui/phonepair.jsx — "Connect a phone": the QR a phone's camera opens, the one-use code under
// it for typing, and how long both are good for. The app hands this part to the computer's own app
// and to a device with a passkey here (web/src/adapter.js); the passkey one is asked again for each
// code, and fleet-serve holds the rule whatever is drawn.
//
// A SHEET, so raising it moves nothing under it. Opening it is what asks for a code: the server
// keeps only a digest, so a code can be shown once, by the request that made it. The QR's box has
// one size in every state, so a code arriving, running out or being used moves nothing either.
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

function Sheet({ part, first, onClose }) {
  const [got, setGot] = useState(null);          // the server's answer, with `until` in this clock
  const [err, setErr] = useState('');
  const [ended, setEnded] = useState('');        // '' | 'expired' | 'used' | 'replaced'
  const [now, setNow] = useState(() => Date.now());
  const [fix, setFix] = useState(false);       // the developer's way to mend a missing reason, in a sheet of its own
  const busy = useRef(false);
  const ask = async (asked) => {
    if (busy.current) return;
    busy.current = true;
    // Asked before anything is drawn, so a passkey sheet is raised by the tap itself.
    const answer = asked || part.open();
    setErr(''); setGot(null); setEnded('');
    try {
      const r = await answer;
      setNow(Date.now());
      setGot({ ...r, until: Date.now() + (r.left || 0) * 1000 });
    } catch (e) {
      setErr(e && (e.name === 'NotAllowedError' || e.name === 'NotReady') ? t('pair.unconfirmed') : String((e && e.message) || e));
    }
    busy.current = false;
  };
  useEffect(() => { ask(first); }, []);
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
      try { s = await part.status(); } catch { return; }
      if (!on || s.window?.id === got.id) return;
      setEnded(s.used === got.id ? 'used' : Date.now() >= got.until - 2000 ? 'expired' : 'replaced');
    }, 3000);
    return () => { on = false; clearInterval(tick); clearInterval(poll); };
  }, [live, got]);
  useEffect(() => { if (live && left === 0) setEnded('expired'); }, [live, left]);

  return (
    <Modal title={t('pair.title')} onClose={onClose} sheet>
      <div class="modal-body pair-body">
        {got?.missing ? <>
          <p class="pair-missing" role="status">{t(`pair.missing.${got.missing}`)}</p>
          {/* The commands a developer would type are behind this, never in the sentence: a person
              who has never opened a terminal reads the sentence and stops there. A sheet, so
              nothing under it moves. */}
          <div class="row wrap"><Btn kind="ghost" onClick={() => setFix(true)}>{t('pair.fixHow')}</Btn></div>
          {fix ? <Modal title={t('pair.fix.title')} onClose={() => setFix(false)} sheet>
            <div class="modal-body">
              <p class="pair-fix">{t(`pair.fix.${got.missing}`)}</p>
              {FIX_CMD[got.missing] ? <pre class="pair-cmd"><code>{FIX_CMD[got.missing]}</code></pre> : null}
            </div>
          </Modal> : null}
        </> : <>
          <p class="muted">{t('pair.scan')}</p>
          <div class="pair-box" aria-busy={!got && !err}>
            {live ? <Qr rows={got.qr} label={t('pair.qr')} />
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
              : <div class="pair-over"><p class="muted">{t(part.passkey ? 'pair.confirming' : 'pair.making')}</p></div>}
          </div>
          {/* Kept in place when there is nothing to type, so the sheet keeps its height. */}
          <div class={`pair-words${live ? '' : ' pair-gone'}`} aria-hidden={!live}>
            <code class="pair-code">{live ? got.code : 'XXXXX-XXXXX'}</code>
            <p class="muted small pair-left">{t('pair.left', { time: mmss(left) })}</p>
            <p class="muted small pair-url">{t('pair.type', { url: live ? got.url : '' })}</p>
          </div>
        </>}
      </div>
    </Modal>
  );
}

export function PhonePair({ part }) {
  const [open, setOpen] = useState(null);          // the first answer's promise while the sheet is up
  useEffect(() => { part.prepare().catch(() => {}); }, []);
  const raise = () => { const first = part.open(); first.catch(() => {}); setOpen({ first }); };
  return (
    <section class="panel">
      <h2><Icon name="link" /> {t('pair.section')}</h2>
      <p class="muted small">{t('pair.hint')}{part.passkey ? ` ${t('pair.hintPasskey')}` : ''}</p>
      <div class="row wrap"><Btn kind="primary" onClick={raise}>{t('pair.title')}</Btn></div>
      {open ? <Sheet part={part} first={open.first} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}
