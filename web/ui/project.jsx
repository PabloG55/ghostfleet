import { useState, useMemo } from 'preact/hooks';
import { STATUS, StatusMark, statusOf, StatusPill, Btn, usePoll, ago, toast, Modal, Confirm, ProjectName } from './ui.jsx';
import { Skeleton, SkelLine, AsOf } from './skeleton.jsx';
import { SessionView } from './session.jsx';
import { t, locale, worded } from './i18n.js';
import { Icon } from './icon.jsx';
import { Select } from './select.jsx';
import { useFleet, useSlot } from './adapter.jsx';
import { useKeys, moveFocus, dirOf, typeIntoComposer, focusComposer, projectTo } from './keyboard.jsx';
import { cycleName } from './keys.js';
import { ProjectTabs, ToolPanel, Away, offers as offersTools, toolTo } from './terminal.jsx';
import { useQueue, queueShare, ProjectQueue } from './queue.jsx';
import { pageProject } from './queue-filter.js';
import { useKept } from './back.jsx';
import { back } from './history.js';
import { leadFirst, sections } from './order.js';
import { useWake } from './wake.jsx';
import { notReadProject } from './why.js';
import { Unread } from './unread.jsx';

// Grouped by what each one asks of a person, in the order it should be looked at.
const GROUPS = Object.values(worded({
  need: { id: 'need', has: (s) => s === 'need-you' },
  work: { id: 'work', has: (s) => s === 'working' || s === 'starting' },
  ready: { id: 'ready', has: (s) => s === 'ready' || s === 'interrupted' || s === 'limit' },
  rest: { id: 'rest', has: () => true },
}, 'group', ['title', 'hint']));

