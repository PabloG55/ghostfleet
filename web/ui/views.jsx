// Activity and Settings: the two pages every app built on web/ui has beside the fleet itself.
//
// Both are drawn from the adapter (web/ui/adapter.jsx) and nothing else. Activity reads
// `activity()`; Settings draws one section per thing the adapter offers — a section whose member
// is missing draws nothing, so an app without push notifications has no push section rather than
// a disabled one. The people in either page (who did it, the team, a password) are the app's
// slots: the phone has no people, so its slots draw nothing.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { SecretSettings } from './secrets.jsx';
import { SmsSettings } from './ghost-logins.jsx';
import { PhonePair } from './phonepair.jsx';
import { ConnectSettings } from './connect.jsx';
import { useKept, BackLink } from './back.jsx';
import { Btn, usePoll, clock, toast, ProjectName } from './ui.jsx';
import { Select } from './select.jsx';
import { useFleet, useSlot } from './adapter.jsx';
import { t, lang, LANGS, LANG_NAMES, words } from './i18n.js';
import { setLang } from './lang.js';
import { Icon } from './icon.jsx';
import { Led } from './fleet.jsx';
import { Skeleton, AsOf, useRoom } from './skeleton.jsx';
import { offersMode, useUiMode, chooseMode, MODES } from './mode.jsx';
import { reduced } from './motion.js';
import { UpdateNotice } from './update.jsx';
import { notRead } from './why.js';
import { Unread } from './unread.jsx';
import { useKeptReads } from './adapter.jsx';
import { useLate, useLateRead, LateLine } from './late-read.jsx';

// "Ana <verb> acme-api": the verb reads right before the subject in either language.
const VERBS = words(['fleet_send', 'attach', 'fleet_answer', 'fleet_interrupt', 'fleet_pause', 'fleet_resume', 'fleet_wake', 'fleet_reopen',
  'fleet_spawn', 'fleet_stop', 'fleet_rename', 'fleet_worktree_remove', 'fleet_unqueue', 'assign', 'login', 'setup', 'add_user', 'password',
  'auto_save', 'auto_delete', 'route', 'voice_install', 'voice_delete', 'license_set', 'license_remove', 'license_renew', 'license_auto',
  'connect_authorize', 'connect_token', 'connect_revoke', 'update'], 'verb');
const RESULT = { ran: 'good', refused: 'bad', changed: 'warn' };

export function Activity() {
  const fleet = useFleet();
  const { data, error, at, stale, reload } = usePoll(() => fleet.activity(), 5000, [], { key: 'activity' });
  const [who, setWho] = useKept('activity.who', 'all');   // a person picked stays picked when gone back to
  const rows = (data?.rows || []).filter(r => who === 'all' || r.user === who);
  const people = useSlot('activityPeople');
  const face = useSlot('activityFace');
  const person = useSlot('activityWho', (r) => (r.by ? <b>{r.by}</b> : null));
  return (
    <div class="page">
      <header class="page-head"><div><h1>{t('activity.title')}</h1><p class="muted">{t('activity.sub')}</p></div></header>
      {people({ who, setWho })}
      <Unread say={notRead('read.activity', error)} retry={reload} />
      <AsOf at={at} stale={stale} />
      {!data && !error ? <Skeleton shape="rows" n={8} /> : null}
      <div class="log">
        {rows.map((r, i) => {
          const [rl, rk] = RESULT[r.result] ? [t(`result.${r.result}`), RESULT[r.result]] : [r.result, ''];
          const target = r.subject && r.subject !== '-' ? r.subject : '';
          const detail = r.args?.prompt || r.args?.text || r.args?.new_name || r.detail || '';
          return (
            <details class="log-row" key={i}>
              <summary>
                <span class="when">{clock(r.ts)}</span>
                {face(r)}
                <span class="grow">{person(r)} {VERBS[r.verb] || r.verb} {target ? <b>{target}</b> : null}
                  {r.project ? <span class="muted"> · <ProjectName name={r.project} /></span> : null}
                  {r.via ? <span class="tag"><Icon name="bolt" /> {r.via}</span> : null}</span>
                <span class={`badge ${rk}`}>{rl}</span>
              </summary>
              {detail ? <p class="log-detail">“{String(detail)}”</p> : null}
              {r.output ? <pre class="log-out">{r.output}</pre> : null}
            </details>
          );
        })}
        {data && !rows.length ? <p class="muted pad">{t('activity.empty')}</p> : null}
      </div>
    </div>
  );
}

