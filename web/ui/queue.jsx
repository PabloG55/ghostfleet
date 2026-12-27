// Mounted at #/queue (app.jsx's route table), in both apps, and in the Queue tab of a project's page
// (project.jsx), which shows that project's share of it: one list, one way to answer.
//   WHAT WAITS ON THE PERSON, and only that: each master's ledger items that are theirs to answer
// (mods/ghostfleet/hooks/ledger.js forYou) — the questions it asked them, one item per numbered
// question, and the requests it holds until they decide. What a session owes is its own work and
// is not listed here.
//   EXPLÍCAME: every such item asks the session that raised it to explain it in plain words (a
// prompt that waits for a running turn to end, never an interrupt). The answer opens in a sheet
// on a phone and a dialog at a desk, never inline, with the item's options beside it: choosing
// one answers the item.
//   WHAT IT IS ABOUT comes with the item (`plain`, ledger.js WHAT AN ITEM IS ABOUT): on the card under
// the question, cut to a few lines, and whole at the top of the Reply window, which is where it is
// answered. It is in the row the list is drawn from, so it is there on the first paint and moves
// nothing. An item nobody said anything about has none, and nothing is drawn in its place.
//   NO ANSWER TAKES A STRAY TAP (ui.jsx useStill). One tap on an option answers for good, and a card comes up
// by itself, or moves up into the place of the one just answered: the options wait then, and so do the
// Explain sheet's when the explanation arrives over them. Send waits only after something was over it, as a
// question the person opened does.
//   A DECISION CARD (fleet-ledger ask, askOwner) also names the option its asker recommends: each
// option is a button, that one marked, and one tap answers it, the way the sheet's options do, with
// no explanation to wait for. Explain stays, for more depth. A question asked in the chat recommends
// nothing in a field, so its options stay a list.
//   WHAT THE GHOSTS WAIT FOR is here too, after the rest and under a chip of its own: the items of
// the Ghosts page's own list (ghost-waits.js), in the same card, which opens that ghost's chat.
//   THE CHIPS narrow the list to one project (queue-filter.js), one tap, remembered on this device.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { useFleet, useKeptReads } from './adapter.jsx';
import { usePoll, Btn, Modal, Markdown, ProjectName, splitAddr, ago, toast, useStill, Around } from './ui.jsx';
import { PendingSignIns, useSignIns } from './sign-ins.jsx';
import { HeldCard } from './held.jsx';
import { GhostWaitCard, WaitsAway } from './ghosts.jsx';
import { ghostWaits, awayHosts } from './ghost-waits.js';
import { ALL, GHOSTS, projectKey, itemProject, projectChips, projectShare, countedSignIns, stoppedIn, stoppedChips, ghostProjects, readChoice, keepChoice } from './queue-filter.js';
import { Icon } from './icon.jsx';
import { arrivedAt, lookFailed, inTime, SKEW_S } from './sent.js';
import { t } from './i18n.js';
import { notRead } from './why.js';
import { PhoneScreen, ScreenRead, joinMeta } from './phone-screen.jsx';
export const replyText = (row, text) => `Re your ledger item ${row.id}: "${row.text}"\n\n${String(text || '').trim()}`;
const yours = (r) => r.state === 'question' || r.state === 'waiting';
const optionLine = (o) => `${o.key}) ${o.text}`;
// Under the question, on its card and in its Reply window. Never an empty box.
const About = ({ r }) => (r.plain?.text?.trim() ? <p class="foryou-plain">{r.plain.text.trim()}</p> : null);
const PENDING_POLL_MS = 2000;
// Its project's own key first: two profiles can each have a project of one name, and an item 3. Its
// session too: a wake held for each of two sessions of a project is `held` in both (fleet-serve heldWakes).
const keyOf = (r) => `${projectKey(r)}/${r.session || ''}/${r.id}`;
// AN ITEM ANSWERED IS OFF EVERY LIST AT ONCE, not only the one it was answered in. The session has been
// told, so no button may tell it twice before the poll agrees; and the read kept for the next screen
// (usePoll's key) was made before the answer, so the Queue opened after answering in a project's tab drew
// the item again. Kept beside those reads, per adapter.
//   For a minute, and only while the item still says what was answered. Past that the ledger is right: an
// item it goes on listing is open, and numbers start again with a new master, whose 3 is another question.
const ANSWERED_MS = 60_000;
const slot = (store, key, make) => { if (!store.has(key)) store.set(key, { data: make(), at: 0 }); return store.get(key).data; };
const answeredIn = (store) => slot(store, 'queue.answered', () => new Map());
// ON ITS WAY, AND NOT YET THERE. An answer is two calls to the server, and the screen does not wait for
// them: the window closes, the card goes, and these say what is still in flight and what was typed.
// Kept beside the reads and not in a component, so leaving the screen loses neither, and the Queue and a
// project's Queue tab cannot send one item twice. Both are keyed by the item AND hold its words:
// numbers start again with a new master, and its 3 is another question.
const sendingIn = (store) => slot(store, 'queue.sending', () => new Map());
const draftsIn = (store) => slot(store, 'queue.drafts', () => new Map());
// Answers whose own answer was lost, by item and words, and when each was first given.
const lostIn = (store) => slot(store, 'queue.lost', () => new Map());
const watchersIn = (store) => slot(store, 'queue.watchers', () => new Set());
const NO_DRAFT = { typed: '', error: '' };
// What an item's answers stand for (useStill): its words too, as above.
const askOf = (r) => `${keyOf(r)} ${r.text}`;

