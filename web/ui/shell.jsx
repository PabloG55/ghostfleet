// web/ui/shell.jsx — the frame every page sits in: the top bar a phone sees, the sidebar a desk
// sees (a drawer on a phone), the fleet's projects in it, and the tab title.
//
// What is the app's own comes in through props, so the frame never learns who is signed in:
//   name, sub     the wordmark and the line under it in the sidebar
//   title         the browser tab's name; "(3) <title>" while three sessions need someone
//   nav(close)    links after Home and Map, drawn with <NavLink>
//   below, foot(close)  under the project list, and the sidebar's last row (app.jsx tells the app's own foot whether it is Ghosts-only)
//   topEnd(open)  the right end of the phone's top bar, before the needs-you badge
//   listNote()    beside the desk sidebar's "Projects" heading, out of the flow: the desk has no top bar
//   banner        above the page, inside .main
//   after         after .main: the panels beside the page
//   menuBadge     a count on the menu button: what waits on the owner behind it
//   menuAlert     a warning that lives in the drawer (an account at its limit, accounts.jsx): the
//                 same badge says "!" and its words are the button's name, while no count is there.
//                 A count wins: it already says to open the menu, where the warning is written.
//   live          controls for something going on, drawn over the top bar's wordmark
//   class         extra classes on .app
//   settings      the route `,` opens, the desk's settings key (keyboard.jsx); none, no key
// `close` shuts the phone's drawer (a link inside it has been followed); `open` opens it.
// The frame also mounts the keyboard (keyboard.jsx), so every page has the desk's keys.
import { Fragment, createContext } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { Logo, Toasts, useCover } from './ui.jsx';
import { VoiceSetup } from './voicesetup.jsx';
import { SecretRequests } from './secrets.jsx';
import { Skeleton } from './skeleton.jsx';
import { Led } from './fleet.jsx';
import { topLight } from './lights.js';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { DeskKeys } from './keyboard.jsx';
import { startHistory, arrive, go, intentOf } from './history.js';
import { move, navKind } from './motion.js';

// The routes the shared screens link to. An app adds its own views beside them. `tool` is the tab open:
// a project's Terminal or Editor (terminal.jsx), after the project's or a session's address, or its
// Queue, after the project's alone.
export function sharedRoute(hash) {
  const parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (parts[0] === 'p' && parts[1]) {
    const session = parts[2] === 's' ? parts[3] : null, tool = parts[session ? 4 : 2];
    return { view: 'project', project: parts[1], session, tool: tool === 'term' || tool === 'edit' || (tool === 'queue' && !session) ? tool : null };
  }
  if (parts[0] === 'map') return { view: 'map' };
  if (!parts[0]) return { view: 'home' };
  return null;
}

