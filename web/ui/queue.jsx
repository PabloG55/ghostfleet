// Mounted at #/queue (app.jsx's route table), in both apps.
//   WHAT WAITS ON THE PERSON, and only that: each master's ledger items that are theirs to answer
// (mods/ghostfleet/hooks/ledger.js forYou) — the questions it asked them, one item per numbered
// question, and the requests it holds until they decide. What a session owes is its own work and
// is not listed here.
//   EXPLÍCAME: every such item asks the session that raised it to explain it in plain words (a
// prompt that waits for a running turn to end, never an interrupt). The answer opens in a sheet
// on a phone and a dialog at a desk, never inline, with the item's options beside it: choosing
// one answers the item.
//   A DECISION CARD (fleet-ledger ask, mods/ghostfleet/hooks/ledger.js askOwner) arrives explained:
// the session that asked wrote `plain` as it asked, so it is ON the card, with each option a
// button and the one it recommends marked. One tap answers it, the way the sheet's options do,
// with no explanation to wait for. Explain stays, for more depth. A question asked in the chat
// has no `plain`, and its card is the one it always was.
//   WHAT THE GHOSTS WAIT FOR is here too, after the rest and under a chip of its own: the items of
// the Ghosts page's own list (ghost-waits.js), in the same card, which opens that ghost's chat.
//   THE CHIPS narrow the list to one project (queue-filter.js), one tap, remembered on this device.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { usePoll, Btn, Modal, Markdown, ProjectName, splitAddr, ago, toast } from './ui.jsx';
import { PendingSignIns } from './sign-ins.jsx';
import { HeldCard } from './held.jsx';
import { GhostWaitCard, WaitsAway } from './ghosts.jsx';
import { ghostWaits, awayHosts } from './ghost-waits.js';
import { ALL, GHOSTS, projectKey, projectChips, countedSignIns, stoppedIn, stoppedChips, ghostProjects, readChoice, keepChoice } from './queue-filter.js';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { PhoneScreen, joinMeta } from './phone-screen.jsx';
export const replyText = (row, text) => `Re your ledger item ${row.id}: "${row.text}"\n\n${String(text || '').trim()}`;
const yours = (r) => r.state === 'question' || r.state === 'waiting';
const optionLine = (o) => `${o.key}) ${o.text}`;
const PENDING_POLL_MS = 2000;
export function Queue() {
  const fleet = useFleet();
  const { data, error, loading, reload } = usePoll(() => fleet.waiting(), 5000, [], { key: 'waiting' });
  // The ghosts' own read, and only of an app and a server that have them. A daemon from before them
  // answers 404: the phone's adapter then takes the page away (offers), the team app's has no `offers`,
  // and here it is no ghosts and not a failed read. Either way the Queue is what it was without them.
  const has = typeof fleet.ghosts === 'function' && (fleet.offers ? fleet.offers('ghosts') : true);
  const team = usePoll(() => (has ? fleet.ghosts().catch(e => { if (e.status === 404) return null; throw e; }) : Promise.resolve(null)), 5000, [has], has ? { key: 'ghosts' } : undefined);
  // A DRAFT PER ITEM, in memory only. One shared box was emptied each time a reply opened, so
  // words typed and closed with a tap beside the dialog were gone when it was reopened — and
  // kept instead, they would have been sent as the answer to whichever item opened next.
  const [row, setRow] = useState(null), [drafts, setDrafts] = useState({}), [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [explaining, setExplaining] = useState(null), [asked, setAsked] = useState({});
  // One card answering at a time, and a card answered stays off the list until the poll agrees:
  // the session has been told, so its buttons must not tell it twice meanwhile.
  const [choosing, setChoosing] = useState(null), [chosen, setChosen] = useState({});
  // Its project's own key first: two profiles can each have a project of one name, and an item 3. Its
  // session too: a wake held for each of two sessions of a project is `held` in both (fleet-serve heldWakes).
  const keyOf = (r) => `${projectKey(r)}/${r.session || ''}/${r.id}`;
  const text = row ? drafts[keyOf(row)] || '' : '';
  const setText = (v) => { const k = keyOf(row); setDrafts(d => ({ ...d, [k]: v })); };
  const clearDraft = (r) => setDrafts(d => { const n = { ...d }; delete n[keyOf(r)]; return n; });
  // ANSWERING IS A MESSAGE FIRST: the session is told, then the ledger marks the item answered
  // (fleet_ledger answer). The other way round, a send that failed would leave an item off the
  // list that its session never heard about.
  const answer = async (r, said, option) => {
    const session = r.session || 'master';
    await fleet.act('fleet_send', { project: r.project, session, prompt: replyText(r, said) });
    if (!yours(r)) return;
    try { await fleet.act('fleet_ledger', { project: r.project, session, verb: 'answer', id: String(r.id), ...(option ? { option: option.key } : {}), text: said }); }
    catch (e) { toast(t('phone.answerNotMarked', { why: e.message }), 'bad'); }
  };
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setFailure('');
    try { await answer(row, text); clearDraft(row); setRow(null); reload(); }
    catch (e) { setFailure(e.message); } finally { setBusy(false); }
  };
  const explain = async (r) => {
    setExplaining(r);
    const live = r.explain || {};
    if (live.text || (live.askedAt && !live.failed)) return;
    try {
      const out = await fleet.act('fleet_ledger', { project: r.project, session: r.session || 'master', verb: 'explain', id: String(r.id) });
      setAsked(a => ({ ...a, [keyOf(r)]: { at: Date.now(), queued: !!(out && out.queued) } }));
      reload();
    } catch (e) { setAsked(a => ({ ...a, [keyOf(r)]: { at: Date.now(), failed: e.message } })); }
  };
  const choose = async (r, o) => {
    if (choosing) return;
    setChoosing({ key: keyOf(r), option: o.key });
    try { await answer(r, optionLine(o), o); setChosen(c => ({ ...c, [keyOf(r)]: true })); toast(t('phone.answered')); reload(); }
    catch (e) { toast(t('phone.answerFailed', { why: e.message }), 'bad'); }
    finally { setChoosing(null); }
  };
  const items = (data?.items || []).filter(r => !chosen[keyOf(r)]);
  // Not before the leads' own read is in: their cards go above, and would push these down.
  const waits = data || error ? ghostWaits(team.data) : [];
  const [signIns, setSignIns] = useState([]), [stopped, setStopped] = useState([]);
  const ghostly = ghostProjects(team.data), logins = countedSignIns(signIns, items, waits, ghostly);
  const chips = projectChips([...items, ...logins, ...stoppedChips(stopped)].filter(r => !ghostly.has(r.project)));
  const total = items.length + logins.length + stoppedIn(stopped).length + waits.length;
  // A CHOICE WITH NOTHING LEFT IS ALL, and is forgotten: kept, the next item of that project would
  // take the list away from somebody reading all of it. Only once its own read has answered, so a
  // choice is not lost to a list that has not arrived.
  const [choice, setChoice] = useState(readChoice);
  const pick = (k) => { setChoice(k); keepChoice(k); };
  const there = choice === ALL || (choice === GHOSTS ? waits.length > 0 : chips.some(c => c.key === choice));
  const answered = choice === GHOSTS ? !has || (team.data && !team.stale) : data && !loading && !error;
  useEffect(() => { if (!there && answered) pick(ALL); }, [there, !!answered]);
  const on = there ? choice : ALL;
  const mine = on === ALL ? items : items.filter(r => projectKey(r) === on);
  const theirs = on === ALL || on === GHOSTS ? waits : [];
  // The machines neither read could reach, each once. A daemon from before `away` names none, and
  // the ghosts' own read names them all the same.
  const away = on === ALL || on === GHOSTS ? [...new Map([...(data?.away || []), ...awayHosts(team.data)].map(h => [h.key, h])).values()] : [];
  const lost = !!team.error && (on === ALL || on === GHOSTS);
  const shownLogins = on === ALL ? logins : logins.filter(r => projectKey(r) === on);
  const under = on === ALL ? null : (r) => projectKey(r) === on;
  const read = data && (team.data || !has || team.error || !team.loading);
  return <PhoneScreen title={t('phone.queue')} error={error} loading={loading}>
    {total ? <Chips chips={chips} all={total} ghosts={waits.length} on={on} onPick={pick} />
      // Its room while nothing has answered yet: the cards' skeleton is under it, and would be pushed down.
      : !read && !error ? <div class="chips queue-chips sk-chips" aria-hidden="true">{[3, 4, 5].map(w => <span key={w}><i class={`sk-bar w${w}`} /></span>)}</div> : null}
    <PendingSignIns only={on === ALL ? null : (r) => shownLogins.some(x => x.id === r.id && x.project === r.project)} under={under}
      onRead={(rows, off) => { setSignIns(rows); setStopped(off); }} />
    <div class="extra-grid">{mine.map(r => r.state === 'held' ? <HeldCard key={keyOf(r)} row={r} />
    : <ForYouCard key={keyOf(r)} r={r} onReply={() => { setRow(r); setFailure(''); }} onExplain={() => explain(r)}
        onChoose={(o) => choose(r, o)} choosing={choosing && choosing.key === keyOf(r) ? choosing.option : choosing ? '' : null}
        profile={chips.find(c => c.key === projectKey(r))?.profile} />)}{theirs.map(w => <GhostWaitCard key={w.key} w={w} />)}</div>
    {read && !mine.length && !theirs.length && !shownLogins.length && !stoppedIn(stopped, under).length ? <p class="empty">{t(away.length ? 'phone.nothingWaitingHere' : lost ? 'phone.nothingWaitingProjects' : 'phone.nothingWaiting')}</p> : null}
    {lost ? <p class="waits-away muted" role="status"><Icon name="warning" /> <span>{t('phone.ghostsNotRead')}</span></p> : null}
    <WaitsAway hosts={away} />
    {row ? <Modal title={joinMeta(t('phone.reply'), row.project, row.id == null ? null : `#${row.id}`)} onClose={() => !busy && setRow(null)}><p>{row.text}</p><p class="muted">{t(yours(row) ? 'phone.replyHintYours' : 'phone.replyHint')}</p><label class="field"><span>{t('phone.reply')}</span><textarea rows={4} value={text} onInput={e => setText(e.currentTarget.value)} /></label>{failure ? <p class="err" role="alert">{failure}</p> : null}<Btn kind="primary" disabled={busy || !text.trim()} onClick={send}>{t('common.send')}</Btn></Modal> : null}
    {explaining ? <ExplainSheet row={items.find(x => keyOf(x) === keyOf(explaining)) || null} was={explaining} asked={asked[keyOf(explaining)]} reload={reload}
      draft={drafts[keyOf(explaining)] || ''} setDraft={(v) => setDrafts(d => ({ ...d, [keyOf(explaining)]: v }))}
      onAnswer={async (said, option) => { await answer(explaining, said, option); clearDraft(explaining); setExplaining(null); reload(); toast(t('phone.answered')); }}
      onAgain={() => { setAsked(a => ({ ...a, [keyOf(explaining)]: null })); explain({ ...explaining, explain: null }); }}
      onClose={() => setExplaining(null)} /> : null}
  </PhoneScreen>;
}