// THE QUEUE'S READS, and the one way an item is answered: for the Queue screen, and for the Queue tab of a
// project's page, whose count needs them while its list is not on the screen (project.jsx).
// `live` false reads nothing: a project's page with a session open has no tabs to count for.
export function useQueue(live = true) {
  const fleet = useFleet();
  const { data, error, loading, reload } = usePoll(() => (live ? fleet.waiting() : Promise.resolve(null)), live ? 5000 : 0, [live], live ? { key: 'waiting' } : undefined);
  // The ghosts' own read, and only of an app and a server that have them. A daemon from before them
  // answers 404: the phone's adapter then takes the page away (offers), the team app's has no `offers`,
  // and here it is no ghosts and not a failed read. Either way the Queue is what it was without them.
  const has = live && typeof fleet.ghosts === 'function' && (fleet.offers ? fleet.offers('ghosts') : true);
  const team = usePoll(() => (has ? fleet.ghosts().catch(e => { if (e.status === 404) return null; throw e; }) : Promise.resolve(null)), has ? 5000 : 0, [has], has ? { key: 'ghosts' } : undefined);
  const signIns = useSignIns(live);
  const store = useKeptReads(), [, drawn] = useState(0);
  const watchers = watchersIn(store), changed = () => watchers.forEach(f => f());
  useEffect(() => { const f = () => drawn(n => n + 1); watchers.add(f); return () => watchers.delete(f); }, [watchers]);
  const sending = (r) => sendingIn(store).get(keyOf(r)) === r.text;
  const draft = (r) => { const d = draftsIn(store).get(keyOf(r)); return d && d.of === r.text ? d : NO_DRAFT; };
  const keep = (r, part) => { draftsIn(store).set(keyOf(r), { ...draft(r), ...part, of: r.text }); changed(); };
  // An item on its way is off the list however long it takes; the minute starts when it has arrived.
  const gone = (r) => { if (yours(r) && sending(r)) return true; const a = answeredIn(store).get(keyOf(r)); return !!a && a.text === r.text && Date.now() - a.at < ANSWERED_MS; };
  // ANSWERING IS A MESSAGE FIRST: the session is told, then the ledger marks the item answered
  // (fleet_ledger answer). The other way round, a send that failed would leave an item off the
  // list that its session never heard about.
  //   NOTHING WAITS FOR IT, AND NOTHING IS SENT AGAIN BY ITSELF. A send that fails brings the card back
  // with what was typed. One with no answer (`unconfirmed`: the line dropped, a timeout) may have been
  // delivered, so it is said as that and not as a failure; and the same words given again are looked for in
  // the session first (sent.js): there already, only the item is marked. A look that fails sends and marks
  // nothing. True when it went and the list agrees.
  //   NOR FOR EVER: a call never answered kept its item off the list until the page was reloaded. Past the limit
  // (sent.js inTime) it is one with no answer, and the card comes back.
  const answer = async (r, said, option) => {
    if (sending(r)) return false;
    const session = r.session || 'master', key = keyOf(r), typed = draft(r).typed;
    sendingIn(store).set(key, r.text); keep(r, { error: '' });
    toast(t('phone.answerSending'));
    const done = () => { sendingIn(store).delete(key); changed(); };
    const back = (error) => { keep(r, { error }); toast(error, 'bad'); done(); return false; };
    const prompt = replyText(r, said), lost = lostIn(store), it = `${key} ${prompt}`, now = Math.floor(Date.now() / 1000);
    let there = 0;
    if (lost.has(it)) {
      try { there = await inTime(arrivedAt(fleet, itemProject(r), session, prompt, { since: lost.get(it) - SKEW_S })); }
      catch (e) { return back(lookFailed(e)); }
    }
    try { if (!there) await inTime(fleet.act('fleet_send', { project: itemProject(r), session, prompt })); }
    catch (e) {
      if (e.unconfirmed && !lost.has(it)) lost.set(it, now);
      return back(t(e.unconfirmed ? 'phone.answerUnconfirmed' : 'phone.answerFailed', { why: e.message }));
    }
    lost.delete(it);
    let marked = true;
    if (yours(r)) {
      try { await inTime(fleet.act('fleet_ledger', { project: itemProject(r), session, verb: 'answer', id: String(r.id), ...(option ? { option: option.key } : {}), text: said })); }
      // Sent and not marked: words stay, to be read again. An option's button would only say it twice.
      catch (e) { toast(t('phone.answerNotMarked', { why: e.message }), 'bad'); marked = !!option; }
      if (marked) answeredIn(store).set(key, { text: r.text, at: Date.now() });
    }
    // Only the words that went: something typed since, on a card that stayed, is not thrown away.
    if (draft(r).typed === typed) draftsIn(store).delete(key);
    done(); reload();
    return marked;
  };
  const items = (data?.items || []).filter(r => !gone(r));
  // Not before the leads' own read is in: their cards go above, and would push these down.
  const waits = data || error ? ghostWaits(team.data) : [];
  const ghostly = ghostProjects(team.data), logins = countedSignIns(signIns.data?.items, items, waits, ghostly);
  // Sessions stopped on the other-organization dialog, a card per profile, off the sign-ins' own read.
  const stopped = stoppedIn(signIns.data?.stopped);
  // A machine's disk filling up is no project's: its card is under All, and on no project's page.
  const disk = signIns.data?.disk || [];
  const chips = projectChips([...items, ...logins, ...stoppedChips(stopped)].filter(r => !ghostly.has(r.project)));
  // Every read this list is made of has answered, or failed: what a person is told of nothing waiting.
  const read = data && (team.data || !has || team.error || !team.loading);
  return { data, error, loading, reload, has, team, signIns, items, logins, stopped, disk, waits, chips, read, answer, sending, draft, keep };
}