// A section this app has, but not from where it is open: the adapter says where it is done
// (`onComputer`) in place of the part, and nothing is read for it. One line under the title, as
// Notifications says why it has no switch (SwitchSection), and whole from the first frame.
function OnComputer({ title, say }) {
  return (
    <section class="panel">
      <h2><Icon name="link" /> {title}</h2>
      <p class="muted">{say}</p>
    </section>
  );
}

// A switch row: what it is, what it does now, and the one control. A native checkbox under the
// skin's switch, so a screen reader and the keyboard get a real checkbox.
function Toggle({ label, hint, on, busy, onChange }) {
  return (
    <label class="set-row">
      <span class="grow"><b>{label}</b>{hint ? <small class="muted">{hint}</small> : null}</span>
      <span class="switch"><input type="checkbox" checked={!!on} disabled={busy} onChange={(e) => onChange(e.currentTarget.checked)} /><i /></span>
    </label>
  );
}

// One adapter section that has a state to read and a switch to flip: push notifications, the
// terminal. `state()` answers { on, ready, why }; `set(on)` flips it and may ask for a passkey.
//   `sub` is a second switch that means something only while the first is on (push's "notify me
// about workers too"): { label, key, set }, its state read as `st[key]` in the same answer, so the
// two are drawn together. It is a row under the first, there while the first reads on, the way
// iOS Settings shows a notification's options only while notifications are allowed; flipping it
// adds and removes nothing.
function SwitchSection({ title, part, label, icon, sub, late }) {
  // What was read here last time, shown at once on the way back (adapter.jsx useKeptReads).
  const store = useKeptReads(), key = `set.${icon}`;
  const [st, setSt] = useState(() => store.get(key)?.data ?? null);
  const [busy, setBusy] = useState(false);
  const [subWant, setSubWant] = useState(null);
  const [subBusy, setSubBusy] = useState(false);
  // THE SWITCH MOVES WHEN IT IS TAPPED. It used to be drawn from the server's answer alone, so a
  // tap put the knob over, the redraw for `busy` put it back, and the answer put it over again: a
  // flick and a wait where the person expected one slide. It shows what was asked until the state
  // is read back, which puts it right if the change did not take.
  const [want, setWant] = useState(null);
  const load = () => part.state().then((v) => { store.set(key, { data: v, at: Date.now() }); setSt(v); }, (e) => setSt({ ready: false, why: e.message, failed: true }))
    .finally(() => { setWant(null); setSubWant(null); });
  useEffect(() => { load(); }, []);
  const flip = async (on) => {
    setBusy(true); setWant(on);
    try { await part.set(on); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false); load();
  };
  const flipSub = async (on) => {
    setSubBusy(true); setSubWant(on);
    try { await sub.set(on); } catch (e) { toast(e.message, 'bad'); }
    setSubBusy(false); load();
  };
  // A switch, or a line saying why there is none: two heights, and which one is this server's
  // is known from the last time the page was open (skeleton.jsx useRoom).
  const wait = useLateRead(st != null, late);
  const room = useRoom(`set.${icon}`, st == null || wait.folded);
  return (
    <section class="panel" data-reading={wait.reading}>
      <h2><Icon name={icon} /> {title}</h2>
      <div class="stack-room" ref={room.ref} style={wait.folded ? undefined : room.style}>
      {wait.folded ? <LateLine answered={st != null} failed={st?.failed} onShow={wait.show}
          say={st == null ? '' : t(st.ready === false ? 'late.pushNone' : st.on ? 'late.pushOn' : 'late.pushOff')} />
        : st == null ? <Skeleton shape="toggle" n={1} />
        : st.ready === false ? <p class="muted">{st.why}</p>
        : <>
            <Toggle label={label} hint={st.why} on={want ?? st.on} busy={busy} onChange={flip} />
            {sub && st.on ? <Toggle label={sub.label} on={subWant ?? !!st[sub.key]} busy={busy || subBusy} onChange={flipSub} /> : null}
          </>}
      </div>
    </section>
  );
}

