// web/ui/enrol-notice.jsx — a new passkey, told to every other device (bin/fleet-serve.mjs
// enrolNotice, /api/notices).
//
// A passkey is what turns on the switches that hand a ghost this computer, so one nobody meant to
// make is the thing to hear about first. Every device enrolled here is asked, the next time it
// opens, about each passkey added after it: what kind of device, its name, when, and how it was
// added. It asks until one of them answers, and is never asked on the device the notice is about.
//
// TWO ANSWERS OF EQUAL WEIGHT, side by side, the same kind and the same width: the sheet is a
// question, and neither answer is the one it expects. "That was me" clears the notice on every
// device; "Remove it" is the revoke the terminal's `fleet-serve revoke` is, so that device's token,
// its passkey, its push and its sessions are gone at once. Closing the sheet answers nothing: it
// asks again next time the app opens.
//   NEITHER IS TAKEN FROM A NOTICE THAT HAS JUST COME UP (ui.jsx useStill). It opens by itself, over
// whatever was being tapped, and one stray "That was me" cleared the warning on every device; the next
// notice then came up under the same finger. The count is the host's, which stays while each notice is
// a sheet of its own.
//   NOR IS IT CLOSED BY ONE. Closed, it stays away until the app is opened again, so the tap that was meant for the
// page put the warning away unread: its cross and a press beside it wait too (ui.jsx Modal `wait`), until it is
// answered. Esc closes it at once.
//
// THIS COMPUTER'S OWN APP answers with its own passkey, touched for it inside the tap (the server
// never takes local trust alone for this: it is what could have made the passkey in question), so
// the challenge is fetched when the sheet opens (part.prepare). A desk with no passkey of its own
// is not asked at all (web/src/adapter.js notices).
//
// A SHEET at a phone's width and a centred dialog at a desk (Modal `sheet`), like the desk's
// passkey sheet. Every sentence the line under the facts can say is laid in one cell, unseen, so
// the sheet keeps its height from one state to the next, but only once it has said something.
// Before the first answer it says nothing, and the room for its longest sentence (four lines at a
// phone's width) was a blank between the facts and the answers; the line is still there for a
// screen reader to hear, just out of the flow (`quiet`), and the tap that makes it speak is what
// brings the room in.
import { useState, useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Btn, Modal, useStill } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t, locale } from './i18n.js';

const KIND = { computer: 'notice.kind.computer', phone: 'notice.kind.phone' };
const HOW = { desk: 'notice.how.desk', pair: 'notice.how.pair', relay: 'notice.how.relay', terminal: 'notice.how.terminal' };
// What the line under the facts says in each state, and its mark. '' says nothing.
const SAID = { asking: 'notice.said.asking', mine: 'notice.said.mine', remove: 'notice.said.remove', gone: 'notice.said.gone',
  passkey: 'notice.err.passkey', cancelled: 'notice.err.cancelled', failed: 'notice.err.failed' };
const MARK = { asking: 'hourglass', mine: 'check', remove: 'check', gone: 'check', passkey: 'warning', cancelled: 'warning', failed: 'warning' };
const BAD = new Set(['passkey', 'cancelled', 'failed']);

const when = (at) => {
  try { return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at * 1000)); }
  catch { return ''; }
};

// Mounted once at the app's root (app.jsx). Read when the app opens; closed, it waits for the next.
export function EnrolNoticeHost() {
  const fleet = useFleet();
  const part = fleet.notices;
  const [list, setList] = useState(null);
  useEffect(() => {
    if (!part) return undefined;
    let on = true;
    part.list().then((l) => { if (on) setList(Array.isArray(l) ? l : []); }, () => {});
    return () => { on = false; };
  }, []);
  const n = (part && list && list[0]) || null;
  const wait = useStill(n ? n.id : null);
  if (!n) return null;
  return <EnrolNotice key={n.id} part={part} n={n} wait={wait} last={list.length === 1}
                      onNext={() => setList((l) => l.slice(1))} onClose={() => setList([])} />;
}

export function EnrolNotice({ part, n, wait, last = true, onNext, onClose }) {
  const [st, setSt] = useState('');            // '' | asking | mine | remove | gone | passkey | cancelled | failed
  const [busy, setBusy] = useState('');        // the answer in flight: 'mine' | 'remove'
  useEffect(() => { if (part.prepare) part.prepare().catch(() => {}); }, []);
  const answered = st === 'mine' || st === 'remove' || st === 'gone';
  // The answer goes inside the tap, with nothing awaited before it, so a passkey prompt it needs is
  // still the tap's own.
  const answer = (a) => {
    if (busy || answered || !wait.take()) return;
    let p;
    try { p = part.answer(n, a); } catch (e) { p = Promise.reject(e); }
    setBusy(a); setSt(part.asks ? 'asking' : '');
    p.then(() => { setBusy(''); setSt(a); }, (e) => {
      setBusy('');
      const why = e && e.why, name = e && e.name;
      if (why === 'gone' || (e && e.status === 404)) setSt('gone');
      else if (why === 'notice' || why === 'self' || why === 'device') setSt('passkey');
      else if (name === 'NotAllowedError' || name === 'AbortError' || name === 'NotReady' || why === 'purpose') setSt('cancelled');
      else setSt('failed');
    });
  };
  const said = (k) => (k ? t(SAID[k], { name: n.name }) : '');
  const kind = t(KIND[n.kind] || 'notice.kind.device');
  const bad = BAD.has(st);
  const quiet = !st, notReady = wait.still ? undefined : 'true';
  return (
    <Modal title={t('notice.title')} at={wait.at} wait={answered ? null : wait} onClose={onClose} sheet>
      <div class="modal-body enrol-notice">
        <p>{t('notice.body')}</p>
        <dl class="notice-facts">
          <div><dt>{t('notice.device')}</dt><dd><span class="notice-name">{n.name}</span><span class="muted"> · {kind}</span></dd></div>
          <div><dt>{t('notice.when')}</dt><dd>{when(n.at)}</dd></div>
          <div><dt>{t('notice.how')}</dt><dd>{t(HOW[n.how] || 'notice.how.terminal')}</dd></div>
        </dl>
        <div class={`passkey-said${quiet ? ' quiet' : ''}`}>
          {quiet ? null : Object.keys(SAID).map((k) => <p key={k} class="passkey-room" aria-hidden="true"><Icon name="check" /><span>{said(k)}</span></p>)}
          <p class={`passkey-now${bad ? ' err' : ''}`} data-state={st} role={bad ? 'alert' : 'status'}>
            {MARK[st] ? <Icon name={MARK[st]} /> : null}<span>{said(st)}</span>
          </p>
        </div>
        <footer class={answered ? '' : 'notice-answers'}>
          {answered
            ? <Btn kind="primary" onClick={last ? onClose : onNext}>{t(last ? 'common.close' : 'notice.next')}</Btn>
            : <>
                <Btn disabled={!!busy} aria-disabled={notReady} aria-busy={busy === 'mine' ? 'true' : undefined} onClick={() => answer('mine')}>{t('notice.mine')}</Btn>
                <Btn disabled={!!busy} aria-disabled={notReady} aria-busy={busy === 'remove' ? 'true' : undefined} onClick={() => answer('remove')}>{t('notice.remove')}</Btn>
              </>}
        </footer>
      </div>
    </Modal>
  );
}