const GhostsLost = () => <p class="waits-away muted" role="status"><Icon name="warning" /> <span>{t('phone.ghostsNotRead')}</span></p>;

export function Queue() {
  const q = useQueue();
  const { data, error, loading, reload, has, team, items, logins, stopped, disk, waits, chips, read } = q;
  const total = items.length + logins.length + stopped.length + disk.length + waits.length;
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
  const shownStopped = on === ALL ? stopped : stoppedIn(stopped, r => projectKey(r) === on);
  const shownDisk = on === ALL ? disk : [];
  return <PhoneScreen title={t('phone.queue')} error={notRead('read.waiting', error)} retry={reload} loading={loading}>
    {total ? <Chips chips={chips} all={total} ghosts={waits.length} on={on} onPick={pick} />
      // Its room while nothing has answered yet: the cards' skeleton is under it, and would be pushed down.
      : !read && !error ? <div class="chips queue-chips sk-chips" aria-hidden="true">{[3, 4, 5].map(w => <span key={w}><i class={`sk-bar w${w}`} /></span>)}</div> : null}
    <QueueList q={q} rows={mine} waits={theirs} logins={on === ALL ? null : shownLogins} stopped={shownStopped} disk={shownDisk}>
      {read && !mine.length && !theirs.length && !shownLogins.length && !shownStopped.length && !shownDisk.length ? <p class="empty">{t(away.length ? 'phone.nothingWaitingHere' : lost ? 'phone.nothingWaitingProjects' : 'phone.nothingWaiting')}</p> : null}
      {lost ? <GhostsLost /> : null}
      <WaitsAway hosts={away} />
    </QueueList>
  </PhoneScreen>;
}