// All, one per project with something in the list, then the ghosts. The row scrolls sideways by
// itself and the page never does; the one chosen is brought into it.
function Chips({ chips, all, ghosts, on, onPick }) {
  const row = useRef(null);
  useLayoutEffect(() => {
    const box = row.current, el = box?.querySelector('[aria-pressed="true"]');
    if (!el) return;
    const l = el.offsetLeft - box.offsetLeft, over = l + el.offsetWidth - box.clientWidth;
    if (l < box.scrollLeft) box.scrollLeft = l; else if (over > box.scrollLeft) box.scrollLeft = over;
  }, [on, chips.length, !!ghosts]);
  const chip = (k, label, n) => <button key={k} type="button" class={on === k ? 'on' : ''} aria-pressed={on === k ? 'true' : 'false'} onClick={() => onPick(k)}>{label} <b>{n}</b></button>;
  return <div class="chips queue-chips" role="group" aria-label={t('phone.queueFilter')} ref={row}>
    {chip(ALL, t('phone.queueAll'), all)}
    {chips.map(c => chip(c.key, <><ProjectName name={c.project} />{c.profile ? <small class="at"> · {c.profile}</small> : null}</>, c.n))}
    {ghosts ? chip(GHOSTS, t('phone.nav.ghosts'), ghosts) : null}
  </div>;
}