// Paired machines (the phone's /api/pairs): each one's name, whether it answers, and the two
// things to do to it. Unpairing is the only way back from a pairing, so it asks first.
function Hosts({ part, late }) {
  const { data, error, reload } = usePoll(() => part.list(), 15000, [], { key: 'set.hosts' });
  const [asking, setAsking] = useState('');
  const hosts = data || [];
  const wait = useLateRead(!!data || !!error, late);
  const room = useRoom('set.hosts', (!data && !error) || wait.folded);
  return (
    <section class="panel" data-reading={wait.reading}>
      <h2><Icon name="map" /> {t('settings.hosts')}</h2>
      <div class="stack-room" ref={room.ref} style={wait.folded ? undefined : room.style}>
      {wait.folded ? <LateLine answered={!!data || !!error} failed={!data && !!error} onShow={data && !hosts.length ? null : wait.show}
          say={hosts.length ? t('late.machines', { n: hosts.length }) : t('late.noMachines')} /> : <>
      <Unread say={notRead('read.hosts', error)} retry={reload} />
      {data && !hosts.length ? <p class="muted">{t('settings.hostsNone')}</p> : null}
      {!data && !error ? <Skeleton shape="rows" n={1} /> : null}
      <div class="rows">
        {hosts.map(h => (
          <div class="row-item static" key={h.key}>
            <Led state={h.self || h.online !== false ? 'idle' : 'off'} size={8} />
            <span class="grow"><b>{h.label || h.key}</b> <small class="muted">{h.self ? t('settings.hostThis') : h.online === false ? t('settings.hostOffline') : t('settings.hostOnline')}</small></span>
            {h.self ? null : asking === h.key
              ? <><Btn kind="danger" onClick={async () => { try { await part.unpair(h.key); toast(t('settings.unpaired', { name: h.label || h.key }), 'good'); } catch (e) { toast(e.message, 'bad'); } setAsking(''); reload(); }}>{t('settings.unpair')}</Btn>
                  <Btn kind="ghost" onClick={() => setAsking('')}>{t('common.cancel')}</Btn></>
              : <Btn kind="ghost" onClick={() => setAsking(h.key)}>{t('settings.unpairQ')}</Btn>}
          </div>
        ))}
      </div>
      </>}
      </div>
    </section>
  );
}

// Which server this page talks to, and the choices for it: the team app says whether it is the
// demo; the phone can be pointed at its fixtures, its own origin or another URL.
export function Connection({ part, onChange }) {
  const [st, setSt] = useState(() => part.state());
  const [url, setUrl] = useState(() => st.detail || '');
  // "Another server" needs its address before it means anything: picking it shows the field,
  // and the address is what applies it (Enter, or the button beside it).
  const [choice, setChoice] = useState(st.choice);
  const apply = async (v, u = url) => {
    try { await part.choose(v, u); const n = part.state(); setSt(n); setChoice(n.choice); onChange?.(n); } catch (e) { toast(e.message, 'bad'); }
  };
  const pick = (v) => { setChoice(v); if (v !== 'server') apply(v); };
  return (
    <section class="panel">
      <h2><Icon name="link" /> {t('settings.connection')}</h2>
      <p>{st.text}</p>
      {st.detail ? <p class="muted small">{st.detail}</p> : null}
      {part.choices ? (
        <div class="row wrap">
          <Select label={t('settings.backend')} labelClass="muted" value={choice} options={part.choices()} onChange={pick} />
          {choice === 'server' ? <>
            <input type="url" inputMode="url" placeholder="https://" aria-label={t('settings.serverUrl')} value={url}
                   onInput={(e) => setUrl(e.currentTarget.value)}
                   onKeyDown={(e) => { if (e.key === 'Enter') apply('server'); }} />
            <Btn kind="ghost" disabled={!/^https?:\/\/./.test(url)} onClick={() => apply('server')}>{t('settings.useServer')}</Btn>
          </> : null}
        </div>
      ) : null}
      {part.reset ? <Btn kind="ghost" onClick={async () => { try { await part.reset(); toast(t('settings.demoReset'), 'good'); } catch (e) { toast(e.message, 'bad'); } }}>{t('settings.resetDemo')}</Btn> : null}
    </section>
  );
}

// This device's own key (the phone's passkey): what it is, and the ways out of it.
function Device({ part }) {
  const st = part.state();
  return (
    <section class="panel">
      <h2><Icon name="key" /> {t('settings.device')}</h2>
      <p>{st.text}</p>
      {st.detail ? <p class="muted small">{st.detail}</p> : null}
      <div class="row wrap">
        {(part.actions?.() || []).map(a => <Btn key={a.id} kind={a.kind || 'ghost'} onClick={async () => { try { await a.run(); } catch (e) { toast(e.message, 'bad'); } }}>{a.label}</Btn>)}
      </div>
    </section>
  );
}