// ONE PROJECT'S QUEUE, in the Queue tab of its own page (project.jsx): the same list, for the project the
// page is, with no chips. It neither reads nor keeps the Queue screen's choice.
//   DRAWN WHEN ALL OF IT IS READ, the skeleton standing until then: a sign-in stands above the items, and
// one read a moment later would push them down. The tab's count waits for the same moment (`ready`), so
// it is never a number the cards under it do not add up to.
//   A project on a machine that did not answer has a list nobody could read, and so has the ghosts' own
// project when they could not be read. It says that, and not that nothing waits.
export function queueShare(q, place) {
  const ready = !!(place && q.read && (q.signIns.data || q.signIns.error));
  return { ready, ...projectShare(place, { ...q, ghosts: q.team.data }) };
}
export function ProjectQueue({ q, project, share }) {
  const [name, host] = splitAddr(project), away = (q.data?.away || []).filter(h => h.key === host);
  // The ghosts' own project, by the read when there is one, else by the name it has unless it was given
  // another (lib/ghosts.mjs projectName).
  const lost = !!q.team.error && (name === 'ghosts' || ghostProjects(q.team.data).has(project));
  return <section class="fleet-extra project-queue" aria-label={t('phone.queue')}><ScreenRead error={notRead('read.waiting', q.error)} retry={q.reload} loading={!share.ready}>
    {share.ready ? <QueueList q={q} rows={share.rows} waits={share.waits} logins={share.logins} stopped={share.stopped}>
      {!share.n && !away.length && !lost ? <p class="empty">{t('phone.nothingWaitingProject')}</p> : null}
      {lost ? <GhostsLost /> : null}
      <WaitsAway hosts={away} />
    </QueueList> : null}
  </ScreenRead></section>;
}