// `choosing`: null while no card is answering, the option key being sent when this card is, and
// '' when another card is (every option waits for that one to finish).
function ForYouCard({ r, onReply, onExplain, onChoose, choosing = null, profile = '' }) {
  const label = r.state === 'question' ? t('phone.queueState.question') : ['waiting', 'replied'].includes(r.state) ? t(`phone.queueState.${r.state}`) : r.state;
  const reason = typeof r.reason === 'string' ? r.reason : r.reason?.text;
  const card = !!(r.plain?.text && r.options?.length && yours(r));
  return <article class={`card extra-card s-yellow foryou-card${card ? ' decision-card' : ''}`}><span class="pill c-yellow">{label}</span>
    <h3>{joinMeta(splitAddr(r.project)[0], r.id == null ? null : `#${r.id}`, r.n ? t('phone.questionN', { num: r.n }) : null)}</h3>
    <p>{r.text}</p>
    {card ? <p class="foryou-plain">{r.plain.text}</p> : null}
    {card ? <div class="foryou-choices" role="group" aria-label={t('phone.answerIt')}>{r.options.map(o => {
        const rec = o.key === r.recommended, sending = choosing === o.key;
        return <Btn key={o.key} kind={rec ? 'primary' : ''} icon={sending ? 'hourglass' : undefined} disabled={choosing !== null}
          aria-busy={sending ? 'true' : undefined} onClick={() => onChoose(o)}>
          <span class="foryou-choice">{optionLine(o)}</span>{rec ? ' ' : null}{rec ? <span class="foryou-rec">{t('phone.recommended')}</span> : null}</Btn>;
      })}</div>
      : r.options?.length ? <ul class="foryou-options">{r.options.map(o => <li key={o.key}>{optionLine(o)}</li>)}</ul> : null}
    <p class="muted">{joinMeta(r.host, profile, reason, r.since ? ago(Date.now() / 1000 - r.since) : '', r.explain?.text ? t('phone.explained') : null)}</p>
    <div class="foryou-actions">{yours(r) ? <Btn kind={card ? '' : 'primary'} icon="question" onClick={onExplain}>{t('phone.explain')}</Btn> : null}<Btn onClick={onReply}>{t('phone.reply')}</Btn></div>
  </article>;
}

