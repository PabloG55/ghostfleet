// web/ui/app.jsx — THE app. The team app (ee/team/web/src/main.jsx) and the phone
// (web/src/phone.jsx) both render <FleetApp>, so there is one route table, one sidebar, one
// assistant and one set of screens, and the two cannot drift apart: a page added here is in both.
//
// What an app brings is only what is its own:
//   the adapter     <FleetProvider adapter> above this, the server behind every screen
//   name, sub       the wordmark and the line under it
//   projects        the app polls them (each server has its own route) and passes them down
//   me              who is talking to the assistant, where an app knows (the team's account)
//   hosts           the machines the projects come from, when there are several (the phone's pairs)
//   extra           the app's OWN pages: { parse(parts) -> route | null, screens: { view: (route) => vnode },
//                   nav(route, close) }. The team's are sign-in and administration; the phone has none.
//                   test/one-base.test.mjs holds both apps to that list.
//   frame           below, foot, topEnd, listNote, banner, class: the frame's slots (shell.jsx)
//   badges          { view: n } beside a nav link (automation notices, waiting sign-ins)
//   canonical       rewrites an old link in place (useHashRoute)
// Every view in VIEWS has its screen in SCREENS. There is no per-app copy and no placeholder,
// so a page cannot be in one app and missing from the other.
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import './viewport.js'; // the on-screen keyboard: the app follows the visible area while it is up
import { Frame, NavLink, sharedRoute, useHashRoute } from './shell.jsx';
import { useFleet } from './adapter.jsx';
import { Home } from './home.jsx';
import { ProjectView } from './project.jsx';
import { FleetMap } from './map.jsx';
import { Activity, Settings } from './views.jsx';
import { Automations } from './automations.jsx';
import { Ghosts, GhostsDrawer } from './ghosts.jsx';
import { ClaudeSigninHost } from './claude-signin.jsx';
import { EnrolNoticeHost } from './enrol-notice.jsx';
import { ToFleet, Elsewhere, homeAsked, offersMode, useUiMode, resetUiMode } from './mode.jsx';
import { Asks, asksWaiting, drawsAsks, noAsks } from './asks.jsx';
import { Reviews, Review } from './reviews.jsx';
import { StackPicker, StackView } from './stacks.jsx';
import { Queue } from './queue.jsx';
import { Status } from './status.jsx';
import { Held } from './held.jsx';
import { SignIns } from './sign-ins.jsx';
import { Search } from './search.jsx';
import { Assistant, AssistantLink, LiveControls } from './assistant.jsx';
import { AccountsLine, useUsage, usageAlert } from './accounts.jsx';
import { TaskRail, TaskChip, TaskLink, useWaiting } from './tasks.jsx';
import { bind, unbind, useAgent } from './agent.js';
import { go } from './history.js';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';

// Every page both apps have, in the order the sidebar lists them. `nav` is the link's icon and
// word, and the word is the page's place name (phone-places.js), so the link and the back link that
// returns to it say the same thing. `member` is the adapter member a page cannot work without: an
// app whose adapter has none (the team app has no ghosts) has no link, and the route answers with
// the page saying so. The adapter's `offers` can take one away too (a server with the switch off). `under`
// names the link that stays lit while a page with no link of its own is open: a stack is opened
// from the picker, a held item from the queue.
export const VIEWS = [
  { view: 'home' }, { view: 'map' }, { view: 'project' },
  { view: 'status', nav: ['clipboard', 'state.title'], member: 'projectStatus' },
  { view: 'ghosts', nav: ['boat', 'phone.nav.ghosts'], member: 'ghosts' },
  { view: 'automations', nav: ['bolt', 'phone.nav.automations'] },
  { view: 'reviews', nav: ['check', 'phone.reviews'] },
  { view: 'stack-picker', nav: ['branch', 'phone.stackPlace'] },
  { view: 'stack', under: 'stack-picker' },
  { view: 'queue', nav: ['hourglass', 'phone.queue'] },
  { view: 'held', under: 'queue' },
  { view: 'sign-ins', nav: ['key', 'phone.signIns'] },
  { view: 'search', nav: ['search', 'phone.search'] },
  { view: 'activity', nav: ['list', 'nav.activity'] },
  { view: 'settings' },
];
export const SHARED = VIEWS.map(v => v.view);

