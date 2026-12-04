// web/ui/ghosts.jsx — Ghosts: named helpers a person talks to, for someone who never used Claude Code.
//
// A ghost is one ghostfleet session running claude in a folder of its own (lib/ghosts.mjs), so
// nothing here is new machinery: its chat is the session's chat (session.jsx SessionView), its
// status is the session's card, it sleeps and wakes as every session does, and its heartbeat and
// routines are automations. This page is the roster, the chat and the Edit form; the server does
// the rest, on the same routes `fleet-ghost` calls (bin/fleet-ghost.mjs), so a ghost made either
// way is one.
//
// A GHOST IS MADE BY TALKING TO IT, not by filling in a form (GhostIntro): opening the page with
// none makes "Ghost" and opens its chat, where it asks for a name, a colour and what it is for,
// one tap each. Nothing about schedules is asked: a person who wants one asks the ghost, which
// sets it up itself (lib/ghosts-model.mjs, its CLAUDE.md).
//
// THE LAYOUT, from the apps the owner pointed at (the PR says which took what):
//   - the roster is the thing, not the conversations: one row per ghost, its ship in its own
//     colour, its name, one status and when it was last active;
//   - the chat beside it on a desk; on a phone the roster is the first page and a ghost opens on
//     its own, with a way back named "Ghosts";
//   - Edit is a form, a modal on a desk and a bottom sheet on a phone, with Save pinned; nothing
//     opens by pushing the page down.
// The hull is the ghost's colour and says WHO it is; the lamp and the motion are the session's
// status, as on every boat in the app, and say what it is doing.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { SessionView, Said } from './session.jsx';
import { Ship } from './fleet.jsx';
import { Btn, Modal, Confirm, SendBtn, Markdown, usePoll, toast, ago, STATUS } from './ui.jsx';
import { sendsOnEnter } from './keys.js';
import { Select } from './select.jsx';
import { Skeleton } from './skeleton.jsx';
import { BackLink } from './back.jsx';
import { Icon } from './icon.jsx';
import { DAY_NAMES, describeTrigger } from './automations-model.js';
import { useUiMode } from './mode.jsx';
import { t } from './i18n.js';
import { GHOST_COLORS, LIMITS, SETUP_STEPS } from '../../lib/ghosts-model.mjs';
import './ghosts.css';

const HEARTBEATS = [0, 30, 60, 120, 240, 480, 720, 1440];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const hbWords = (m) => (m % 1440 === 0 ? t('ghosts.hb.day') : m % 60 === 0 ? t('ghosts.hb.hours', { n: m / 60 }) : t('ghosts.hb.minutes', { n: m }));
// A ghost still being introduced has no session yet, and that is not "Stopped": it is new.
const introducing = (g) => !!g.setup && g.setup.step !== 'done';
const stateOf = (g) => (introducing(g) ? 'new' : g.status);
const shipState = (status) => (status === 'stopped' || status === 'new' ? 'idle' : status);
const statusWord = (status) => (status === 'new' ? t('ghosts.intro.status') : status === 'stopped' ? t('ghosts.stopped') : (STATUS[status] || STATUS.unknown).label);
const statusColor = (status) => (status === 'stopped' || status === 'new' ? 'grey' : (STATUS[status] || STATUS.unknown).color);
const rank = (g) => (g?.setup ? SETUP_STEPS.indexOf(g.setup.step) : SETUP_STEPS.length);
const route = (slug) => `/ghosts/${encodeURIComponent(slug)}`;

// Ghosts-only (app.jsx): on a desk there is no sidebar, so Settings is reached from here. Anywhere
// else the sidebar has it, and a second gear would be a second way to the same place.
const SettingsGear = () => (
  <a href="#/settings" class="icon-btn ghosts-gear" title={t('nav.settings')} aria-label={t('nav.settings')}><Icon name="gear" /></a>
);