// Which app this is, Ghosts or Ghostfleet (mode.jsx): the server keeps it, and the frame follows at
// once. Until it is pressed nobody has chosen, and what is lit is what the app opens in by default.
function AppMode({ fleet }) {
  const ui = useUiMode(fleet);
  const [busy, setBusy] = useState(false);
  const pick = async (m) => {
    if (m === ui.mode || busy) return;
    setBusy(true);
    try { await chooseMode(fleet, m); } catch (e) { toast(e.message || String(e), 'bad'); } finally { setBusy(false); }
  };
  return (
    <section class="panel">
      <h2>{t('settings.appMode')}</h2>
      <p class="muted small">{t('settings.appModeHint')}</p>
      <div class="seg" role="radiogroup" aria-label={t('settings.appMode')}>
        {MODES.map(m => (
          <button key={m} type="button" role="radio" aria-checked={ui.mode === m} class={ui.mode === m ? 'on' : ''} disabled={busy}
                  onClick={() => pick(m)}>{t(`mode.${m}`)}</button>
        ))}
      </div>
    </section>
  );
}

// SETTINGS IS A PAGE, at a desk as on a phone (ui-design edit-surfaces: many sections, linked by
// #/settings and the `,` key, a place people come back to; and it opens dialogs of its own — an
// app to connect, a revoke to confirm — which a Settings dialog would stack on top of itself).
// At a desk it is a composed page rather than a column against the sidebar: centred in the
// main area, and wide enough (ui.css .settings-grid) to hold an index of its sections beside them.
//   The index is read from the panels as drawn, since an app adds sections of its own (the
// `settingsPeople` slot, and more later) and a section shows only where the backend has it. A
// tap scrolls the page to that section; the one being read is marked as the page scrolls.
//   A TAP MARKS WHAT WAS TAPPED, and the scroll does not get a say until the person scrolls.
// The page is shorter than its index at a desk: five of the eight sections cannot be brought to
// the top, so a tap on one of them ends at the foot of the page, where "the end marks the last
// section" said About to a tap on Notifications. And the scroll a tap starts is the page's, so
// the marking by position also ran under it, row after row, and stopped wherever the scroll
// did. Where that is was not even the tap's to decide: the Connected apps panel above grows by
// a sixth of the page when its read lands, which on a slow machine is while the page is still
// moving, and the scroll then stops at the old foot with Connected apps marked (seen on a CI
// runner). So the tapped section is held until the person moves the page themselves (a wheel,
// a finger, the scrollbar, a key), and until they do anything at all, a page that changes height
// is taken back to it. Then the scroll decides again, and the very end marks the last section.
const editable = (n) => !!n?.closest?.('input, textarea, select, [contenteditable]');
function SettingsIndex({ body }) {
  const [secs, setSecs] = useState([]);
  const [on, setOn] = useState(0);
  const pick = useRef(null);
  const aim = useRef(null);
  const panels = () => [...(body.current?.querySelectorAll(':scope > section.panel') || [])];
  const go = (i) => {
    const p = panels()[i];
    if (!p) return;
    pick.current = aim.current = p;
    setOn(i);
    p.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
  };
  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return undefined;
    const main = box.closest('.main');
    const spy = () => {
      const ps = panels();
      if (pick.current?.isConnected) { setOn(Math.max(0, ps.indexOf(pick.current))); return; }
      const top = (main?.getBoundingClientRect().top || 0) + 80;
      let i = 0;
      ps.forEach((p, j) => { if (p.getBoundingClientRect().top <= top) i = j; });
      const max = main ? main.scrollHeight - main.clientHeight : 0;
      if (max > 2 && main.scrollTop >= max - 2) i = ps.length - 1;
      setOn(i);
    };
    const read = () => {
      const got = panels().map(p => (p.querySelector(':scope > h2, :scope > .row:first-child h2')?.textContent || '').trim());
      setSecs(was => (was.length === got.length && was.every((x, i) => x === got[i]) ? was : got));
      spy();
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(box, { childList: true, subtree: true, characterData: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (aim.current?.isConnected) aim.current.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
    });
    ro?.observe(box);
    // anything the person does ends the aim; only moving the page themselves ends the pick
    const act = (e) => {
      aim.current = null;
      const moves = e.type === 'wheel' || e.type === 'touchmove' || (e.type === 'pointerdown' && e.target === main)
        || (e.type === 'keydown' && !editable(e.target));
      if (moves && pick.current) { pick.current = null; spy(); }
    };
    const ls = [['scroll', spy, main], ['wheel', act, main], ['touchmove', act, main], ['pointerdown', act, main], ['keydown', act, window]];
    for (const [t, f, at] of ls) at?.addEventListener(t, f, { passive: true });
    return () => { mo.disconnect(); ro?.disconnect(); for (const [t, f, at] of ls) at?.removeEventListener(t, f, { passive: true }); };
  }, []);
  if (secs.length < 2) return <nav class="settings-index" aria-label={t('settings.sections')} />;
  return (
    <nav class="settings-index" aria-label={t('settings.sections')}>
      {secs.map((x, i) => <button key={i} type="button" class={i === on ? 'on' : ''} aria-current={i === on ? 'true' : undefined} onClick={() => go(i)}>{x}</button>)}
    </nav>
  );
}