// THE LIST, one for every place it is shown: its cards, the reply box and the Explain sheet. `logins` is
// the sign-ins to draw, null for every one read, and `stopped` the cards of sessions stopped on the
// other-organization dialog, and `disk` those of machines running out of disk; the lines under the cards
// are the caller's (children).
function QueueList({ q, rows, waits, logins, stopped, disk = [], children }) {
  const fleet = useFleet(), { answer, reload, chips, sending, draft, keep } = q;
  const [row, setRow] = useState(null);
  const [explaining, setExplaining] = useState(null), [asked, setAsked] = useState({});
  const reply = useStill(row ? askOf(row) : null, null, false);
  const { grid, around } = useMoved();
  const go = (r, said, option) => answer(r, said, option).then(ok => { if (ok && (option || r === explaining)) toast(t('phone.answered')); });
  const send = () => {
    const { typed } = draft(row);
    if (!typed.trim() || sending(row) || !reply.take()) return;
    setRow(null); answer(row, typed);
  };
  const explain = async (r) => {
    setExplaining(r);
    const live = r.explain || {};
    if (live.text || (live.askedAt && !live.failed)) return;
    try {
      const out = await fleet.act('fleet_ledger', { project: itemProject(r), session: r.session || 'master', verb: 'explain', id: String(r.id) });
      setAsked(a => ({ ...a, [keyOf(r)]: { at: Date.now(), queued: !!(out && out.queued) } }));
      reload();
    } catch (e) { setAsked(a => ({ ...a, [keyOf(r)]: { at: Date.now(), failed: e.message } })); }
  };
  // The card that takes this one's place in a moment waits as one that moved does.
  const choose = (r, o) => { around.last = askOf(r); around.leftAt = performance.now(); go(r, optionLine(o), o); };
  // The sheet's row is the ledger's own, answered here or not: gone from it the moment an answer went in,
  // the sheet would say the item had left the list on its way to closing.
  const live = explaining ? (q.data?.items || []).find(x => keyOf(x) === keyOf(explaining)) || null : null;
  return <>
    <PendingSignIns read={q.signIns} only={logins && ((r) => logins.some(x => x.id === r.id && x.project === r.project))} stopped={stopped} disk={disk} />
    <Around.Provider value={around}><div class="extra-grid" ref={grid}>{rows.map(r => r.state === 'held' ? <HeldCard key={keyOf(r)} row={r} />
    : <ForYouCard key={keyOf(r)} r={r} onReply={() => setRow(r)} onExplain={() => explain(r)}
        onChoose={(o) => choose(r, o)}
        profile={chips.find(c => c.key === projectKey(r))?.profile} />)}{waits.map(w => <GhostWaitCard key={w.key} w={w} />)}</div></Around.Provider>
    {children}
    {row ? <Modal at={reply.at} title={joinMeta(t('phone.reply'), row.project, row.id == null ? null : `#${row.id}`)} onClose={() => setRow(null)}>
      <div class="modal-body">
        <p>{row.text}</p>
        <About r={row} />
        <p class="muted">{t(yours(row) ? 'phone.replyHintYours' : 'phone.replyHint')}</p>
        <label class="field"><span>{t('phone.reply')}</span><textarea rows={4} value={draft(row).typed} onInput={e => keep(row, { typed: e.currentTarget.value })} /></label>
        {draft(row).error ? <p class="err" role="alert">{draft(row).error}</p> : null}
      </div>
      <footer class="foryou-send"><Btn kind="primary" disabled={sending(row) || !draft(row).typed.trim()} aria-disabled={reply.still ? undefined : 'true'} onClick={send}>{t('common.send')}</Btn></footer>
    </Modal> : null}
    {explaining ? <ExplainSheet row={live} was={explaining} asked={asked[keyOf(explaining)]} reload={reload}
      draft={draft(explaining).typed} setDraft={(v) => keep(explaining, { typed: v })} failure={draft(explaining).error}
      onAnswer={(said, option) => { setExplaining(null); go(explaining, said, option); }}
      onAgain={() => { setAsked(a => ({ ...a, [keyOf(explaining)]: null })); explain({ ...explaining, explain: null }); }}
      onClose={() => setExplaining(null)} /> : null}
  </>;
}