// The sheet reads the LIVE row (the list polls), so the explanation appears in it when the
// session's turn ends, without the person doing anything. `was` is the row as tapped, for when
// the item has left the list meanwhile (answered from the desk, dropped by its master).
function ExplainSheet({ row, was, asked, reload, draft, setDraft, onAnswer, onAgain, onClose }) {
  const r = row || was, ex = (row && row.explain) || null;
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const session = r.session || 'master';
  const failed = (asked && asked.failed) || (ex && ex.failed) || '';
  const pending = !failed && !(ex && ex.text) && !!row;
  useEffect(() => {
    if (!pending) return undefined;
    const iv = setInterval(() => { if (!document.hidden) reload(); }, PENDING_POLL_MS);
    return () => clearInterval(iv);
  }, [pending, reload]);
  const go = async (said, option) => {
    if (busy || !String(said || '').trim()) return;
    setBusy(true); setFailure('');
    try { await onAnswer(String(said).trim(), option); } catch (e) { setFailure(e.message); } finally { setBusy(false); }
  };
  const status = !row ? <p class="muted">{t('phone.explainGone')}</p>
    : ex && ex.text ? <div class="explain-text"><Markdown text={ex.text} /><p class="muted">{joinMeta(t('phone.explainedBy', { session }), ex.at ? ago((Date.now() - ex.at) / 1000) : '')}</p></div>
    : failed ? <div class="explain-wait"><p class="err" role="alert">{t('phone.explainFailed', { why: failed })}</p><Btn onClick={onAgain}>{t('phone.explainRetry')}</Btn></div>
    : <div class="explain-wait" role="status"><span class="explain-dots" aria-hidden="true" /><p>{asked && asked.queued ? t('phone.explainQueued', { session }) : t('phone.explainAsking', { session })}</p></div>;
  return <Modal sheet title={joinMeta(t('phone.explain'), splitAddr(r.project)[0], r.id == null ? null : `#${r.id}`)} onClose={() => !busy && onClose()}>
    <div class="modal-body explain-sheet">
      <blockquote class="explain-ask">{r.text}</blockquote>
      {status}
      {row && ex && ex.text ? <button type="button" class="link-btn" onClick={onAgain}>{t('phone.explainAgain')}</button> : null}
      {row ? <section class="explain-answer" aria-label={t('phone.answerIt')}>
        <h4>{t('phone.answerIt')}</h4>
        {r.options?.length ? <div class="explain-options">{r.options.map(o => <Btn key={o.key} disabled={busy} onClick={() => go(optionLine(o), o)}>{optionLine(o)}</Btn>)}</div> : null}
        <label class="field"><span>{r.options?.length ? t('phone.answerOwnWords') : t('phone.answerWords')}</span><textarea rows={3} value={draft} onInput={e => setDraft(e.currentTarget.value)} /></label>
        {failure ? <p class="err" role="alert">{failure}</p> : null}
        <Btn kind="primary" disabled={busy || !draft.trim()} onClick={() => go(draft)}>{t('common.send')}</Btn>
      </section> : null}
    </div>
  </Modal>;
}
