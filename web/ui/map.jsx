import { useState, useEffect, useRef, useLayoutEffect } from 'preact/hooks';
import { STATUS, StatusMark, sinceTs, splitAddr } from './ui.jsx';
import { Skeleton, useRoom } from './skeleton.jsx';
import { GhostShip as Ship, Ship as Boat } from './fleet.jsx';
import { t } from './i18n.js';
import { useFleet, useSlot } from './adapter.jsx';
import { useKept } from './back.jsx';
import { useShipTips } from './shiptip.jsx';

// The whole fleet at once: every project an island, every session a boat in its status
// colour, and the ghost ship flying to wherever something just happened — in any project.
const shipState = (s) => (s === 'working' ? 'acting' : s === 'need-you' ? 'thinking' : s === 'starting' ? 'sending' : 'idle');
const WORD = (s) => (STATUS[s] || STATUS.unknown).label.toLowerCase();
// Which computer a project is on: '' is this one.
const hostOf = (p) => p.host_key ?? splitAddr(p.name)[1];
// Where the ship stands when nothing says where: at the session that did something last, or at a project with
// none when those are all there is on the map.
const latestOf = (list) => {
  const last = list.flatMap(p => p.sessions.map(s => ({ project: p.name, session: s.name, ts: s.ts || 0 }))).sort((a, b) => b.ts - a.ts)[0];
  return last ? { project: last.project, session: last.session } : list[0] ? { project: list[0].name, session: null } : null;
};