// WHAT IS AROUND THE CARDS HAS MOVED THEM: one answered above, a sign-in read late, the row of chips, a
// text that wraps. They are told as a chat's are (ui.jsx Around), in the page's own scroller. Nothing here
// sets its scroll, so any other offset is the person's hand (`ours`).
function useMoved() {
  const grid = useRef(null), box = useRef(null), made = useRef(null);
  if (!made.current) made.current = { box, ours: { current: -Infinity }, cards: new Set(), last: null, leftAt: 0 };
  const around = made.current;
  const stirred = () => { for (const look of around.cards) look(); };
  useLayoutEffect(() => {
    box.current = grid.current.closest('.main');
    const page = grid.current.closest('.page');
    if (!page || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(stirred);
    ro.observe(page);
    return () => ro.disconnect();
  }, []);
  // The order of the cards can change with the page as tall as before.
  useLayoutEffect(stirred);
  return { grid, around };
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

function ForYouCard({ r, onReply, onExplain, onChoose, profile = '' }) {
  const label = r.state === 'question' ? t('phone.queueState.question') : ['waiting', 'replied'].includes(r.state) ? t(`phone.queueState.${r.state}`) : r.state;
  // A step's reason names the request it unblocks. With nothing better said, that request is what the
  // step is about, quoted right above (ledger.js stepPlain), and is not said twice.
  const reason = r.plain?.by === 'turn' ? '' : typeof r.reason === 'string' ? r.reason : r.reason?.text;
  const card = !!(r.recommended && r.options?.length && yours(r));
  const self = useRef(null), wait = useStill(card ? askOf(r) : null, self);
  return <article ref={self} class={`card extra-card s-yellow foryou-card${card ? ' decision-card' : ''}`}><span class="pill c-yellow">{label}</span>
    <h3>{joinMeta(splitAddr(r.project)[0], r.id == null ? null : `#${r.id}`, r.n ? t('phone.questionN', { num: r.n }) : null)}</h3>
    <p>{r.text}</p>
    <About r={r} />
    {card ? <div class="foryou-choices" role="group" aria-label={t('phone.answerIt')}>{r.options.map(o => {
        const rec = o.key === r.recommended;
        return <Btn key={o.key} kind={rec ? 'primary' : ''} aria-disabled={wait.still ? undefined : 'true'} onClick={() => { if (wait.take()) onChoose(o); }}>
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
function ExplainSheet({ row, was, asked, reload, draft, setDraft, failure, onAnswer, onAgain, onClose }) {
  const r = row || was, ex = (row && row.explain) || null;
  const session = r.session || 'master';
  const failed = (asked && asked.failed) || (ex && ex.failed) || '';
  const pending = !failed && !(ex && ex.text) && !!row;
  useEffect(() => {
    if (!pending) return undefined;
    const iv = setInterval(() => { if (!document.hidden) reload(); }, PENDING_POLL_MS);
    return () => clearInterval(iv);
  }, [pending, reload]);
  // What stands over the answers is part of what they stand for: the explanation arrives there and pushes
  // them down the sheet, under a finger that was coming down on something else.
  const wait = useStill(row ? [askOf(r), ex?.text, failed, asked?.queued ? 'queued' : ''].join('\x1f') : null), notReady = wait.still ? undefined : 'true';
  const go = (said, option) => { if (String(said || '').trim() && wait.take()) onAnswer(String(said).trim(), option); };
  const status = !row ? <p class="muted">{t('phone.explainGone')}</p>
    : ex && ex.text ? <div class="explain-text"><Markdown text={ex.text} /><p class="muted">{joinMeta(t('phone.explainedBy', { session }), ex.at ? ago((Date.now() - ex.at) / 1000) : '')}</p></div>
    : failed ? <div class="explain-wait"><p class="err" role="alert">{t('phone.explainFailed', { why: failed })}</p><Btn onClick={onAgain}>{t('phone.explainRetry')}</Btn></div>
    : <div class="explain-wait" role="status"><span class="explain-dots" aria-hidden="true" /><p>{asked && asked.queued ? t('phone.explainQueued', { session }) : t('phone.explainAsking', { session })}</p></div>;
  return <Modal sheet at={wait.at} title={joinMeta(t('phone.explain'), splitAddr(r.project)[0], r.id == null ? null : `#${r.id}`)} onClose={onClose}>
    <div class="modal-body explain-sheet">
      <blockquote class="explain-ask">{r.text}</blockquote>
      {status}
      {row && ex && ex.text ? <button type="button" class="link-btn" onClick={onAgain}>{t('phone.explainAgain')}</button> : null}
      {row ? <section class="explain-answer" aria-label={t('phone.answerIt')}>
        <h4>{t('phone.answerIt')}</h4>
        {r.options?.length ? <div class="explain-options">{r.options.map(o => <Btn key={o.key} aria-disabled={notReady} onClick={() => go(optionLine(o), o)}>{optionLine(o)}</Btn>)}</div> : null}
        <label class="field"><span>{r.options?.length ? t('phone.answerOwnWords') : t('phone.answerWords')}</span><textarea rows={3} value={draft} onInput={e => setDraft(e.currentTarget.value)} /></label>
        {failure ? <p class="err" role="alert">{failure}</p> : null}
        <Btn kind="primary" disabled={!draft.trim()} aria-disabled={notReady} onClick={() => go(draft)}>{t('common.send')}</Btn>
      </section> : null}
    </div>
  </Modal>;
}