// The route as a value that follows the hash. `canonical` may rewrite an old link in place,
// keeping the entry's stamp (history.js): it is the same entry, under its new name.
// history.js hears of the change first, so the screen that mounts reads its own entry.
export function useHashRoute(parse, canonical = (h) => h) {
  const read = () => {
    const h = canonical(location.hash || '#/');
    if (location.hash && h !== location.hash) history.replaceState(history.state, '', h);
    startHistory();
    return parse(h);
  };
  const [r, setR] = useState(read);
  // The listener goes on after the first paint, so an address changed between the first read and
  // here (a link handled at start-up, a place set the moment the app appears) fired its hashchange
  // to nobody, and the page went on drawing what was read first while the address said otherwise.
  // Whatever the address is by now is read once more.
  const [first] = useState(() => location.hash);
  // A CHANGE OF SCREEN IS DRAWN AS ONE (motion.js): pushed or popped at a phone's width, the pane
  // settling at a desk's. The route is read and the history told at once; only the drawing is
  // handed to the transition, which draws it on the next frame.
  const at = useRef(r);
  useEffect(() => {
    const f = () => {
      const v = read(), kind = navKind(at.current, v, intentOf());
      at.current = v;
      move(kind, () => { arrive(); setR(v); });
    };
    addEventListener('hashchange', f);
    if (location.hash !== first) f();
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}

export const needOf = (projects) => (projects || []).reduce((n, p) => n + p.counts.need_you, 0);

export function NavLink({ to, active, onClick, children }) {
  return <a href={`#${to}`} class={`nav${active ? ' on' : ''}`} onClick={onClick}>{children}</a>;
}

// The project search answers the desk's `/` keys too: ⏎ opens the first project it shows and
// Esc clears it and gives the keyboard back to the page.
// `hosts` is the machines an app's projects come from, when there is more than one (the phone's
// paired machines: fleet-serve /api/projects `hosts`, each project carrying its `host_key`). The
// list is then one group per machine, this one first, and a machine that is not answering keeps
// its heading with no projects under it — "it is down" is something to see, not an absence.
export const hostGroups = (list, hosts) => (hosts && hosts.length > 1
  ? hosts.map(h => ({ h, items: list.filter(p => (p.host_key || '') === (h.self ? '' : h.key)) }))
  : [{ h: null, items: list }]);
const hostDown = (h) => !h.self && h.online === false;
// ...and within a machine, one group per PROFILE when the projects span more than one (the
// desk's Projects tabs: work, personal, a profile somebody added). In the order the projects file
// first names them, and a project with no profile is in `work`, where the desk puts it. One
// profile, which is every team, draws no headings at all.
const profOf = (p) => p.profile || 'work';
export const profileGroups = (items, order = []) => {
  const names = [...new Set([...order, ...items.map(profOf)])].filter(n => items.some(p => profOf(p) === n));
  return names.length > 1 ? names.map(n => ({ n, items: items.filter(p => profOf(p) === n) })) : [{ n: null, items }];
};

// Which sidebar groups are folded, kept in THIS browser only (a fold is a viewer's own habit, not
// the fleet's state). Everything starts open; a read or write that throws leaves the list working
// and simply forgetting. Keys are `h:<machine>` and `g:<machine>:<profile>`.
const FOLD_KEY = 'ghostfleet.side.folded';
const readFolds = () => {
  try { const v = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
};
export function useFolds() {
  const [folds, setFolds] = useState(readFolds);
  const toggle = (k) => setFolds(f => {
    const n = { ...f };
    if (n[k]) delete n[k]; else n[k] = 1;
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(n)); } catch {}
    return n;
  });
  return [folds, toggle];
}

// What a folded header still says about everything under it: the strongest light and the summed
// count, need-you first — folding hides rows, never the fact that someone is wanted.
function Fold({ cls, k, shut, onToggle, items, label, dot, children }) {
  const need = needOf(items), total = items.reduce((n, p) => n + p.counts.total, 0);
  return (
    <button type="button" class={`side-fold ${cls}${shut ? ' shut' : ''}`} aria-expanded={!shut} onClick={() => onToggle(k)}>
      <Icon name="chevron" class="chev" />
      {shut ? <Led state={topLight(items.flatMap(p => p.sessions.map(x => x.status)))} size={8} /> : dot ? <Led state={dot} size={8} /> : null}
      <span class="grow ellipsis">{label}</span>
      {children}
      {shut ? (need ? <span class="badge need">{need}</span> : total ? <span class="n">{total}</span> : null)
        : (cls === 'side-prof' && need ? <span class="badge need">{need}</span> : null)}
    </button>
  );
}

// `lean`: the app this person uses is Ghosts alone (app.jsx), so the sidebar is its links and
// nothing of the fleet's: no home, no map, no projects to search, and so no note beside them.
export function Sidebar({ name, sub, route, projects, hosts, open, onClose, nav, below, foot, listNote, lean = false }) {
  const [q, setQ] = useState('');
  const [folds, toggle] = useFolds();
  const list = (projects || [])
    .filter(p => !q || p.name.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.counts.need_you - a.counts.need_you) || (b.counts.total - a.counts.total) || a.name.localeCompare(b.name));
  const groups = hostGroups(list, hosts);
  const profOrder = (projects || []).map(profOf);
  const need = needOf(projects);
  // The middle is one scroller and the foot is not (ui.css .side-mid says what stays in view).
  return (
    <nav class={`side${open ? ' open' : ''}`} aria-label={t('nav.label')}>
      <div class="side-mid">
        <div class="brand"><Logo /><div><b>{name}</b><small>{sub}</small></div></div>
        {lean ? null : <NavLink to="/" active={route.view === 'home'} onClick={onClose}><Icon name="home" /> {t('nav.home')} {need ? <span class="badge need">{need}</span> : null}</NavLink>}
        {lean ? null : <NavLink to="/map" active={route.view === 'map'} onClick={onClose}><Icon name="map" /> {t('nav.map')}</NavLink>}
        {nav ? nav(onClose, open) : null}
        {lean ? null : <>
        <div class="side-sec">
          <span>{t('nav.projects')}</span>
          {listNote ? <div class="side-note">{listNote()}</div> : null}
          <input class="search" placeholder={t('nav.search')} value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label={t('nav.searchProject')}
                 onKeyDown={(e) => {
                   if (e.isComposing || e.keyCode === 229) return;
                   if (e.key === 'Escape') { e.preventDefault(); setQ(''); e.currentTarget.blur(); if (open) onClose(); }
                   else if (e.key === 'Enter' && list[0]) { e.preventDefault(); go(`/p/${encodeURIComponent(list[0].name)}`); e.currentTarget.blur(); if (open) onClose(); }
                 }} />
        </div>
        <div class="side-list">
          {projects == null ? <Skeleton shape="lines" n={4} /> : null}
          {groups.map(({ h, items }) => (
            <Fragment key={h ? `h:${h.key}` : 'all'}>
              {h ? (
                <Fold cls={`side-host${hostDown(h) ? ' down' : ''}`} k={`h:${h.key}`} shut={!q && !!folds[`h:${h.key}`]} onToggle={toggle} items={items}
                      dot={hostDown(h) ? 'off' : 'idle'} label={h.label || h.key}>
                  {hostDown(h) ? <small>{t('settings.hostOffline')}</small> : h.self ? <small>{t('settings.hostThis')}</small> : null}
                </Fold>
              ) : null}
              {!(h && !q && folds[`h:${h.key}`]) ? profileGroups(items, profOrder).map(({ n, items: mine }) => (
                <Fragment key={n || 'one'}>
                  {n ? <Fold cls="side-prof" k={`g:${h ? h.key : ''}:${n}`} shut={!q && !!folds[`g:${h ? h.key : ''}:${n}`]} onToggle={toggle} items={mine} label={n} /> : null}
                  {!(n && !q && folds[`g:${h ? h.key : ''}:${n}`]) ? mine.map(p => (
                    <NavLink key={p.name} to={`/p/${encodeURIComponent(p.name)}`} active={route.view === 'project' && route.project === p.name} onClick={onClose}>
                      <Led state={topLight(p.sessions.map(x => x.status))} size={8} />
                      <span class="grow ellipsis">{h ? p.name.replace(/@[^@]+$/, '') : p.name}</span>
                      {p.counts.need_you ? <span class="badge need">{p.counts.need_you}</span> : p.counts.total ? <span class="n">{p.counts.total}</span> : null}
                    </NavLink>
                  )) : null}
                </Fragment>
              )) : null}
            </Fragment>
          ))}
        </div>
        </>}
      </div>
      {below}
      {foot ? foot(onClose) : null}
    </nav>
  );
}