// `ownerBadge` is the same slot the board takes (adapter.jsx), and a boat says who it is in the
// same card (shiptip.jsx).
export function FleetMap({ projects }) {
  const { go } = useFleet();
  const ownerBadge = useSlot('ownerBadge');
  const tips = useShipTips();
  // Kept per history entry (back.jsx), so the map gone back to from a session is the map that
  // was left: the box as it was ticked, the ticker's lines, the ship where it was.
  const [events, setEvents] = useKept('map.events', []);
  const [focus, setFocus] = useKept('map.focus', null);            // {project, session}
  const [pos, setPos] = useState(null);
  const [showIdle, setShowIdle] = useKept('map.idle', false);
  const prev = useRef(null);
  const sea = useRef(null);

  useEffect(() => {
    if (!projects) return;
    const now = {};
    for (const p of projects) for (const s of p.sessions) now[`${p.name}/${s.name}`] = { p: p.name, s: s.name, st: s.status, lead: s.lead, host: hostOf(p) };
    const before = prev.current;
    prev.current = now;
    if (!before) return;
    // A COMPUTER THAT DOES NOT ANSWER HAS CLOSED NOTHING. Its projects leave the list (fleet-serve mergeProjects), and
    // each of its sessions was told as closed, in red, and as opened when it answered again. So a computer with no
    // project in this read keeps what was last known of it, and is compared with that once it is back: what did
    // close, or change, meanwhile is told then.
    const heard = new Set(projects.map(hostOf));
    for (const [k, v] of Object.entries(before)) if (!now[k] && !heard.has(v.host)) now[k] = v;
    const fresh = [];
    for (const [k, v] of Object.entries(now)) {
      const was = before[k];
      if (was && was.st === v.st) continue;
      fresh.push({ id: Math.random(), at: Date.now(), project: v.p, session: v.s, status: v.st,
                   text: !was ? t('map.opened', { project: v.p, session: v.s }) : `${v.p} · ${v.lead ? t('common.lead') : v.s}: ${WORD(v.st)}` });
    }
    for (const k of Object.keys(before)) if (!now[k]) fresh.push({ id: Math.random(), at: Date.now(), project: before[k].p, session: null, text: t('map.closed', { project: before[k].p, session: before[k].s }) });
    if (fresh.length) {
      setEvents(e => [...fresh, ...e].slice(0, 40));
      const f = fresh.find(x => x.session) || fresh[0];
      setFocus({ project: f.project, session: f.session });
    }
  }, [projects]);

  const active = (projects || []).filter(p => p.sessions.length);
  const idle = (projects || []).filter(p => !p.sessions.length);
  const shown = showIdle ? [...active, ...idle] : active;
  // THE SHIP STANDS AT A PROJECT THAT IS ON THE MAP, and carries that one's name. Where something last happened can
  // leave it: a project's last session closes, or its computer goes away. The ship stayed where the panel had been,
  // over nothing or over the one that moved up into its place, with the old name.
  const here = focus && shown.find(p => p.name === focus.project);
  const fs = here?.sessions.find(s => s.name === focus.session);
  const at = here ? { project: here.name, session: fs ? fs.name : null } : latestOf(shown);
  // Settled there, so it does not follow every later read, nor sail back by itself when that project returns.
  useEffect(() => { if (at && !here) setFocus(at); }, [here, at?.project, at?.session]);

  // The ghost ship is placed over the boat it is visiting, measured, so it sails there.
  useLayoutEffect(() => {
    const root = sea.current;
    if (!root || !at) return;
    const isl = root.querySelector(`[data-island="${CSS.escape(at.project)}"]`);
    if (!isl) return;
    const el = (at.session && root.querySelector(`[data-boat="${CSS.escape(`${at.project}/${at.session}`)}"]`)) || isl;
    const a = root.getBoundingClientRect(), b = el.getBoundingClientRect(), i = isl.getBoundingClientRect();
    setPos({ x: b.left - a.left + b.width / 2 + root.scrollLeft, y: i.top - a.top + root.scrollTop });
  }, [at?.project, at?.session, projects, showIdle]);

  const room = useRoom('map', projects == null);
  return (
    <div class="page map-page">
      <header class="page-head">
        <div><h1>{t('nav.map')}</h1><p class="muted">{t('map.sub')}</p></div>
        <label class="toggle-inline"><input type="checkbox" checked={showIdle} onChange={(e) => setShowIdle(e.currentTarget.checked)} /> {t('map.showIdle', { n: idle.length })}</label>
      </header>
      <div class="map-wrap">
        {/* On a phone the ticker is UNDER the sea, so the sea's height is where the ticker stands:
            while the fleet is being read the sea keeps the height it had last time here. */}
        <div class="ocean" ref={(el) => { sea.current = el; room.ref.current = el; }} style={room.style}>
          {projects == null ? <Skeleton shape="fleets" box="sk-isles" n={3} /> : null}
          {projects && !shown.length ? <p class="muted pad">{t('map.none')}</p> : null}
          {shown.map(p => (
            <section key={p.name} class={`island${p.counts.need_you ? ' hot' : ''}${at?.project === p.name ? ' focus' : ''}`} data-island={p.name}
                     onPointerEnter={() => tips.warm(p.name)}>
              <button class="island-name" onClick={() => go(`/p/${encodeURIComponent(p.name)}`)}>
                {p.name}{p.counts.need_you ? <span class="badge need">{p.counts.need_you}</span> : null}
              </button>
              <div class="boats">
                {p.sessions.map(s => {
                  const st = STATUS[s.status] || STATUS.unknown;
                  const badge = ownerBadge(s, 15);
                  return (
                    <button key={s.name} class={`boat c-${st.color} st-${s.status}`} data-boat={`${p.name}/${s.name}`}
                            {...tips.bind({ project: p.name, name: s.name, lead: s.lead, ts: s.ts, session: s, word: st.label, light: s.status },
                              () => go(`/p/${encodeURIComponent(p.name)}/s/${encodeURIComponent(s.name)}`))}>
                      <Boat size={34} state={s.status} />
                      <span class="boat-name">{s.lead ? t('common.lead') : s.name}</span>
                      {badge ? <span class="boat-owner">{badge}</span> : null}
                    </button>
                  );
                })}
                {!p.sessions.length ? <span class="muted small">{t('map.noSessions')}</span> : null}
              </div>
            </section>
          ))}
          {pos && at ? (
            <div class="ghostship" style={{ transform: `translate(calc(${pos.x}px - 50%), ${pos.y - 64}px)` }}>
              <span class="ghost-tag">{at.session ? `${at.project} · ${at.session}` : at.project}</span>
              <Ship size={64} state={fs ? shipState(fs.status) : 'idle'} />
              <span class="ghost-beam" />
            </div>
          ) : null}
        </div>
        {tips.card}
        <aside class="ticker" data-keep-scroll="ticker">
          <h2>{t('map.live')}</h2>
          {!events.length ? <p class="muted small">{t('map.waiting')}</p> : null}
          {events.map(e => (
            <button key={e.id} class={`tick c-${(STATUS[e.status] || STATUS.unknown).color}`}
                    onClick={() => { if (shown.some(p => p.name === e.project)) setFocus({ project: e.project, session: e.session }); if (e.session) go(`/p/${encodeURIComponent(e.project)}/s/${encodeURIComponent(e.session)}`); }}>
              <b><StatusMark status={e.status} /></b> <span>{e.text}</span> <small>{sinceTs(Math.floor(e.at / 1000))}</small>
            </button>
          ))}
        </aside>
      </div>
    </div>
  );
}
