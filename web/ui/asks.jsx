// web/ui/asks.jsx — THE PERMISSION DIALOGS: every tool call a session is waiting on the owner for,
// on the first page, each with the dialog's own answers.
//
// A worker that stops on "Do you want to proceed?" waits for a person: no lead may approve another
// session's tool call (bin/fleet-answer). Before this card the phone could answer one only from
// inside that session's chat, so it waited until somebody happened to open it. The server lists
// them (fleet-serve /api/asks, lib/permission-asks.mjs) and pushes once per dialog; this draws them.
//
// EACH CARD IS THE CHAT'S OWN (session.jsx PromptCard): the same tool line, the same command, the
// same answers in the same words, sending the same option number with the same fingerprint. The
// server re-reads the pane immediately before the key goes (fleet-answer --expect) and refuses a
// tap whose dialog was answered, replaced or timed out since: the card then says so, and the list
// is read again, so what is on screen is what the pane shows now.
//   An adapter without `asks` (the team app) draws nothing.
//
// EVERY CARD WAITS WHEN ANYTHING ABOUT THE LIST CHANGES (ui.jsx useStill): one answered, one that
// arrives, and the line that says an answer was refused all move the other cards, and a sheet that
// stands on the bottom of the screen moves even the ones above.
//
// A ONE-LINE SUMMARY ON THE PAGE, THE CARDS IN A DIALOG. At the foot of the sea, as an overlay that
// moves nothing: "2 waiting for your OK · api-fix: Run a command". Tapping it opens the cards in the
// app's own dialog (ui.jsx Modal, sheet): a centred modal on a desk, a bottom sheet on a phone, the
// same one the Claude sign-in and the new-passkey notice open in. Anything raised to the owner
// while they are on a screen opens that way and is never an inline card. Drawn in place, open on
// every visit, the cards covered the boats at the left of the map. Esc and a tap beside the dialog
// close it, and the focus goes back to the line. It opens by itself when the app was opened FOR it
// (the permission push: web/src/phone.jsx calls openAsks), the one time it is certainly what the
// owner came for.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { usePoll, toast, Modal, useStill } from './ui.jsx';
import { PromptCard } from './session.jsx';
import { permissionTitle } from './permission-labels.js';
import { t } from './i18n.js';
import { askKey as keyOf, answered, waiting, answerWords } from './asked.js';

const span = (s) => (s < 90 ? `${Math.max(1, Math.round(s))}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`);
// What the last tap on a session came to is kept by SESSION, not by dialog: a tap refused because the
// dialog changed is followed by a read that brings the new dialog, with a new fingerprint, and the line
// saying why nothing was sent has to stay beside it, or the card changes under the thumb unexplained.
const whoOf = (a) => `${a.project}/${a.session}`;

// How long a push's dialog waits for the request it was tapped for, before it gives it up as gone.
const WAIT_MS = 15_000;
let wantOpen = false;
const OPEN_EVENT = 'fleet-asks-open';
// WHO DRAWS THEM IS NOT KNOWN YET while the app reads which of the two apps this is, and what projects there are.
// A notification tapped in that moment was sent Home as if nobody did: the request opened, and the ghost's chat it was
// tapped in was gone. It waits where it was tapped instead, and `home` is gone to only once it is known that nothing
// there draws it. FleetApp says when (app.jsx).
let unsure = false, waits = false;
export function drawsAsks(known, home) {
  unsure = !known;
  if (!known || !waits) return;
  waits = false;
  if (wantOpen) home();
}
// The app is down (a lock, a sign-out): what was tapped is for the next one, which opens Home.
export const noAsks = () => { unsure = waits = false; };
// True when there is nowhere to go for it: a page that draws them is up and has opened them, or will be known in a moment.
export function openAsks() { wantOpen = true; try { dispatchEvent(new Event(OPEN_EVENT)); } catch {} waits = wantOpen && unsure; return !wantOpen || waits; }
// How many sessions wait, those of the projects in `but` (a Set of names) aside.
export const asksWaiting = (asks, but) => new Set(asks.filter(a => !but.has(a.project)).map(whoOf)).size;