export function Settings({ rest = [] }) {
  const fleet = useFleet();
  const s = fleet.settings || {};
  const phones = s.phonePair;                       // a getter: a new object each time it is read
  const people = useSlot('settingsPeople');
  // GHOSTS-ONLY (app.jsx) IS PLAIN: no machine's settings, not even folded (pairing, this device and
  // the connection are how the computer is reached, not what someone who chose "only my ghosts"
  // came for, and "More settings" was one more thing to wonder about), no About (a shell version
  // and a mode), and the secrets are "Keys", said without sessions or profiles. Switching back to
  // Ghostfleet, above, brings all of it back.
  const only = useUiMode(fleet).mode === 'ghosts';
  const body = useRef(null);
  const late = useLate();
  return (
    <div class="page settings">
      {/* Ghosts-only has no sidebar on a desk (app.jsx), so the way back is here. */}
      {only ? <BackLink parent="/ghosts" /> : null}
      <header class="page-head"><div><h1>{t('settings.title')}</h1></div></header>
      <div class="settings-grid">
        <SettingsIndex body={body} />
        <div class="settings-body" ref={body}>
          <section class="panel">
            <h2>{t('settings.language')}</h2>
            <Select label={t('settings.languageHint')} labelClass="muted" value={lang()}
                    options={LANGS.map(l => ({ value: l, label: LANG_NAMES[l] }))}
                    onChange={(l) => { setLang(l); fleet.saveLang?.(l)?.catch?.(x => toast(x.message, 'bad')); }} />
          </section>
          {offersMode(fleet) ? <AppMode fleet={fleet} /> : null}
          {people()}
          {fleet.secrets ? <SecretSettings part={fleet.secrets} plain={only} late={late} /> : null}
          {/* Codes by text, set up once for every ghost's sign-ins (ghost-logins.jsx SmsSettings):
              a setting of this machine's, so in Ghosts-only too, wherever it has ghosts. */}
          {typeof fleet.ghostVerb === 'function' ? <SmsSettings rest={rest} /> : null}
          {!fleet.connect || only ? null : fleet.connect.onComputer ? <OnComputer title={t('connect.title')} say={fleet.connect.onComputer} />
            : <ConnectSettings part={fleet.connect} late={late} />}
          {/* Workers are a Ghostfleet thing: someone who chose only their ghosts has none to be told about. */}
          {s.push ? <SwitchSection title={t('settings.push')} label={t(only ? 'settings.pushGhosts' : 'settings.pushLabel')} icon="bell" part={s.push} late={late}
                                   sub={only || !s.push.setWorkers ? null : { label: t('settings.pushWorkers'), key: 'workers', set: s.push.setWorkers }} /> : null}
          {/* The update notice sits where the computer's state is shown, which Ghosts-only has no
              panel for: there it is a panel of its own, drawn only while there is an update to offer. */}
          {only && s.update ? <UpdateNotice part={s.update} panel /> : null}
          {only ? null : <>
            {!phones ? null : phones.onComputer ? <OnComputer title={t('pair.section')} say={phones.onComputer} /> : <PhonePair part={phones} />}
            {s.hosts ? <Hosts part={s.hosts} late={late} /> : null}
            {s.device ? <Device part={s.device} /> : null}
            {s.connection ? <Connection part={s.connection} /> : null}
            {s.about ? <section class="panel"><h2>{t('settings.about')}</h2><p class="muted small">{s.about()}</p>
              {s.update ? <UpdateNotice part={s.update} /> : null}</section> : null}
          </>}
        </div>
      </div>
    </div>
  );
}