// THE DRAWER, OPENED FROM A PAGE'S OWN HEADER. Ghosts-only on a phone has no top bar over a ghost's
// chat (the ghost's row is the top of the screen, ghosts.jsx), so its menu button opens this.
export const MenuOpen = createContext(null);
// The menu lies over every page and every dialog, so what is opened from outside it, a tapped notification, closes it.
const MENU_CLOSE = 'gf-menu-close';
export const closeMenu = () => dispatchEvent(new Event(MENU_CLOSE));

export function Frame({ name, sub, title = name, route, projects, hosts, nav, menuBadge, menuAlert = null, live, below, foot, topEnd, listNote, banner, after, settings, lean = false, class: extra = '', children }) {
  const [menu, setMenu] = useState(false);
  const need = needOf(projects);
  useEffect(() => { document.title = need ? `(${need}) ${title}` : title; }, [need, title]);
  const close = () => setMenu(false), open = () => setMenu(true);
  useEffect(() => { addEventListener(MENU_CLOSE, close); return () => removeEventListener(MENU_CLOSE, close); }, []);
  // The drawer lies over a request as a sheet does (ui.jsx useStill). Its dark is what fills the screen.
  const dark = useRef(null);
  useCover(dark, menu);
  return (
    <div class={`app${extra}`}>
      <div class="topbar">
        <button class="icon-btn menu-btn" aria-label={menuBadge ? t('nav.menuWaiting', { n: menuBadge }) : menuAlert ? t('nav.menuAlert', { what: menuAlert }) : t('nav.menu')} onClick={open}>
          <Icon name="menu" />{menuBadge ? <span class="badge bad menu-badge">{menuBadge > 9 ? '9+' : menuBadge}</span>
            : menuAlert ? <span class="badge bad menu-badge" aria-hidden="true">!</span> : null}
        </button>
        <div class="topbar-mid"><div class="brand"><Logo size={22} /><b>{name}</b></div>{live}</div>
        <span class="topbar-end">{topEnd ? topEnd(open) : null}<span class="topbar-need">{need ? <a class="badge need" href="#/">{need}</a> : null}</span></span>
      </div>
      {/* Always there, so its dark can fade out as the drawer slides away as well as in (ui.css). */}
      <div ref={dark} class={`side-scrim${menu ? ' open' : ''}`} onClick={close} aria-hidden="true" />
      <Sidebar name={name} sub={sub} route={route} projects={projects} hosts={hosts} open={menu} onClose={close} nav={nav} below={below} foot={foot} listNote={listNote} lean={lean} />
      <main class="main">
        {banner}
        <MenuOpen.Provider value={open}>{children}</MenuOpen.Provider>
      </main>
      {after}
      <DeskKeys route={route} projects={projects} settings={settings} openMenu={open} />
      <VoiceSetup />
      <SecretRequests />
      <Toasts />
    </div>
  );
}
