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
import { useState } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { usePoll, toast } from './ui.jsx';
import { PromptCard } from './session.jsx';
import { t } from './i18n.js';

const span = (s) => (s < 90 ? `${Math.max(1, Math.round(s))}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`);
const keyOf = (a) => `${a.project}/${a.session}/${a.prompt.fingerprint}`;
// What the last tap on a session came to is kept by SESSION, not by dialog: a tap refused because the
// dialog changed is followed by a read that brings the new dialog, with a new fingerprint, and the line
// saying why nothing was sent has to stay beside it, or the card changes under the thumb unexplained.
const whoOf = (a) => `${a.project}/${a.session}`;

export function Asks() {
  const fleet = useFleet();
  const has = typeof fleet.asks === 'function';
  const { data, reload } = usePoll(() => (has ? fleet.asks() : Promise.resolve([])), 4000, [has], { key: 'asks' });
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState({});
  const [gone, setGone] = useState(() => new Set());
  if (!has) return null;
  const asks = (Array.isArray(data) ? data : []).filter(a => a && a.prompt && !gone.has(keyOf(a)));
  if (!asks.length) return null;
  const nowS = Math.floor(Date.now() / 1000);
  const answer = async (a, text) => {
    const k = keyOf(a);
    if (busy) return;
    setBusy(k); setSaid(s => ({ ...s, [whoOf(a)]: '' }));
    try {
      await fleet.act('fleet_answer', { project: a.project, session: a.session, text, no_enter: false, expect: a.prompt.fingerprint });
      // Answered: off the list now, rather than on the next read, so the next card moves up under
      // the thumb only once.
      setGone(g => new Set(g).add(k));
      toast(t('asks.sent', { session: a.session }), 'good');
    } catch (e) {
      setSaid(s => ({ ...s, [whoOf(a)]: t(e && e.body && e.body.changed ? 'asks.changed' : 'sess.answerRefused') }));
    } finally { setBusy(''); reload(); }
  };
  return (
    <section class="asks-card" aria-label={t('asks.title', { n: asks.length })}>
      <header class="asks-head"><h2>{t('asks.title', { n: asks.length })}</h2></header>
      <ul class="asks-list">
        {asks.map(a => {
          const k = keyOf(a);
          return (
            <li key={k} class="asks-item">
              <p class="asks-who">
                <a href={`#/p/${encodeURIComponent(a.project)}/s/${encodeURIComponent(a.session)}`}><b>{a.session}</b> <span class="muted">{a.project}</span></a>
                <small class="muted">{t('asks.waiting', { span: span(Math.max(0, nowS - (a.since || nowS))) })}</small>
              </p>
              <PromptCard prompt={a.prompt} busy={!!busy} said={said[whoOf(a)] || ''} typed="" setTyped={() => {}}
                onAnswer={(text) => answer(a, text)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