const decode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
// The hash, read once for both apps. Home, the map and a project or session are shell.jsx's
// (the screens link to them). The rest are `#/<view>` with the path after it in `rest` (a review is
// three segments, a held item two), and a query in `q`: search keeps what was typed in its
// address, `#/search?q=…`, so a reload or a link opens the same search.
export function parseRoute(hash, extra) {
  const shared = sharedRoute(hash);
  if (shared && shared.view !== 'home') return shared;
  const [path, query = ''] = String(hash).split('?');
  const parts = path.replace(/^#\/?/, '').split('/').map(decode);
  const v = VIEWS.find(x => x.view === parts[0] && !['home', 'map', 'project'].includes(x.view));
  if (v) {
    let q = '';
    try { q = new URLSearchParams(query).get('q') || ''; } catch {}
    return { view: v.view, id: parts[1] || null, rest: parts.slice(1).filter(Boolean), q };
  }
  return (parts[0] && extra?.parse?.(parts)) || { view: 'home' };
}

// A page the server behind this app does not have.
export function NotHere({ view }) {
  return (
    <div class="page narrow">
      <header class="page-head"><div><h1>{t(VIEWS.find(v => v.view === view)?.nav?.[1] || 'nav.home')}</h1></div></header>
      <p class="muted">{t('app.notHere')}</p>
    </div>
  );
}

// A stack's members ride in its address as JSON (stacks.jsx), so the address is untrusted input:
// anything that is not a list of { project, session } strings is an empty stack, never a throw.
export function stackMembers(id) {
  let v;
  try { v = JSON.parse(id || '[]'); } catch { return []; }
  return Array.isArray(v) ? v.filter(m => m && typeof m.project === 'string' && typeof m.session === 'string')
    .map(m => ({ project: m.project, session: m.session })) : [];
}

// The screens the route table draws, one for every view above but home (drawn below, with the
// assistant's card in it). test/one-base.test.mjs fails when a view has no screen here.
export const SCREENS = {
  map: (r, p) => <FleetMap projects={p.projects} />,
  project: (r, p) => <ProjectView key={r.project} project={r.project} session={r.session} tool={r.tool} projects={p.projects} />,
  // #/ghosts/<ghost>/signin/<sign-in>: back to a sign-in from Settings → SMS codes (ghost-logins.jsx).
  // #/ghosts/<ghost>/at/<row>: its chat, opened at a question or a held call (ghost-waits.js), and
  // #/ghosts/_waiting is the list those are opened from.
  // `way`: this person has projects, and the page's foot leads to them (mode.jsx ToFleet); `waits`, how
  // many of their sessions wait for an OK.
  ghosts: (r, p) => <Ghosts id={r.id} way={p.way} asking={p.waits} signin={r.rest[1] === 'signin' ? r.rest[2] || null : null} openAt={r.rest[1] === 'at' ? r.rest[2] || null : null} />,
  automations: (r, p) => <Automations key={r.id || 'list'} projects={p.projects} id={r.id} />,
  // #/reviews/<host>/<profile>/<run>: `-` is "this machine" (reviews.jsx reviewRoute).
  reviews: (r) => (r.rest.length >= 3
    ? <Review key={r.rest.join('/')} host={r.rest[0] === '-' ? '' : r.rest[0]} profile={r.rest[1]} run={r.rest[2]} />
    : <Reviews />),
  'stack-picker': () => <StackPicker />,
  stack: (r) => <StackView key={r.id} members={stackMembers(r.id)} />,
  queue: () => <Queue />,
  // #/status/sources: where each number comes from. `usage` is the app's one read of the Claude accounts.
  status: (r, p) => <Status tab={r.id === 'sources' ? 'sources' : 'projects'} usage={p.usage} />,
  held: (r) => <Held project={r.rest[0] || null} id={r.rest[1] || null} />,
  'sign-ins': () => <SignIns />,
  search: (r) => <Search query={r.q} />,
  activity: () => <Activity />,
  // #/settings/sms opens SMS codes, and #/settings/sms/<ghost>/<sign-in> comes back to that sign-in.
  settings: (r) => <Settings rest={r.rest} />,
};

// GHOSTS-ONLY (mode.jsx): what opens unless the person chose otherwise, and the app is that page and Settings.
// Every other address, a fleet link sent to them or a deep link from a notification included,
// lands on Ghosts, because a page this app does not show cannot be the one it opens on. Whoever has
// projects is asked there whether to go to it (mode.jsx Elsewhere). An app
// may keep pages of its OWN beside them (`extra.keep`): the team's Administration, for an admin.
export const GHOSTS_ONLY = ['ghosts', 'settings'];
export const ghostsOnlyRoute = (route, keep = []) => (GHOSTS_ONLY.includes(route.view) || keep.includes(route.view) ? route : { view: 'ghosts', id: null, rest: [], q: '' });

const kept = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v === '1'; } catch { return d; } };
const keep = (k, on) => { try { localStorage.setItem(k, on ? '1' : '0'); } catch {} };