// `cardFoot(card)` is an app's slot (adapter.jsx): what a card says at its foot — in the team
// app, whose it is and who else has it open. A card with no foot has no foot row.
//   `waking`: its wake is out (wake.jsx), so it reads Starting until the wake answers — the same
// pill and the same width as the state it is about to be in, so nothing on the card moves.
export function Card({ c, active, compact, waking, onOpen }) {
  const st = waking ? 'starting' : statusOf(c);
  const foot = useSlot('cardFoot')(c);
  return (
    <article class={`card s-${(STATUS[st] || STATUS.unknown).color}${active ? ' active' : ''}${compact ? ' compact' : ''}`}
             tabIndex={0} aria-busy={waking ? 'true' : undefined} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <div class="card-top">
        <StatusPill status={st} small />
        <span class="age">{c.age != null ? ago(c.age) : ''}</span>
      </div>
      <h3>{c.name}{c.lead ? <span class="tag">{t('common.lead')}</span> : null}</h3>
      {c.label ? <span class="card-label"><Icon name="tag" /> {c.label}</span> : null}
      <div class="card-meta">
        <span class="branch" title={t('project.branch')}><Icon name="branch" /> {c.branch || '—'}</span>
        {/* The agent when it is not Claude, as the desk's card draws it: a lost codex card reopens
            with `codex resume`, and nothing else on the card says which of the two it is */}
        {c.agent && c.agent !== 'claude' ? <span class="tag agent">{c.agent}</span> : null}
        {c.pr ? <span class="tag pr">PR {c.pr}</span> : null}
        {c.queued ? <span class="tag">{t('project.queued', { n: c.queued })}</span> : null}
        {c.sched ? <span class="tag sched" title={c.sched.msg || ''}><Icon name="clock" /> {new Date(c.sched.at * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span> : null}
      </div>
      {!compact && c.msg ? <p class="card-msg">{c.msg}</p> : null}
      {foot ? <div class="card-foot">{foot}</div> : null}
    </article>
  );
}

// Slots (adapter.jsx): `filterChips({ cards, filter, setFilter })` draws a row of filters over
// the groups and `filterCards(cards, filter)` applies the one picked — the team app's "mine",
// "of a teammate", "nobody's". The filter is a value this view keeps per history entry ('all'
// to start), so a page gone back to has the chip that was picked; an app with no filters shows
// every card.
//   `projects` is the app's list, null until it is read: this page's address names no profile, and its
// Queue tab has to know which profile's items are its own (queue-filter.js pageProject).
const allCards = (cards) => cards;
export function ProjectView({ project, session, tool = null, projects = null }) {
  const fleet = useFleet();
  const filterCards = useSlot('filterCards', allCards), filterChips = useSlot('filterChips');
  const { data: g, error, reload, at, stale } = usePoll(() => fleet.grid(project), 3000, [project], { key: `grid:${project}` });
  // Its Queue tab (queue.jsx), wherever the app has a Queue. Read on every tab, for the tab's count.
  const queues = typeof fleet.waiting === 'function' && (fleet.offers ? fleet.offers('queue') : true);
  const q = useQueue(queues && !session), share = queueShare(q, pageProject(project, projects, g));
  const tabs = <ProjectTabs project={project} tool={tool} queue={queues ? { n: share.ready ? share.n : null } : null} />;
  const [filter, setFilter] = useKept('project.filter', 'all');
  const [spawn, setSpawn] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const cards = useMemo(() => filterCards(g?.cards || [], filter), [g, filter]);
  // The sidebar's order, and the swipe's, which walks the sessions in the order the list draws
  // them: the lead first (order.js), then the wire's order.
  const listed = useMemo(() => leadFirst(g?.cards || []), [g]);
  const open = (name) => fleet.go(`/p/${encodeURIComponent(project)}/s/${encodeURIComponent(name)}`);
  // A TAP THAT GOES TO A SESSION wakes it first when it is asleep (wake.jsx), and opens it once the
  // wake has said yes and the grid has been read again, so the card it leaves behind is no longer
  // Asleep. A failed wake opens nothing and says why. Moving between sessions (the swipe, ← / →)
  // is not a tap on one, and goes on opening whatever is there without waking it.
  const wk = useWake();
  const enter = (name) => {
    const c = (g?.cards || []).find(x => x.name === name);
    if (c && c.asleep && !c.lost) return wk.wake(project, name, async () => { await reload(); open(name); });
    return open(name);
  };
  // The phone's swipe across the chat: the next or previous session in the order the list draws
  // them, stopping at the ends rather than wrapping — a wrap on a list with no visible edge reads
  // as "it did not move". Replaced, not pushed, so back leaves the project rather than walking
  // back through every session swiped past.
  const step = (d) => {
    const names = listed.map(c => c.name), at = names.indexOf(session), to = at + d;
    if (at < 0 || to < 0 || to >= names.length) return;
    fleet.go(`/p/${encodeURIComponent(project)}/s/${encodeURIComponent(names[to])}`, { replace: true });
  };
  const current = session && g ? g.cards.find(c => c.name === session) : null;

  const removeWorktree = (w) => setConfirm({
    title: t('project.rmTitle'), action: t('project.rmAction'), danger: true,
    body: <p>{t('project.rmBody.a')}<code>{w.path}</code>{t('project.rmBody.b')}<code>{w.branch}</code>{t('project.rmBody.c')}</p>,
    onYes: async () => {
      try { const r = await fleet.act('fleet_worktree_remove', { project, path: w.path }, { confirm: true }); toast(r.text || t('project.rmDone'), 'good'); }
      catch (e) { toast(e.message, 'bad'); }
      reload();
    },
  });

  const lead = (g?.cards || []).find(c => c.lead);
  const leadUp = lead && !lead.lost && !lead.asleep && statusOf(lead) !== 'parked';

  // The desk's keys, the grid's or an attached session's (keyboard.jsx; README "The keys").
  // Digits count the cards in the fleet's own order, the desk's numbering, not the groups'.
  const hasSelection = () => { try { return String(getSelection() || '') !== ''; } catch { return false; } };
  // ` from a session is tmux's detach, and here it is back (history.js): to the screen the
  // session was opened from, the same step as the browser's back and the session's ← link. A
  // session opened by a link has no such screen and goes to its project's sessions.
  const sessionBack = () => back(projectTo(project));
  const cycle = (d) => {
    const cs = g?.cards || [];
    const names = [...cs.filter(c => c.lead), ...cs.filter(c => !c.lead)].map(c => c.name);
    const next = cycleName(names, session, d);
    if (next && next !== session) open(next);
  };
  useKeys((key, e, layer) => {
    const { k, lk, ctrl } = key;
    const cs = g?.cards || [];
    if (session) {
      // Ctrl-a, then: g / d back · s the grid · p Projects · f the jump chord · ← / → cycle ·
      // t the terminal · n the editor. The last two are the desk's Ctrl-t and Ctrl-n, which a
      // browser keeps for a tab and a window before the page hears them; Ctrl-a t and Ctrl-a n are
      // the desk's other spelling of each, so they are the one a page can have.
      if (layer.prefix) {
        layer.prefix = false;
        if (ctrl) return lk === 'a';           // Ctrl-a Ctrl-a: a literal Ctrl-a, and no terminal to send it to
        if (lk === 'g' || lk === 'd') sessionBack();
        else if (lk === 's') fleet.go(projectTo(project));
        else if (lk === 'p') fleet.go('/');
        else if (lk === 'f') layer.startJump();
        else if (k === 'ArrowRight') cycle(1);
        else if (k === 'ArrowLeft') cycle(-1);
        else if ((lk === 't' || lk === 'n') && offersTools(fleet, project)) fleet.go(toolTo(project, session, lk === 't' ? 'term' : 'edit'));
        return true;
      }
      if (ctrl) {
        if (lk === 'a') { layer.prefix = true; return true; }
        if (lk === 's') { fleet.go(projectTo(project)); return true; }
        return false;                          // Ctrl-f and Ctrl-p are every screen's
      }
      if (k === '`') { sessionBack(); return true; }
      if (key.shift && (k === 'ArrowRight' || k === 'ArrowLeft')) { cycle(k === 'ArrowRight' ? 1 : -1); return true; }
      // Everything else at the desk goes to the agent: here, typed into the composer.
      if (k.length === 1 && !key.alt) return typeIntoComposer(k);
      if (k === 'Enter') return focusComposer();
      return false;
    }
    if (ctrl) return lk === 'c' && !hasSelection() ? layer.toLead(project, cs) : false;
    const d = dirOf(key);
    if (d) { moveFocus('.main .cards .card', d); return true; }
    if (key.alt) return false;
    if (k === 'n' || k === 'N') { setSpawn({}); return true; }
    if (k === 'q' || k === '`') return layer.toLead(project, cs);
    if (/^[1-9]$/.test(k)) { const c = cs[Number(k) - 1]; if (c) enter(c.name); return true; }
    return false;
  });
  const [waking, setWaking] = useState(false);
  const wake = async () => {
    setWaking(true);
    try { const r = await fleet.lead(project); toast(r.started ? t('project.leadReady') : t('project.leadWasOpen'), 'good'); reload(); }
    // An asleep lead that would not wake is a failed wake like any other session's, and says so
    // in the same sheet; the lead's other ways down keep their line.
    catch (e) { if (lead && lead.asleep && !lead.lost) wk.fail(project, lead.name, e.message, () => reload()); else toast(t('project.leadFailed', { why: e.message }), 'bad'); }
    finally { setWaking(false); }
  };
  // REOPEN ALL LOST, the grid's R: after a reboot every session the machine killed is a card,
  // and this is ⏎ on each in turn, lead first and then in the order the list draws them. Each
  // is fleet_reopen, so each comes back on ITS OWN conversation by id, and one at a time: the
  // next starts once the last has answered, so a fleet of twelve does not start twelve agents
  // in the same second. Never by itself; it is a button, behind a yes.
  const lostCards = (g?.cards || []).filter(c => c.lost);
  const [reopening, setReopening] = useState(null);
  const reopenAll = () => setConfirm({
    title: t('project.reopenAllTitle', { n: lostCards.length }), action: t('project.reopenAll'),
    body: <p>{t('project.reopenAllBody')}</p>,
    onYes: async () => {
      const names = [...lostCards.filter(c => c.lead), ...lostCards.filter(c => !c.lead)].map(c => c.name);
      const failed = [];
      for (const [i, name] of names.entries()) {
        setReopening({ at: i + 1, of: names.length });
        try { await fleet.act('fleet_reopen', { project, session: name }); }
        catch (e) { failed.push(`${name}: ${e.message}`); }
      }
      setReopening(null);
      toast(failed.length ? t('project.reopenAllSome', { ok: names.length - failed.length, n: names.length, why: failed.join('; ') })
                          : t('project.reopenAllDone', { n: names.length }), failed.length ? 'bad' : 'good');
      reload();
    },
  });
  const termWhy = typeof fleet.termWhy === 'function' ? fleet.termWhy(project) : '';
  const header = (
    <header class="page-head proj-head">
      <div>
        <h1 class="name"><ProjectName name={project} /></h1>
        <p class="muted">{g ? `${t('project.sessions', { n: g.cards.length })} · ${t('project.freeWts', { n: g.free_worktrees?.length || 0 })}` : error ? '\u00a0' : <SkelLine w="14em" />}</p>
        {/* A tab that is missing for a reason says the reason (the phone: another machine's shell) */}
        {termWhy ? <p class="muted term-why">{termWhy}</p> : null}
      </div>
      <div class="row wrap">
        {g && !leadUp ? (
          <Btn kind="ghost" disabled={waking} onClick={wake} title={t('project.leadIs')}>
            {waking ? t('status.starting') + '…' : !lead ? <><Icon name="play" /> {t('project.leadStart')}</> : lead.lost ? <><Icon name="refresh" /> {t('project.leadReopen')}</> : lead.asleep ? <><Icon name="sun" /> {t('project.leadWake')}</> : <><Icon name="play" /> {t('project.leadResume')}</>}
          </Btn>
        ) : null}
        {/* From two: one lost session is its own card's reopen (or the lead's button above) */}
        {lostCards.length > 1 || reopening ? (
          <Btn kind="ghost" disabled={!!reopening} onClick={reopenAll} title={t('status.lost.hint')}>
            {reopening ? t('project.reopening', reopening) : <><Icon name="refresh" /> {t('project.reopenAllN', { n: lostCards.length })}</>}
          </Btn>
        ) : null}
        <Btn kind="primary" icon="plus" onClick={() => setSpawn({})}>{t('project.newSession')}</Btn>
      </div>
    </header>
  );
  const filters = filterChips({ cards: g?.cards || [], filter, setFilter });
  const modals = (
    <>
      {spawn ? <NewSession project={project} free={g?.free_worktrees || []} preset={spawn}
                           onClose={() => setSpawn(null)} onDone={(name) => { setSpawn(null); reload(); open(name); }} /> : null}
      {confirm ? <Confirm {...confirm} onClose={() => setConfirm(null)} /> : null}
      {wk.sheet}
    </>
  );

  const unread = error && !g ? <Unread say={notReadProject(project, error)} retry={reload} /> : null;
  // Its Queue tab, in place of its sessions. Ahead of a grid that could not be read, which is another
  // read: what waits on the person is still there to answer.
  if (tool === 'queue' && !session) return queues
    ? <div class="page">{header}{tabs}{unread}<ProjectQueue q={q} project={project} share={share} />{modals}</div>
    : <Away to={projectTo(project)} />;
  if (unread) return <div class="page">{header}{unread}</div>;

  if (session) {
    return (
      <div class="split">
        <aside class="split-list">
          <div class="split-head">
            {/* the list's name, not a back: the session's own ← says where back goes */}
            <a class="link split-name" href={`#${projectTo(project)}`}><ProjectName name={project} /></a>
            <Btn kind="ghost sm" icon="plus" onClick={() => setSpawn({})}>{t('project.new')}</Btn>
          </div>
          {!g && !error ? <Skeleton shape="rows" n={4} /> : null}
          {listed.map(c => <Card key={c.name} c={c} compact active={c.name === session} waking={wk.waking(project, c.name)} onOpen={() => enter(c.name)} />)}
        </aside>
        <SessionView key={`${project}/${session}`} project={project} name={session} card={current} waiting={!g && !error} tool={tool}
                     onChanged={reload} onGone={sessionBack} onStep={step}
                     startLead={g && !lead && session === 'master' && !waking ? wake : null} />
        {modals}
      </div>
    );
  }

  const secs = sections(cards, GROUPS, statusOf);

  // A project's Terminal or Editor tab (terminal.jsx), in place of its sessions.
  if (tool) return <div class="page page-tool">{header}{tabs}<ToolPanel key={tool} project={project} kind={tool} />{modals}</div>;

  return (
    <div class="page">
      {header}
      {tabs}
      {filters}
      <AsOf at={at} stale={stale} />
      {/* the lead's card stands above the first heading once the data lands, so its shape does too */}
      {!g && !error ? <><section class="group g-lead"><Skeleton shape="cards" box="cards" n={1} /></section>
        <section class="group"><h2><SkelLine w="9em" /></h2><Skeleton shape="cards" box="cards" n={3} /></section></> : null}
      {g && !g.cards.length ? (
        <div class="empty">
          <p><b>{t('project.empty')}</b></p>
          <p class="muted">{t('project.emptyWhy')}</p>
          <Btn kind="primary" icon="plus" onClick={() => setSpawn({})}>{t('project.openFirst')}</Btn>
        </div>
      ) : null}
      {/* The lead first, above every heading and wearing its own state (order.js); then the groups,
          without it. */}
      {secs.lead ? (
        <section class="group g-lead">
          <div class="cards"><Card c={secs.lead} waking={wk.waking(project, secs.lead.name)} onOpen={() => enter(secs.lead.name)} /></div>
        </section>
      ) : null}
      {secs.groups.map(({ gr, list }) => {
        if (!list.length) return null;
        return (
          <section key={gr.id} class={`group g-${gr.id}`}>
            <h2>{gr.title} <span class="count">{list.length}</span><small>{gr.hint}</small></h2>
            <div class="cards">{list.map(c => <Card key={c.name} c={c} waking={wk.waking(project, c.name)} onOpen={() => enter(c.name)} />)}</div>
          </section>
        );
      })}
      {g && (g.cards.length || g.free_worktrees?.length) ? (
        <section class="group">
          <h2>{t('project.tree')} <small>{t('project.treeHint')}</small></h2>
          <Tree g={g} open={enter} onReuse={(w) => setSpawn({ reuse: w.path })} onRemove={removeWorktree} />
        </section>
      ) : null}
      {modals}
    </div>
  );
}

// Who hangs from whom: the lead, the workers it (or a person) opened, the sub-workers a
// worker opened in turn (card.parent), and the folders nobody is using. `treeOwner(card)` is an
// app's slot for the end of each row: whose session it is.
function Tree({ g, open, onReuse, onRemove }) {
  const treeOwner = useSlot('treeOwner');
  const cards = g.cards || [];
  const lead = cards.find(c => c.lead);
  const kids = (name) => cards.filter(c => !c.lead && (c.parent || null) === name);
  const top = cards.filter(c => !c.lead && (!c.parent || !cards.some(x => x.name === c.parent)));
  const Row = ({ c, depth }) => {
    const st = statusOf(c), meta = STATUS[st] || STATUS.unknown;
    return (
      <>
        <button class={`tree-row c-${meta.color}`} style={{ '--d': depth }} onClick={() => open(c.name)}>
          <span class="tree-branch" aria-hidden="true">{depth ? '└─' : ''}</span>
          <b class="tree-glyph"><StatusMark status={st} /></b>
          <span class="tree-name">{c.lead ? t('common.lead') : c.name}{c.label ? <em> · {c.label}</em> : null}</span>
          <span class="tree-meta"><Icon name="folder" /> {c.folder || '—'} · <Icon name="branch" /> {c.branch || '—'}</span>
          <span class="tree-st">{meta.label}</span>
          {treeOwner(c)}
        </button>
        {kids(c.name).map(k => <Row key={k.name} c={k} depth={depth + 1} />)}
      </>
    );
  };
  return (
    <div class="tree">
      {lead ? <Row c={lead} depth={0} /> : <div class="tree-row static"><span class="muted">{t('project.noLead')}</span></div>}
      {top.map(c => <Row key={c.name} c={c} depth={1} />)}
      {(g.free_worktrees || []).map(w => (
        <div class="tree-row free-row" key={w.path} style={{ '--d': 1 }}>
          <span class="tree-branch" aria-hidden="true">└─</span>
          <b class="tree-glyph">○</b>
          <span class="tree-name">{w.path.split('/').pop()} <em class="muted">{t('project.free')}</em></span>
          <span class="tree-meta"><Icon name="branch" /> {w.branch} · {w.path}</span>
          <span class="row">
            <Btn kind="ghost sm" onClick={() => onReuse(w)}>{t('project.openHere')}</Btn>
            <Btn kind="ghost sm danger" onClick={() => onRemove(w)}>{t('common.delete')}</Btn>
          </span>
        </div>
      ))}
    </div>
  );
}

const slugify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// `spawnOwner({ value, onChange })` is an app's slot: who the new session belongs to. `value`
// starts undefined, which an adapter's act() reads as "the person asking", as the team server does.
function NewSession({ project, free, preset, onClose, onDone }) {
  const fleet = useFleet();
  const spawnOwner = useSlot('spawnOwner');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [owner, setOwner] = useState(undefined);
  const [where, setWhere] = useState(preset.reuse || 'new');
  const [branch, setBranch] = useState('');
  const [from, setFrom] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = slugify(name);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const args = { project, name: n, prompt: prompt.trim() || undefined, model: model || undefined,
                   branch: branch.trim() || undefined, from: from.trim() || undefined };
    if (where === 'new') { if (free.length) args.force_new = true; } else args.reuse = where;
    try { const r = await fleet.act('fleet_spawn', args, { owner }); toast(r.text?.split('\n')[0] || t('project.created'), 'good'); onDone(n); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('project.newSession')} onClose={onClose} wide>
      <form onSubmit={submit} class="stack modal-body">
        <p class="muted">{t('project.newWhy')}</p>
        <label class="field"><span>{t('auth.name')}</span>
          <input value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder={t('project.namePh')} autoFocus />
          {name && n !== name ? <small class="muted">{t('project.willBe')} <code>{n}</code></small> : null}</label>
        <label class="field"><span>{t('project.what')}</span>
          <textarea rows={5} value={prompt} onInput={(e) => setPrompt(e.currentTarget.value)}
                    placeholder={t('project.whatPh')} /></label>
        <div class="grid2">
          {spawnOwner({ value: owner, onChange: setOwner })}
          <Select label={t('project.where')} value={where} onChange={setWhere}
                  options={[{ value: 'new', label: t('project.newWt') },
                    ...free.map(w => ({ value: w.path, label: t('project.reuse', { name: w.path.split('/').pop(), branch: w.branch }) }))]} />
        </div>
        <details class="advanced">
          <summary>{t('project.advanced')}</summary>
          <div class="grid3">
            <label class="field"><span>{t('project.branch')}</span><input value={branch} onInput={(e) => setBranch(e.currentTarget.value)} placeholder={n || t('project.sameAsName')} /></label>
            <label class="field"><span>{t('project.from')}</span><input value={from} onInput={(e) => setFrom(e.currentTarget.value)} placeholder={t('project.fromPh')} /></label>
            <Select label={t('project.model')} value={model} onChange={setModel}
                    options={[{ value: '', label: t('project.accountModel') }, { value: 'opus', label: 'Opus' },
                      { value: 'sonnet', label: 'Sonnet' }, { value: 'haiku', label: 'Haiku' }]} />
          </div>
        </details>
        {err ? <p class="err said" role="alert">{err}</p> : null}
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!n || busy}>{busy ? t('common.creating') : t('project.create')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}
