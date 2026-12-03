// web/ui/ghosts.jsx — Ghosts: named helpers a person talks to, for someone who never used Claude Code.
//
// A ghost is one ghostfleet session running claude in a folder of its own (lib/ghosts.mjs), so
// nothing here is new machinery: its chat is the session's chat (session.jsx SessionView), its
// status is the session's card, it sleeps and wakes as every session does, and its heartbeat and
// routines are automations. This page is the roster and the form; the server does the rest, on
// the same routes `fleet-ghost` calls (bin/fleet-ghost.mjs), so a ghost made either way is one.
//
// THE LAYOUT, from the apps the owner pointed at (the PR says which took what):
//   - the roster is the thing, not the conversations: one row per ghost, its ship in its own
//     colour, its name, one status and when it was last active;
//   - the chat beside it on a desk; on a phone the roster is the first page and a ghost opens on
//     its own, with a way back named "Ghosts";
//   - New and Edit are one form, a modal on a desk and a bottom sheet on a phone, with Save
//     pinned; nothing opens by pushing the page down.
// The hull is the ghost's colour and says WHO it is; the lamp and the motion are the session's
// status, as on every boat in the app, and say what it is doing.
import { useState, useEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { SessionView } from './session.jsx';
import { Ship } from './fleet.jsx';
import { Btn, Modal, Confirm, usePoll, toast, ago, STATUS } from './ui.jsx';
import { Select } from './select.jsx';
import { Skeleton } from './skeleton.jsx';
import { BackLink } from './back.jsx';
import { Icon } from './icon.jsx';
import { DAY_NAMES, describeTrigger } from './automations-model.js';
import { useUiMode } from './mode.jsx';
import { t } from './i18n.js';
import { GHOST_COLORS, LIMITS, prettyName, nextColor } from '../../lib/ghosts-model.mjs';
import './ghosts.css';

const HEARTBEATS = [0, 30, 60, 120, 240, 480, 720, 1440];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const hbWords = (m) => (m % 1440 === 0 ? t('ghosts.hb.day') : m % 60 === 0 ? t('ghosts.hb.hours', { n: m / 60 }) : t('ghosts.hb.minutes', { n: m }));
const shipState = (status) => (status === 'stopped' ? 'idle' : status);
const statusWord = (status) => (status === 'stopped' ? t('ghosts.stopped') : (STATUS[status] || STATUS.unknown).label);
const statusColor = (status) => (status === 'stopped' ? 'grey' : (STATUS[status] || STATUS.unknown).color);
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
  const [form, setForm] = useState(null);               // null | { ghost: null } (new) | { ghost } (edit)
  const ghosts = data?.ghosts || [];
  const principal = ghosts.find(g => g.principal);
  // A desk always has someone open: the one asked for, else the principal (the one the owner
  // talks to), else the first. A phone opens one only when asked.
  const sel = ghosts.find(g => g.slug === id) || (wide ? principal || ghosts[0] : null) || null;
  const max = data?.max || 12;
  const full = ghosts.length >= max;
  const openNew = () => setForm({ ghost: null });
  const done = (slug) => { setForm(null); reload(); if (slug) fleet.go(route(slug)); };

  const problem = error ? <p class="err" role="alert">{error.message}</p>
    : data?.conflict ? <p class="err" role="alert">{data.conflict}</p> : null;

  if (data && !ghosts.length) {
    return (
      <div class="page ghosts">
        {only ? <header class="ghost-empty-head"><SettingsGear /></header> : null}
        {problem}
        <div class="ghost-empty">
          <Ship state="done" size={72} hull="teal" />
          <h1>{t('ghosts.empty.title')}</h1>
          <p class="muted">{t('ghosts.empty.body')}</p>
          <Btn kind="primary" icon="plus" onClick={openNew} disabled={!!data.conflict}>{t('ghosts.new')}</Btn>
        </div>
        {form ? <GhostForm ghost={null} ghosts={ghosts} automations={data.automations} home={data.home} onClose={() => setForm(null)} onDone={done} /> : null}
      </div>
    );
  }

  return (
    <div class={`page ghosts${sel ? ' has-open' : ''}`}>
      <div class="ghosts-split">
        <aside class="ghost-roster" aria-label={t('phone.nav.ghosts')}>
          <header class="ghost-roster-head">
            <h1>{t('phone.nav.ghosts')}</h1>
            <span class="ghost-roster-acts">
              {only ? <SettingsGear /> : null}
              <Btn kind={sel ? '' : 'primary'} icon="plus" onClick={openNew} disabled={!data || full || !!data.conflict}>{t('ghosts.new')}</Btn>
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
                    <Ship state={shipState(g.status)} size={40} hull={g.color} />
                    <span class="ghost-row-text">
                      <span class="ghost-row-top"><b class="ghost-name">{g.name}</b>{g.principal ? <span class="ghost-tag">{t('ghosts.principal')}</span> : null}</span>
                      <span class="ghost-row-meta"><span class={`ghost-st c-${statusColor(g.status)}`}>{statusWord(g.status)}</span>{g.age != null ? <span class="muted">{ago(g.age)}</span> : null}</span>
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

// One ghost: who it is above, its conversation below. A ghost that is not running (never
// started, or stopped) has no conversation to show, so it has the one thing that brings it back.
function GhostChat({ g, project, onEdit, onChanged }) {
  const fleet = useFleet();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try { const r = await fleet.ghostVerb('start', { slug: g.slug }); toast(r.text || t('ghosts.started', { name: g.name }), 'good'); onChanged(); }
    catch (e) { toast(e.message || String(e), 'bad'); }
    finally { setBusy(false); }
  };
  const sched = [g.heartbeat ? t('ghosts.sched.hb', { t: hbWords(g.heartbeat) }) : null,
                 g.routines.length ? t('ghosts.sched.routineN', { n: g.routines.length }) : null].filter(Boolean);
  return (
    <div class="ghost-chat" style={{ '--hull': `var(--gf-${g.color})` }}>
      <header class="ghost-head">
        <BackLink parent="/ghosts" />
        <Ship state={shipState(g.status)} size={36} hull={g.color} />
        <div class="ghost-head-text">
          <h2><span class="ghost-name">{g.name}</span>{g.principal ? <span class="ghost-tag">{t('ghosts.principal')}</span> : null}</h2>
          {/* Its state first, then what it is for: the session's own header row, which said the
              state alone (a ghost has no branch, PR or label), is not drawn here (ghosts.css). */}
          <p class="ghost-head-line"><span class={`ghost-st c-${statusColor(g.status)}`}>{statusWord(g.status)}</span><span class="ghost-role muted">{g.role}</span></p>
        </div>
        {sched.length ? <span class="ghost-sched muted small"><Icon name="clock" /> {sched.join(' · ')}</span> : null}
        <Btn kind="ghost-edit" icon="gear" onClick={onEdit}><span class="ghost-edit-word">{t('ghosts.edit')}</span></Btn>
      </header>
      {g.card ? (
        <SessionView project={project} name={g.slug} speaker={g.name} simple card={g.card} embedded keepName onChanged={onChanged} onGone={onChanged} />
      ) : (
        <div class="ghost-stopped">
          <Ship state="idle" size={64} hull={g.color} />
          <p>{t('ghosts.notRunning', { name: g.name })}</p>
          <Btn kind="primary" icon="play" onClick={start} disabled={busy} aria-busy={busy ? 'true' : undefined}>{busy ? t('ghosts.starting') : t('ghosts.start')}</Btn>
        </div>
      )}
    </div>
  );
}

const blankRoutine = () => ({ key: Math.random().toString(36).slice(2), days: [1, 2, 3, 4, 5], at: '09:00', prompt: '' });

// New and Edit, one form. Every field is the server's to judge again (lib/ghosts-model.mjs), so
// this only keeps a person from sending what cannot be right: no name, no role.
function GhostForm({ ghost, ghosts, automations, home, onClose, onDone }) {
  const fleet = useFleet();
  const editing = !!ghost;
  const taken = ghosts.filter(g => !ghost || g.slug !== ghost.slug);
  const principalNow = ghosts.find(g => g.principal);
  const [name, setName] = useState(() => (ghost ? ghost.name : prettyName(Math.random, taken.map(g => g.name))));
  const [color, setColor] = useState(() => (ghost ? ghost.color : nextColor(ghosts)));
  const [role, setRole] = useState(ghost ? ghost.role : '');
  const [principal, setPrincipal] = useState(ghost ? ghost.principal : !principalNow);
  const [heartbeat, setHeartbeat] = useState(ghost ? ghost.heartbeat || 0 : 0);
  const [hbText, setHbText] = useState('');
  const [kept, setKept] = useState(ghost ? ghost.routines : []);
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
  const ready = name.trim() && role.trim() && added.every(r => r.prompt.trim() && r.days.length) && !busy;
  const hbOptions = (HEARTBEATS.includes(heartbeat) ? HEARTBEATS : [...HEARTBEATS, heartbeat].sort((a, b) => a - b))
    .map(m => ({ value: m, label: m ? t('ghosts.hb.every', { t: hbWords(m) }) : t('ghosts.hb.off') }));
  const routineOut = (r) => ({ mode: 'days', days: r.days, at: r.at, prompt: r.prompt.trim() });
  const patchRoutine = (key, p) => setAdded(list => list.map(r => (r.key === key ? { ...r, ...p } : r)));

  const save = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setErr('');
    try {
      if (!editing) {
        const j = await fleet.ghostVerb('new', { ghost: { name: name.trim(), color, role: role.trim(), principal, heartbeat,
          heartbeatText: heartbeat && hbText.trim() ? hbText.trim() : undefined, routines: added.map(routineOut) } });
        toast(t('ghosts.created', { name: j.ghost.name }), 'good');
        if (j.warning) toast(j.warning, 'bad');
        onDone(j.ghost.slug);
        return;
      }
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
    <Modal sheet wide title={editing ? t('ghosts.form.editTitle', { name: ghost.name }) : t('ghosts.form.newTitle')} onClose={onClose}>
      <form class="ghost-form" onSubmit={save} noValidate>
        <div class="ghost-form-body" ref={body}>
          <div class="field">
            <label for="ghost-name"><span>{t('ghosts.form.name')}</span></label>
            <div class="ghost-name-row">
              <input id="ghost-name" value={name} maxLength={LIMITS.name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
              {editing ? null : <Btn icon="refresh" aria-label={t('ghosts.form.reroll')} onClick={() => setName(prettyName(Math.random, [...taken.map(g => g.name), name]))}>{t('ghosts.form.rerollShort')}</Btn>}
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
              <span class="muted small">{principalNow && principalNow.slug !== ghost?.slug
                ? t(principal ? 'ghosts.form.replaces' : 'ghosts.form.principalNow', { name: principalNow.name }) : t('ghosts.form.principalHint')}</span></span>
          </label>

          <h3 class="ghost-form-sec">{t('ghosts.form.schedules')}</h3>
          {schedOn ? null : <p class="muted small">{t('ghosts.form.schedOff')}</p>}
          <Select label={t('ghosts.form.heartbeat')} value={heartbeat} disabled={!schedOn} options={hbOptions} onChange={(v) => setHeartbeat(Number(v))} />
          <p class="muted small ghost-hint">{t('ghosts.form.heartbeatHint')}</p>
          {!editing && heartbeat ? (
            <label class="field">
              <span>{t('ghosts.form.heartbeatText')}</span>
              <textarea rows={3} value={hbText} maxLength={LIMITS.heartbeat} placeholder={t('ghosts.form.heartbeatTextPh')} onInput={(e) => setHbText(e.currentTarget.value)} />
            </label>
          ) : null}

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

          {editing ? (
            <div class="ghost-danger">
              {ghost.principal
                ? <p class="muted small">{t('ghosts.removePrincipal')}</p>
                : <Btn kind="danger ghost-rm" onClick={() => setRemoving(true)}>{t('ghosts.remove')}</Btn>}
            </div>
          ) : null}
        </div>
        <footer>
          {/* Create is drawn disabled until it can be right, and says why, beside it, instead of
              looking broken: the role is the one field a person can leave empty without noticing. */}
          {err ? <p class="err grow" role="alert">{err}</p>
            : !ready && !busy && name.trim() && !role.trim() ? <p class="muted small grow ghost-why">{t('ghosts.form.needRole')}</p>
            : <span class="grow" />}
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!ready} aria-busy={busy ? 'true' : undefined}>
            {busy ? t(editing ? 'ghosts.form.saving' : 'ghosts.form.creating') : t(editing ? 'ghosts.form.save' : 'ghosts.form.create')}
          </Btn>
        </footer>
      </form>
    </Modal>
  );
}