export function FleetApp({ name, sub, projects, hosts, me, extra, frame = {}, badges = {}, canonical }) {
  const fleet = useFleet();
  // With the address it was read from. `location` is ahead of it until the app hears of a change, and a draw in between
  // took the new address for the page they were on.
  const asked = useHashRoute((h) => ({ ...parseRoute(h, extra), at: h.replace(/^#/, '') || '/' }), canonical);
  const ui = useUiMode(fleet);
  useEffect(() => () => resetUiMode(), []);
  const only = ui.mode === 'ghosts';
  const ownKept = extra?.keep || [];
  // An address into the fleet is told over the page they are on (Elsewhere, below), so that page stays up
  // and is what the address goes back to. The first page is the ghosts' list, as a link to it means.
  const stays = useRef(null);
  const drawn = only ? ghostsOnlyRoute(asked, ownKept) : asked;
  const back = drawn !== asked && asked.view !== 'home' ? stays.current : null;
  const route = back || drawn;
  useEffect(() => { if (!only) stays.current = null; else if (drawn === asked) stays.current = asked; });
  // Not on a guess (mode.jsx): the address is kept as it was asked for, so when the server says Ghostfleet
  // after all, the page a link or a notification named is the one that opens.
  const [elsewhere, setElsewhere] = useState(null);      // the address into the fleet that was asked for
  useEffect(() => {
    if (ui.state !== 'ready' || ui.guess) return;
    const home = homeAsked();
    if (!only || drawn === asked) return;
    const to = back ? back.at : '/ghosts';
    if (asked.view !== 'home' || home) setElsewhere({ at: asked.at, from: to, project: asked.project, session: asked.session });
    go(to, { replace: true });
  }, [ui.state, only, ui.guess, asked.view]);
  // Whoever has projects is told, at the foot of the ghosts' menu, that they are here too. The one
  // the ghosts themselves live in is none of theirs.
  const way = only && offersMode(fleet) && (projects || []).some(p => !p.ghosts);
  // And what of theirs reaches them in Ghosts: a request for their OK, how many wait, and an address
  // into the fleet. Not on a guess: it is Home's to show if the server says Ghostfleet.
  const told = way && !ui.guess;
  // A request's notification tapped before this is known is kept until it is (asks.jsx drawsAsks). Said in the same step
  // that puts the dialog on the page, and after it: where it is drawn, it has taken the tap and listens for the next.
  const known = ui.state === 'ready' && !ui.guess && (!only || !!projects);
  useLayoutEffect(() => drawsAsks(known, () => go('/')), [known]);
  useEffect(() => noAsks, []);
  const [asks, setAsks] = useState([]), ghostly = new Set((projects || []).filter(p => p.ghosts).map(p => p.name));
  const waits = told ? asksWaiting(asks, ghostly) : 0;
  // Once the projects are known: an address of a ghost's own session is its chat, and one that leads
  // nowhere this person can go is forgotten, not kept for the day they have a project.
  const mine = !!elsewhere && ghostly.has(elsewhere.project);
  useEffect(() => {
    if (!elsewhere || !projects || (way && !mine)) return;
    setElsewhere(null);
    if (mine && elsewhere.session && location.hash.slice(1) === elsewhere.from) go(`/ghosts/${encodeURIComponent(elsewhere.session)}`, { replace: true });
  }, [elsewhere, projects]);
  const [asOpen, setAsOpen] = useState(() => kept('gfw.asOpen', false));
  const [railOpen, setRailOpen] = useState(() => kept('gfw.rail', typeof innerWidth === 'number' && innerWidth > 900));
  useEffect(() => keep('gfw.rail', railOpen), [railOpen]);
  useEffect(() => keep('gfw.asOpen', asOpen), [asOpen]);
  const S = useAgent();
  const tasked = !only && (S.tasks.some(x => !x.hidden) || S.deciding.length > 0);
  // Opened from the menu with nothing asked, the rail is there and says so; on its own it opens
  // only once something is asked. Ghosts-only has neither the rail nor its row in the menu.
  const [peek, setPeek] = useState(false);
  const rail = !only && railOpen && (tasked || peek);
  const waiting = useWaiting();
  // The home page is the sea and nothing else (sea.jsx), so the assistant is there as it is on
  // every other page: its row in the menu, and the panel it opens. The panel is not a page:
  // opening and closing it never adds a history entry. Ghosts-only has no assistant: its page is
  // a chat already, and a second place to talk reads as two assistants.
  const home = route.view === 'home';
  const panel = asOpen && !only;
  // What each Claude account has left: one read, for the line in the menu and the menu button's badge.
  const usage = useUsage(fleet);
  // The assistant lives above the pages; it needs to know where the person is.
  // `show`: the page itself, where the assistant and the requests cover it (ui.css, the same width). At a desk they are
  // columns beside it, and stay.
  const show = () => { if (matchMedia('(max-width: 900px)').matches) { setAsOpen(false); setRailOpen(false); setPeek(false); } };
  bind({ go, show, me, projects: projects || [], route, fleet, app: name });
  useEffect(() => () => unbind(), []);

  const offers = (view) => {
    if (only && !GHOSTS_ONLY.includes(view)) return false;
    const need = VIEWS.find(v => v.view === view)?.member;
    if (need && typeof fleet[need] !== 'function') return false;
    return fleet.offers ? fleet.offers(view) : true;
  };
  // Not read yet: the ground the gate stood on, for the moment it takes, rather than the whole
  // fleet drawn and then taken away again from someone who uses Ghosts. A few seconds at most
  // (mode.jsx load); nothing at all where the phone still has its late sign-in's card up.
  if (ui.state !== 'ready') return ui.late ? null : <div class="auth" aria-busy="true" />;
  const own = only && !ownKept.includes(route.view) ? null : extra?.screens?.[route.view];
  let main;
  if (own) main = own(route);
  else if (home) main = <Home projects={projects} hosts={hosts} />;
  else if (SHARED.includes(route.view) && !offers(route.view)) main = <NotHere view={route.view} />;
  else main = SCREENS[route.view](route, { projects, usage, way, waits });

  const hideRail = () => { setRailOpen(false); setPeek(false); };
  const toggleRail = (close) => { close(); if (rail) hideRail(); else { setRailOpen(true); setPeek(true); } };
  // The menu's row opens the panel on every page, the sea's included: there is no card on it.
  const toAssistant = (close) => { close(); setAsOpen(o => !o); };

  return (
    // Ghosts-only is called Ghosts wherever the app says its name: the bar, the drawer, the tab.
    <Frame name={only ? 'Ghosts' : name} sub={only ? t('ghosts.tagline') : sub} route={route} projects={only ? [] : projects} hosts={hosts} settings="/settings" lean={only}
           // Nothing of the assistant's or the rail's on Ghosts-only's bar: it has neither.
           menuBadge={only ? null : waiting} live={only ? null : <LiveControls />}
           class={`${frame.class || ''}${panel ? ' with-as' : ''}${rail ? ' with-rail' : ''}${only ? ' ghosts-only' : ''}`}
           // Ghosts-only's drawer is its ghosts, New ghost and Settings (ghosts.jsx GhostsDrawer).
           nav={(close, open) => only ? <GhostsDrawer open={open} close={close} id={route.view === 'ghosts' ? route.id : null} /> : <>
             <div class="as-row-nav"><AssistantLink open={panel} onClick={() => toAssistant(close)} /><LiveControls /></div>
             <TaskLink open={rail} onClick={() => toggleRail(close)} />
             {VIEWS.filter(v => v.nav && offers(v.view)).map(v => (
               <NavLink key={v.view} to={`/${v.view}`} active={route.view === v.view || VIEWS.find(x => x.view === route.view)?.under === v.view} onClick={close}>
                 <Icon name={v.nav[0]} /> {t(v.nav[1])} {badges[v.view] ? <span class="badge warn">{badges[v.view]}</span> : null}
               </NavLink>
             ))}
             {extra?.nav && !only ? extra.nav(route, close) : null}
             <AccountsLine u={usage} />
           </>}
           menuAlert={only ? null : usageAlert(usage)}
           below={frame.below}
           foot={(close) => <>
             {way ? <ToFleet cls="nav" close={close} waits={waits} /> : null}
             {frame.foot ? frame.foot(close, only) : only ? (
               // Settings by its name: a gear alone at the foot of a list of names is a symbol to learn.
               <div class="side-foot">
                 <NavLink to="/settings" active={route.view === 'settings'} onClick={close}><Icon name="gear" /> {t('nav.settings')}</NavLink>
               </div>
             ) : (
               <div class="side-foot">
                 <span class="grow" />
                 <a href="#/settings" class="icon-btn" title={t('nav.settings')} aria-label={t('nav.settings')} onClick={close}><Icon name="gear" /></a>
               </div>
             )}
           </>}
           topEnd={frame.topEnd}
           listNote={frame.listNote}
           banner={frame.banner}
           after={<>
             <ClaudeSigninHost />
             <EnrolNoticeHost />
             {told ? <Asks line={false} onList={setAsks} /> : null}
             {told && elsewhere && !mine ? <Elsewhere key={elsewhere.at} at={elsewhere.at} onClose={() => setElsewhere(null)} /> : null}
             {rail ? <TaskRail projects={projects} onClose={hideRail} /> : null}
             {panel
               ? <Assistant route={route} projects={projects} onClose={() => setAsOpen(false)} chip={tasked && !rail ? <TaskChip onClick={() => setRailOpen(true)} /> : null} />
               : null}
           </>}>
      {main}
    </Frame>
  );
}