// `line={false}` draws the dialog alone, for a screen that has no place for the line: only a push opens it there.
// That is Ghosts, for whoever has projects (app.jsx): they answer over their ghosts and are where they were. With
// nothing to open it again, its cross waits as its answers do. `onList` hears what waits, for the number in the menu.
export function Asks({ line: withLine = true, onList = null }) {
  const fleet = useFleet();
  const has = typeof fleet.asks === 'function';
  const { data, reload } = usePoll(() => (has ? fleet.asks() : Promise.resolve([])), 4000, [has], { key: 'asks' });
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState({});
  const [gone, setGone] = useState(() => new Map());
  const [open, setOpen] = useState(() => { const w = wantOpen; wantOpen = false; return w; });
  // Answers that were refused, counted: each puts a line in its card, which moves the others.
  const [refused, setRefused] = useState(0);
  const line = useRef(null);
  const asks = waiting((has && Array.isArray(data) ? data : []).filter(a => a && a.prompt), gone, Date.now());
  const wait = useStill(open && asks.length ? `${refused} ${asks.map(keyOf).join(' ')}` : null);
  // It listens from the moment it is on the page (a layout effect). An ordinary effect runs after the browser has painted,
  // and a notification tapped between the two was heard by nobody: sent Home, which these are not drawn on, and lost there.
  useLayoutEffect(() => {
    // ...and reads at once, rather than at the card's next tick.
    const f = () => { wantOpen = false; setOpen(true); reload(); };
    addEventListener(OPEN_EVENT, f);
    return () => removeEventListener(OPEN_EVENT, f);
  }, [reload]);
  // THE DIALOG CLOSES WITH ITS LAST REQUEST. Left `open` under a list that draws nothing, it came back by
  // itself with the next request of any session. A push opens it before the list has arrived, so one that
  // has shown nothing yet waits, and gives up when what it was tapped for does not come.
  const shown = useRef(false);
  const count = asks.length;
  useEffect(() => {
    if (!open) { shown.current = false; return undefined; }
    if (count) { shown.current = true; return undefined; }
    if (shown.current) { setOpen(false); return undefined; }
    const give = setTimeout(() => setOpen(false), WAIT_MS);
    return () => clearTimeout(give);
  }, [open, count]);
  useEffect(() => { onList?.(asks); }, [asks.map(keyOf).join(' ')]);
  if (!count) return null;
  const nowS = Math.floor(Date.now() / 1000);
  const answer = async (a, text) => {
    const k = keyOf(a);
    if (busy || !wait.take()) return;
    setBusy(k); setSaid(s => ({ ...s, [whoOf(a)]: '' }));
    try {
      await fleet.act('fleet_answer', { project: a.project, session: a.session, text, no_enter: false, expect: a.prompt.fingerprint });
      // Answered: off the list now, rather than on the next read, so the next card moves up under
      // the thumb only once.
      setGone(g => answered(g, a, Date.now()));
      toast(t('asks.sent', { session: a.session }), 'good');
    } catch (e) {
      setSaid(s => ({ ...s, [whoOf(a)]: t(e?.body?.changed ? 'asks.changed' : answerWords(e)) }));
      setRefused(n => n + 1);
    } finally { setBusy(''); reload(); }
  };
  const first = asks[0], title = t('asks.title', { n: asks.length });
  // Closed, the focus goes back to the line that opened it (and to the line when the push opened
  // it, since there is nothing else on the page it came from).
  const close = () => { setOpen(false); requestAnimationFrame(() => line.current?.focus({ preventScroll: true })); };
  return (<>
    {withLine ? (
      <section class="asks-card folded" aria-label={title}>
        <header class="asks-head">
          <button ref={line} type="button" class="asks-fold" aria-haspopup="dialog" aria-expanded={open ? 'true' : 'false'} onClick={() => setOpen(true)}>
            <h2>{title}</h2>
            <span class="asks-first muted">{first.session}: {permissionTitle(first.prompt, t)}</span>
            <span class="asks-chev" aria-hidden="true">▸</span>
          </button>
        </header>
      </section>
    ) : null}
    {/* Beside the line, not inside it: the line is a positioned layer of the sea, and a dialog drawn
        inside it would stack inside it. */}
    {open ? <Modal sheet wide title={title} at={wait.at} wait={withLine ? null : wait} onClose={close}>
      <div class="modal-body asks-body">
        <ul class="asks-list">
          {asks.map(a => {
            const k = keyOf(a);
            return (
              <li key={k} class="asks-item">
                <p class="asks-who">
                  <a href={`#/p/${encodeURIComponent(a.project)}/s/${encodeURIComponent(a.session)}`} onClick={() => setOpen(false)}><b>{a.session}</b> <span class="muted">{a.project}</span></a>
                  <small class="muted">{t('asks.waiting', { span: span(Math.max(0, nowS - (a.since || nowS))) })}</small>
                </p>
                <PromptCard prompt={a.prompt} busy={!!busy} waiting={!wait.still} said={said[whoOf(a)] || ''} typed="" setTyped={() => {}}
                  onAnswer={(text) => answer(a, text)} />
              </li>
            );
          })}
        </ul>
      </div>
      </Modal> : null}
  </>);
}