// A desk shows the roster and the chat side by side; a phone shows one at a time.
function useWide() {
  const q = typeof matchMedia === 'function' ? matchMedia('(min-width: 901px)') : null;
  const [w, setW] = useState(() => (q ? q.matches : true));
  useEffect(() => {
    if (!q) return undefined;
    const f = () => setW(q.matches);
    q.addEventListener('change', f);
    return () => q.removeEventListener('change', f);
  }, []);
  return w;
}

export function Ghosts({ id }) {
  const fleet = useFleet();
  const wide = useWide();
  const only = useUiMode(fleet).mode === 'ghosts';
  const { data, error, loading, reload } = usePoll(() => fleet.ghosts(), 4000, [], { key: 'ghosts' });
  const [form, setForm] = useState(null);               // null | { ghost } (Edit)
  const ghosts = data?.ghosts || [];
  const principal = ghosts.find(g => g.principal);
  // A desk always has someone open: the one asked for, else the principal (the one the owner
  // talks to), else the first. A phone opens one only when asked.
  const sel = ghosts.find(g => g.slug === id) || (wide ? principal || ghosts[0] : null) || null;
  const max = data?.max || 12;
  const full = ghosts.length >= max;
  const done = (slug) => { setForm(null); reload(); if (slug) fleet.go(route(slug)); };
  // NEW GHOST MAKES ONE AND OPENS ITS CHAT, where it introduces itself (GhostIntro). The server
  // names it ("Ghost 2", …) and gives it the first colour nobody has.
  const [adding, setAdding] = useState(false);
  const openNew = async () => {
    setAdding(true);
    try { const r = await fleet.ghostVerb('setup', { new: true }); reload(); fleet.go(route(r.ghost.slug)); }
    catch (e) { toast(e.message || String(e), 'bad'); }
    finally { setAdding(false); }
  };
  // NO GHOSTS IS NOT A PAGE OF ITS OWN. Opened with none, the page makes "Ghost" and goes straight
  // to its chat: there was a screen saying there were none, with one button on it, and the button
  // was the only thing anyone could do there. Made once per visit; a refusal is said where the
  // roster would be, with a way to ask again, rather than asked again on every poll.
  const [making, setMaking] = useState({ busy: false, err: '' });
  const asked = useRef(false);
  useEffect(() => {
    if (!data || ghosts.length || data.conflict || asked.current) return;
    asked.current = true;
    setMaking({ busy: true, err: '' });
    fleet.ghostVerb('setup', {})
      .then((r) => { setMaking({ busy: false, err: '' }); reload(); fleet.go(route(r.ghost.slug), { replace: true }); },
            (e) => setMaking({ busy: false, err: e.message || String(e) }));
  }, [data, ghosts.length]);
  const again = () => { asked.current = false; setMaking({ busy: false, err: '' }); reload(); };

  const problem = error ? <p class="err" role="alert">{error.message}</p>
    : data?.conflict ? <p class="err" role="alert">{data.conflict}</p>
    : making.err ? <p class="err" role="alert">{making.err} <button type="button" class="link-btn" onClick={again}>{t('phone.retry')}</button></p> : null;
  // While "Ghost" is being made there is nobody to list yet; a phone shows the chat's side
  // already, so the roster does not flash up first and give way to the chat a moment later.
  const opening = !ghosts.length && (making.busy || (data && !data.conflict && !making.err && !asked.current) || !!id);

  return (
    <div class={`page ghosts${sel || opening ? ' has-open' : ''}`}>
      <div class="ghosts-split">
        <aside class="ghost-roster" aria-label={t('phone.nav.ghosts')}>
          <header class="ghost-roster-head">
            <h1>{t('phone.nav.ghosts')}</h1>
            <span class="ghost-roster-acts">
              {only ? <SettingsGear /> : null}
              <Btn kind={sel ? '' : 'primary'} icon="plus" onClick={openNew} disabled={!data || full || !!data.conflict || adding}
                   aria-busy={adding ? 'true' : undefined}>{t('ghosts.new')}</Btn>
            </span>
          </header>
          {problem}
          {loading && !data ? <Skeleton shape="rows" n={3} /> : (
            <ul class="ghost-list">
              {ghosts.map(g => (
                <li key={g.slug}>
                  <a class="ghost-row" href={`#${route(g.slug)}`} aria-current={sel?.slug === g.slug ? 'true' : undefined}
                     style={{ '--hull': `var(--gf-${g.color})` }}
                     onClick={(e) => { e.preventDefault(); fleet.go(route(g.slug)); }}>
                    <Ship state={shipState(stateOf(g))} size={40} hull={g.color} />
                    <span class="ghost-row-text">
                      <span class="ghost-row-top"><b class="ghost-name">{g.name}</b>{g.principal && !introducing(g) ? <span class="ghost-tag">{t('ghosts.principal')}</span> : null}</span>
                      <span class="ghost-row-meta"><span class={`ghost-st c-${statusColor(stateOf(g))}`}>{statusWord(stateOf(g))}</span>{g.age != null ? <span class="muted">{ago(g.age)}</span> : null}</span>
                      {/* What it is for, one line: a name says who, and this says why you would open it. */}
                      <span class="ghost-row-role muted">{g.role}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {data ? <p class="ghost-count muted small">{full ? t('ghosts.full', { max }) : t('ghosts.count', { n: ghosts.length, max })}</p> : null}
        </aside>
        <section class="ghost-pane">
          {sel ? <GhostChat key={sel.slug} g={sel} project={data.project} onEdit={() => setForm({ ghost: sel })} onChanged={reload} /> : null}
        </section>
      </div>
      {form ? <GhostForm ghost={form.ghost} ghosts={ghosts} automations={data?.automations} home={data?.home} onClose={() => setForm(null)} onDone={done} /> : null}
    </div>
  );
}

// One ghost: who it is above, its conversation below. A ghost being introduced has no session yet,
// so its chat is its introduction (GhostIntro); once that is answered its session starts, and the
// session's chat opens with the introduction still at its top, as the first thing that was said. A
// ghost that is not running (stopped, or a start that failed) has the one thing that brings it back.
function GhostChat({ g: polled, project, onEdit, onChanged }) {
  const fleet = useFleet();
  const [busy, setBusy] = useState(false);
  // AN ANSWER IS SHOWN WHEN THE SERVER HAS IT, not a poll later: the ghost the answer returned is
  // drawn until the roster's next read has caught up with it. A colour is shown on the ship the
  // moment it is tapped, before even that.
  const [ahead, setAhead] = useState(null);
  const [tapped, setTapped] = useState(null);
  const g = ahead && rank(ahead) > rank(polled) ? { ...polled, name: ahead.name, color: ahead.color, role: ahead.role, setup: ahead.setup } : polled;
  const color = tapped || g.color;
  // Its session was just asked to start: the introduction stays until the session's card is in,
  // rather than "not running" for the seconds that takes. A start that never shows gives up.
  const [waking, setWaking] = useState(0);
  useEffect(() => { if (g.card) setWaking(0); }, [!!g.card]);
  const intro = introducing(g);
  const showIntro = !g.card && (intro || g.status === 'starting' || (g.setup && waking && Date.now() - waking < 60000));
  const status = showIntro && !intro ? 'starting' : stateOf(g);
  const start = async () => {
    setBusy(true);
    try { const r = await fleet.ghostVerb('start', { slug: g.slug }); toast(r.text || t('ghosts.started', { name: g.name }), 'good'); onChanged(); }
    catch (e) { toast(e.message || String(e), 'bad'); }
    finally { setBusy(false); }
  };
  const answer = async (ans) => {
    if (busy) return false;
    setBusy(true);
    if (ans.step === 'color') setTapped(ans.color);
    try {
      const r = await fleet.ghostVerb('setup', { slug: g.slug, answer: ans });
      setAhead(r.ghost);
      if (r.started) setWaking(Date.now());
      else if (r.started === false) toast(r.text, 'bad');
      onChanged();
      return true;
    } catch (e) {
      // A 409 is another tab (or a double tap) having answered first: read where it really is.
      toast(e.message || String(e), 'bad');
      onChanged();
      return false;
    } finally { setBusy(false); setTapped(null); }
  };
  const sched = [g.heartbeat ? t('ghosts.sched.hb', { t: hbWords(g.heartbeat) }) : null,
                 g.routines.length ? t('ghosts.sched.routineN', { n: g.routines.length }) : null].filter(Boolean);
  const scope = `${project}/${g.slug}`;
  return (
    <div class="ghost-chat" style={{ '--hull': `var(--gf-${color})` }}>
      <header class="ghost-head">
        <BackLink parent="/ghosts" />
        <Ship state={shipState(status)} size={36} hull={color} />
        <div class="ghost-head-text">
          {/* "principal" is the team's word, and a person meeting their first ghost has no use for
              it yet: the tag waits for the introduction to end. */}
          <h2><span class="ghost-name">{g.name}</span>{g.principal && !intro ? <span class="ghost-tag">{t('ghosts.principal')}</span> : null}</h2>
          {/* Its state first, then what it is for: the session's own header row, which said the
              state alone (a ghost has no branch, PR or label), is not drawn here (ghosts.css). */}
          <p class="ghost-head-line"><span class={`ghost-st c-${statusColor(status)}`}>{statusWord(status)}</span><span class="ghost-role muted">{g.role}</span></p>
        </div>
        {sched.length ? <span class="ghost-sched muted small"><Icon name="clock" /> {sched.join(' · ')}</span> : null}
        {/* Its introduction IS its edit while it lasts: a form beside the questions would be two
            places to say the same thing. */}
        {intro ? null : <Btn kind="ghost-edit" icon="gear" onClick={onEdit}><span class="ghost-edit-word">{t('ghosts.edit')}</span></Btn>}
      </header>
      {g.card ? (
        <SessionView project={project} name={g.slug} speaker={g.name} simple card={g.card} embedded keepName onChanged={onChanged} onGone={onChanged}
                     prelude={g.setup ? <IntroLines g={g} scope={scope} /> : null} />
      ) : showIntro ? (
        <GhostIntro g={g} scope={scope} busy={busy} tapped={tapped} onAnswer={answer} />
      ) : (
        <div class="ghost-stopped">
          <Ship state="idle" size={64} hull={color} />
          <p>{t('ghosts.notRunning', { name: g.name })}</p>
          <Btn kind="primary" icon="play" onClick={start} disabled={busy} aria-busy={busy ? 'true' : undefined}>{busy ? t('ghosts.starting') : t('ghosts.start')}</Btn>
        </div>
      )}
    </div>
  );
}

// ── A GHOST INTRODUCES ITSELF ────────────────────────────────────────────────────────────────
// Three questions it asks in its own chat, as its own messages, and the line that ends them: a
// name (one tap keeps the one it has, or type another in the box), a colour (one tap on a ship),
// and what it is for (type it, or one tap skips it). For somebody who has never used anything like
// this, so there is no word here they would have to look up.
//   THE CHAT ONLY EVER GROWS AT ITS END. Each question appears below the last answer; a question
// answered keeps its choices where they were, the one picked marked and the rest set back, so no
// line above moves when it is answered. A typed answer is the person's own message, below it.
//   All of it is drawn from what the server keeps with the ghost (lib/ghosts.mjs setup), so a
// reload, another device or the next day opens it where it was left, and the session's chat
// shows these same rows at its top once it has started (session.jsx Said, Chat prelude).
function IntroLines({ g, scope, live = false, busy = false, tapped = null, onAnswer = null }) {
  const s = g.setup;
  const step = SETUP_STEPS.indexOf(s.step);
  const at = (i) => s.at[i] || s.at[s.at.length - 1] || g.created;
  const named = s.name || s.from;
  const said = (i, who, text, choices = null) => (
    <Said key={`intro-${i}`} k={`intro-${i}`} who={who} ts={at(i)} readKey={`${scope}:intro-${i}`} text={text}>
      <Markdown text={text} />
      {choices}
    </Said>
  );
  const mine = (i, text) => (
    <Said key={`intro-me-${i}`} k={`intro-me-${i}`} mine who={t('sess.you')} ts={at(i)}><p class="plain">{text}</p></Said>
  );
  // One choice: pressable while its question waits; afterwards marked if it was the answer, and
  // set back if it was not. Never removed, so the message keeps its height.
  const choice = (key, open, on, label, onClick, extra = {}) => (
    <button key={key} type="button" class={`btn ghost-choice${on ? ' on' : ''}${extra.cls ? ` ${extra.cls}` : ''}`} aria-pressed={on ? 'true' : 'false'}
            aria-disabled={open ? undefined : 'true'} aria-busy={open && busy && on ? 'true' : undefined} style={extra.style} aria-label={extra.label}
            onClick={() => { if (open && !busy && live) onClick(); }}>{label}</button>
  );
  const rows = [];
  const keep = t('ghosts.intro.keep', { name: s.from });
  rows.push(said(0, s.from, t('ghosts.intro.hi', { name: s.from }), (
    <div class="ghost-choices">{choice('keep', step === 0, step > 0 && s.name == null, <>{step > 0 && s.name == null ? <Icon name="check" /> : null}{keep}</>, () => onAnswer({ step: 'name', keep: true }))}</div>
  )));
  if (step > 0 && s.name != null) rows.push(mine(1, s.name));
  if (step >= 1) {
    const picked = step > 1 ? s.color : tapped;
    rows.push(said(1, named, t('ghosts.intro.color'), (
      <div class="ghost-choices ghost-swatches" role="group" aria-label={t('ghosts.form.color')}>
        {GHOST_COLORS.map(c => choice(c, step === 1, picked === c, <Ship state="done" size={30} hull={c} />, () => onAnswer({ step: 'color', color: c }),
          { cls: 'ghost-swatch', style: { '--hull': `var(--gf-${c})` }, label: t(`ghosts.color.${c}`) }))}
      </div>
    )));
  }
  if (step >= 2) {
    rows.push(said(2, named, t('ghosts.intro.role'), (
      <div class="ghost-choices">{choice('skip', step === 2, step > 2 && !s.role, <>{step > 2 && !s.role ? <Icon name="check" /> : null}{t('ghosts.intro.skip')}</>, () => onAnswer({ step: 'role', skip: true }))}</div>
    )));
  }
  if (step > 2 && s.role) rows.push(mine(3, s.role));
  if (step > 2) rows.push(said(3, named, t('ghosts.intro.done')));
  return <>{rows}</>;
}

// The introduction before its session exists: the chat's own box, tab row and composer, so the
// session's chat replaces it without a line moving (session.jsx SessionView, ghosts.css). The box
// answers the question waiting: a name or what it is for. Attaching and speaking wait for the
// session, which is what they talk to.
function GhostIntro({ g, scope, busy, tapped, onAnswer }) {
  const s = g.setup;
  const [draft, setDraft] = useState('');
  const box = useRef(null);
  const input = useRef(null);
  const typing = s.step === 'name' || s.step === 'role';
  // At its end, as every chat is, each time something is said.
  useLayoutEffect(() => { const n = box.current; if (n) n.scrollTop = n.scrollHeight; }, [s.step, s.name, s.role]);
  // A line more for each line typed, on a phone, as the session's own box does.
  useLayoutEffect(() => {
    const n = input.current;
    if (!n) return;
    n.style.height = '';
    if (!matchMedia('(max-width: 900px)').matches) return;
    const cs = getComputedStyle(n);
    const need = n.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    if (need > n.offsetHeight + 0.5) n.style.height = `${need}px`;
  }, [draft]);
  const send = async () => {
    const text = draft.trim();
    if (!typing || !text || busy) return;
    if (await onAnswer(s.step === 'name' ? { step: 'name', name: text } : { step: 'role', role: text })) setDraft('');
  };
  const hint = s.step === 'name' ? t('ghosts.intro.namePh') : s.step === 'color' ? t('ghosts.intro.colorPh')
    : s.step === 'role' ? t('ghosts.intro.rolePh') : t('ghosts.intro.waking', { name: g.name });
  return (
    <section class="session ghost-intro">
      <div class="tabs" role="tablist"><button role="tab" class="on" aria-selected="true">{t('sess.chat')}</button></div>
      <div class="chat" ref={box}>
        <p class="start muted center">{t('chat.start')}</p>
        <IntroLines g={g} scope={scope} live busy={busy} tapped={tapped} onAnswer={onAnswer} />
      </div>
      <form class="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <div class="composer-row">
          <button type="button" class="cbtn attach-btn" disabled title={t('sess.attach')} aria-label={t('sess.attach')}><Icon name="clip" size={24} /></button>
          <div class="composer-input">
            <textarea ref={input} rows={1} value={draft} placeholder={hint} aria-label={hint} disabled={!typing}
                      maxLength={s.step === 'name' ? LIMITS.name : LIMITS.role}
                      onInput={(e) => setDraft(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.currentTarget.blur(); }
                        else if (sendsOnEnter(e)) { e.preventDefault(); send(); }
                      }} />
          </div>
          <button type="button" class="cbtn speak-btn" disabled aria-label={t('chat.speak')} title={t('chat.speak')}><Icon name="mic" size={24} /></button>
          <SendBtn disabled={!typing || busy || !draft.trim()} />
        </div>
        <p class="speak-state muted small" role="status" aria-live="polite"></p>
      </form>
    </section>
  );
}

const blankRoutine = () => ({ key: Math.random().toString(36).slice(2), days: [1, 2, 3, 4, 5], at: '09:00', prompt: '' });

// Edit: one ghost's name, colour, role, whether it is the principal, and its schedules. A ghost is
// MADE in its own chat (GhostIntro), never here. Every field is the server's to judge again
// (lib/ghosts-model.mjs), so this only keeps a person from sending what cannot be right: no name,
// or a role emptied that was there (one skipped in the introduction may stay empty).
function GhostForm({ ghost, ghosts, automations, home, onClose, onDone }) {
  const fleet = useFleet();
  const principalNow = ghosts.find(g => g.principal);
  const [name, setName] = useState(ghost.name);
  const [color, setColor] = useState(ghost.color);
  const [role, setRole] = useState(ghost.role);
  const [principal, setPrincipal] = useState(ghost.principal);
  const [heartbeat, setHeartbeat] = useState(ghost.heartbeat || 0);
  const [kept, setKept] = useState(ghost.routines);
  const [added, setAdded] = useState([]);
  const body = useRef(null);
  // A routine opens at the bottom of the form, under the pinned footer, so it is brought into view
  // when it is added: the person asked for it and should see it, not scroll to find it.
  const opened = useRef(0);
  useEffect(() => {
    if (added.length > opened.current) body.current?.querySelector('.ghost-routine:last-of-type')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    opened.current = added.length;
  }, [added.length]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [removing, setRemoving] = useState(false);
  const schedOn = automations !== false;
  const routineCount = kept.length + added.length;
  const roleOk = !!role.trim() || !ghost.role;
  const ready = name.trim() && roleOk && added.every(r => r.prompt.trim() && r.days.length) && !busy;
  const hbOptions = (HEARTBEATS.includes(heartbeat) ? HEARTBEATS : [...HEARTBEATS, heartbeat].sort((a, b) => a - b))
    .map(m => ({ value: m, label: m ? t('ghosts.hb.every', { t: hbWords(m) }) : t('ghosts.hb.off') }));
  const routineOut = (r) => ({ mode: 'days', days: r.days, at: r.at, prompt: r.prompt.trim() });
  const patchRoutine = (key, p) => setAdded(list => list.map(r => (r.key === key ? { ...r, ...p } : r)));

  const save = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setErr('');
    try {
      const slug = ghost.slug, patch = {};
      if (name.trim() !== ghost.name) patch.name = name.trim();
      if (color !== ghost.color) patch.color = color;
      if (role.trim() !== ghost.role) patch.role = role.trim();
      if (Object.keys(patch).length) await fleet.ghostVerb('edit', { slug, patch });
      if (principal !== ghost.principal) await fleet.ghostVerb('principal', { slug: principal ? slug : null });
      if (heartbeat !== (ghost.heartbeat || 0)) await fleet.ghostVerb('heartbeat', { slug, minutes: heartbeat });
      for (const r of ghost.routines) if (!kept.some(k => k.id === r.id)) await fleet.ghostVerb('routine-remove', { slug, id: r.id });
      for (const r of added) await fleet.ghostVerb('routine-add', { slug, routine: routineOut(r) });
      toast(t('ghosts.saved'), 'good');
      onDone(slug);
    } catch (x) {
      setErr(x.message || String(x));
      setBusy(false);
    }
  };

  if (removing) {
    return (
      <Confirm title={t('ghosts.removeTitle', { name: ghost.name })} action={t('ghosts.removeYes')} danger
               body={<p>{t('ghosts.removeBody', { home: home || '~/ghosts' })}</p>}
               onYes={async () => {
                 try { await fleet.ghostVerb('remove', { slug: ghost.slug }); toast(t('ghosts.removed', { name: ghost.name }), 'good'); onDone(null); fleet.go('/ghosts', { replace: true }); }
                 catch (x) { toast(x.message || String(x), 'bad'); }
               }}
               onClose={() => setRemoving(false)} />
    );
  }

  return (
    <Modal sheet wide title={t('ghosts.form.editTitle', { name: ghost.name })} onClose={onClose}>
      <form class="ghost-form" onSubmit={save} noValidate>
        <div class="ghost-form-body" ref={body}>
          <div class="field">
            <label for="ghost-name"><span>{t('ghosts.form.name')}</span></label>
            <div class="ghost-name-row">
              <input id="ghost-name" value={name} maxLength={LIMITS.name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
            </div>
          </div>

          <fieldset class="field ghost-colors">
            <legend><span>{t('ghosts.form.color')}</span></legend>
            <div class="ghost-swatches" role="radiogroup" aria-label={t('ghosts.form.color')}>
              {GHOST_COLORS.map(c => (
                <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={t(`ghosts.color.${c}`)}
                        class={`ghost-swatch${color === c ? ' on' : ''}`} style={{ '--hull': `var(--gf-${c})` }} onClick={() => setColor(c)}>
                  <Ship state="done" size={34} hull={c} />
                </button>
              ))}
            </div>
          </fieldset>

          <label class="field">
            <span>{t('ghosts.form.role')}</span>
            <textarea rows={3} value={role} maxLength={LIMITS.role} placeholder={t('ghosts.form.rolePh')} onInput={(e) => setRole(e.currentTarget.value)} />
          </label>

          <label class="ghost-check">
            <input type="checkbox" checked={principal} onChange={(e) => setPrincipal(e.currentTarget.checked)} />
            <span><b>{t('ghosts.form.principal')}</b>
              {/* With a principal already, the hint says who it is, ticked or not: "the one you talk to"
                  read as wrong beside a principal the person was already talking to. */}
              <span class="muted small">{principalNow && principalNow.slug !== ghost.slug
                ? t(principal ? 'ghosts.form.replaces' : 'ghosts.form.principalNow', { name: principalNow.name }) : t('ghosts.form.principalHint')}</span></span>
          </label>

          <h3 class="ghost-form-sec">{t('ghosts.form.schedules')}</h3>
          {schedOn ? null : <p class="muted small">{t('ghosts.form.schedOff')}</p>}
          <Select label={t('ghosts.form.heartbeat')} value={heartbeat} disabled={!schedOn} options={hbOptions} onChange={(v) => setHeartbeat(Number(v))} />
          <p class="muted small ghost-hint">{t('ghosts.form.heartbeatHint')}</p>

          <div class="ghost-routines">
            <span class="ghost-label">{t('ghosts.form.routines')}</span>
            <p class="muted small ghost-hint">{t('ghosts.form.routinesHint')}</p>
            {kept.map(r => (
              <div class="ghost-routine-saved" key={r.id}>
                <Icon name="clock" />
                <span class="grow"><b>{r.missing ? t('ghosts.form.routineGone') : describeTrigger(r.trigger)}</b>
                  {r.prompt ? <span class="muted ghost-routine-prompt">{r.prompt}</span> : null}</span>
                <button type="button" class="icon-btn" aria-label={t('ghosts.form.removeRoutine')} onClick={() => setKept(list => list.filter(x => x.id !== r.id))}><Icon name="close" /></button>
              </div>
            ))}
            {added.map(r => (
              <div class="ghost-routine" key={r.key}>
                {/* Remove says what it removes, at the box's corner, rather than an × beside the time. */}
                <div class="ghost-routine-top">
                  <span class="ghost-label">{t('ghosts.form.newRoutine')}</span>
                  <button type="button" class="link-btn" onClick={() => setAdded(list => list.filter(x => x.key !== r.key))}>{t('ghosts.form.removeRoutine')}</button>
                </div>
                <div class="ghost-routine-when">
                  <div class="days" role="group" aria-label={t('ghosts.form.days')}>
                    {WEEK.map(d => (
                      <button key={d} type="button" class={r.days.includes(d) ? 'on' : ''} aria-pressed={r.days.includes(d)}
                              onClick={() => patchRoutine(r.key, { days: r.days.includes(d) ? r.days.filter(x => x !== d) : [...r.days, d] })}>{DAY_NAMES[d]}</button>
                    ))}
                  </div>
                  <Select label={t('ghosts.form.at')} value={r.at} options={TIMES.map(x => ({ value: x, label: x }))} onChange={(v) => patchRoutine(r.key, { at: v })} />
                </div>
                <label class="field">
                  <span>{t('ghosts.form.prompt')}</span>
                  <textarea rows={2} value={r.prompt} maxLength={LIMITS.prompt} placeholder={t('ghosts.form.promptPh')} onInput={(e) => patchRoutine(r.key, { prompt: e.currentTarget.value })} />
                </label>
              </div>
            ))}
            {routineCount < LIMITS.routines
              ? <Btn icon="plus" disabled={!schedOn} onClick={() => setAdded(list => [...list, blankRoutine()])}>{t('ghosts.form.addRoutine')}</Btn>
              : <p class="muted small">{t('ghosts.form.routinesFull', { n: LIMITS.routines })}</p>}
          </div>

          <div class="ghost-danger">
            {ghost.principal
              ? <p class="muted small">{t('ghosts.removePrincipal')}</p>
              : <Btn kind="danger ghost-rm" onClick={() => setRemoving(true)}>{t('ghosts.remove')}</Btn>}
          </div>
        </div>
        <footer>
          {/* Save is drawn disabled until it can be right, and says why, beside it, instead of
              looking broken: a role emptied by accident is the one thing easy to miss. */}
          {err ? <p class="err grow" role="alert">{err}</p>
            : !ready && !busy && name.trim() && !roleOk ? <p class="muted small grow ghost-why">{t('ghosts.form.needRole')}</p>
            : <span class="grow" />}
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!ready} aria-busy={busy ? 'true' : undefined}>
            {busy ? t('ghosts.form.saving') : t('ghosts.form.save')}
          </Btn>
        </footer>
      </form>
    </Modal>
  );
}
