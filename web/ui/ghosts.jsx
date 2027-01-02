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
import { Fragment } from 'preact';
import { useState, useEffect, useLayoutEffect, useRef, useContext } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { SessionView, Said } from './session.jsx';
import { Ship } from './fleet.jsx';
import { Btn, Modal, Confirm, SendBtn, Markdown, usePoll, useStill, forgetRequest, toast, ago, STATUS } from './ui.jsx';
import { notRead, whyRead } from './why.js';
import { Unread } from './unread.jsx';
import { MenuOpen, hostGroups } from './shell.jsx';
import { sendsOnEnter } from './keys.js';
import { Skeleton } from './skeleton.jsx';
import { BackLink } from './back.jsx';
import { Icon } from './icon.jsx';
import { useUiMode, ToFleet } from './mode.jsx';
import { settleHeight } from './motion.js';
import { t, translate, normLang, locale } from './i18n.js';
import { GHOST_COLORS, LIMITS, SETUP_STEPS, AUTOMATION_MARK, NOTE_MARK, PLUGIN_PROMPT, SETUP_WINDOW, GUARD_SWITCHES, PRESS_SWITCHES, isHeartbeatOk, routineWords, toolWords, mailsWith, baseName } from '../../lib/ghosts-model.mjs';
import { describeTrigger } from './automations-model.js';
import { claudeSignin } from './claude-signin.jsx';
import { useBrowserSetting, useBrowserView, withSites, smsReturn, takeHeld } from './ghost-logins.jsx';
import { usePasskeySetup } from './passkey-setup.jsx';
import { FromSession, LinkedSettings, LinkedAway, notAsked } from './ghost-links.jsx';
import { WAITS, introducing, introEnd, idOf, ghostWaits, waitRoute, awayHosts } from './ghost-waits.js';
import { readdress } from './history.js';
import { joinMeta } from './phone-screen.jsx';
import './ghosts.css';

// A ghost still being introduced has no session yet, and that is not "Stopped": it is new
// (`introducing`, ghost-waits.js).
const stateOf = (g) => (introducing(g) ? 'new' : g.status);
// DEAD AND WANTED (lib/ghosts.mjs keep): coming back on its own, waiting for memory to come back,
// or crashed three times and left stopped for the owner. Each is drawn as the fleet status it is
// closest to, so the ship and the light say the same thing the words do. Needing a sign-in is the
// owner's to do, up or not, so it is drawn as the need-you it is. Restarting on its own chat to load
// a change (`reloading`) is coming back too, by choice rather than after a crash.
const KEPT = { restarting: { ship: 'starting', color: 'green' }, reloading: { ship: 'starting', color: 'green' }, memory: { ship: 'need-you', color: 'yellow' },
               crashed: { ship: 'lost', color: 'red' }, signin: { ship: 'need-you', color: 'yellow' } };
const shipState = (status) => (status === 'stopped' || status === 'new' || status === 'closed' ? 'idle' : KEPT[status] ? KEPT[status].ship : status);
// A ghost that needs the owner is waiting on an answer from them, nothing else: a question it asked
// or a call it was stopped from making (lib/ghosts.mjs view), so it says so in those words.
const statusWord = (status, g = null) => (status === 'new' ? t('ghosts.intro.status') : status === 'stopped' ? t('ghosts.stopped')
  : status === 'need-you' ? t('ghosts.waiting') : status === 'restarting' || status === 'reloading' ? t('ghosts.restarting')
  : status === 'memory' ? t('ghosts.waitMemory') : status === 'crashed' ? t('ghosts.crashedN', { n: g?.crashed?.n || 3 })
  : status === 'signin' ? t('ghosts.needsSignin') : status === 'closed' ? t('ghosts.link.closed')
  : status === 'idle' ? t('ghosts.idle')
  : (STATUS[status] || STATUS.unknown).label);
// A restart to load a change, as its chat line says it: coming, under way, done (GhostChat).
const RELOAD_LINES = ['ghosts.event.reloadSoon', 'ghosts.event.reloading', 'ghosts.event.reloaded'];
// A ghost that is up with nothing to do is waiting for its owner, not idle: «Inactiva» read as broken.
// It says the same word as a ghost that finished its turn, and wears that one's colour, so the roster
// never has "Ready" and "Idle" side by side; the hint under the word is what tells them apart.
const statusHint = (status) => (status === 'idle' ? t('ghosts.idle.hint') : status === 'ready' ? STATUS.ready.hint : undefined);
const statusColor = (status) => (status === 'idle' ? STATUS.ready.color : status === 'stopped' || status === 'new' || status === 'closed' ? 'grey' : KEPT[status] ? KEPT[status].color : (STATUS[status] || STATUS.unknown).color);

// ── ROOM FOR ANOTHER GHOST (lib/ghost-capacity.mjs) ──────────────────────────────────────────
// No count: memory decides. The roster's foot says what the ghosts use and what is left, in the
// place the count was, and a tap on it says the rest in a sheet. Full, New ghost stays where it is
// and looks disabled, and a tap on it opens that same sheet: a button that does nothing when
// tapped is what a refusal looked like before. The figures are the server's; the words are here.
// A size as lib/ghost-capacity.mjs gb() says it: GB to one decimal, and under a GB whole MB to the
// nearest ten, because "0.1 GB" left is a figure nobody can act on.
// A no-break space holds a figure to its unit: a sentence that wraps put "510" on one line and
// "MB" on the next.
const gb = (bytes) => {
  const b = Number(bytes) || 0, mb = Math.round(b / 2 ** 20 / 10) * 10;
  if (mb < 1000) return `${new Intl.NumberFormat(locale()).format(mb)}\u00a0MB`;
  return `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(b / 2 ** 30)}\u00a0GB`;
};
const fullWord = (m) => (m.why === 'cap' ? 'ghosts.mem.capFull' : m.why === 'disk' ? 'ghosts.mem.diskFull' : 'ghosts.mem.full');
const whereWord = (m) => t(m && m.scope === 'space' ? 'ghosts.mem.space' : 'ghosts.mem.machine');
// What the running ghosts use, said as the ghosts' and not the machine's: about the sum when each
// one was measured, at least it when some could not be, and only how many when none could.
const measuredOf = (m) => m.measured ?? m.running;
const useWords = (m) => !m.running ? t('ghosts.mem.useNone')
  : !measuredOf(m) ? t('ghosts.mem.rowRunning', { n: m.running })
  : t(measuredOf(m) < m.running ? 'ghosts.mem.useLeast' : 'ghosts.mem.use', { n: m.running, used: gb(m.used) });
function MemoryLine({ m, n }) {
  if (!m) return '\u00a0';
  if (m.full && m.why === 'cap') return <><span class="ghost-st c-yellow">{t('ghosts.mem.capFull')}</span> · {t('ghosts.mem.ofCap', { n, cap: m.cap })}</>;
  if (m.full && m.why === 'disk') return <><span class="ghost-st c-yellow">{t('ghosts.mem.diskFull')}</span> · {t('ghosts.mem.left', { left: gb(m.left) })}</>;
  const cap = m.cap ? ` · ${t('ghosts.mem.ofCap', { n, cap: m.cap })}` : '';
  if (m.full) return <><span class="ghost-st c-yellow">{t('ghosts.mem.full')}</span> · {useWords(m)}{cap}</>;
  if (!m.known) return <>{useWords(m)}{cap}</>;
  return <>{useWords(m)} · {t('ghosts.mem.left', { left: gb(m.left) })}{cap}</>;
}
function MemorySheet({ m, n, onClose }) {
  const where = whereWord(m);
  const cap = m.full && m.why === 'cap';
  const title = cap ? t('ghosts.mem.capTitle') : m.full ? t('ghosts.mem.fullTitle') : t('ghosts.mem.title');
  const row = (k, v) => <div><dt>{k}</dt><dd>{v}</dd></div>;
  if (m.full && m.why === 'disk') return (
    <Modal sheet title={t('ghosts.mem.diskTitle')} onClose={onClose}>
      <div class="modal-body ghost-mem">
        <p>{t('ghosts.mem.diskSay', { left: gb(m.left), total: gb(m.total) })}</p>
        <p class="muted">{t('ghosts.mem.diskWhat')}</p>
      </div>
    </Modal>
  );
  return (
    <Modal sheet title={title} onClose={onClose}>
      <div class="modal-body ghost-mem">
        <p>{cap ? t('ghosts.mem.capSay', { n, cap: m.cap })
          : m.full && !m.running ? t('ghosts.mem.fullSayNone', { estimate: gb(m.estimate), left: gb(m.left), where })
          : m.full ? t('ghosts.mem.fullSay', { use: useWords(m), estimate: gb(m.estimate), left: gb(m.left), where })
          : m.known ? t('ghosts.mem.how', { where }) : t('ghosts.mem.unknown', { where })}</p>
        {m.known ? (
          <dl class="ghost-mem-rows">
            {row(t('ghosts.mem.rowRunning', { n: m.running }), !m.running || measuredOf(m) === m.running ? gb(m.used)
              : measuredOf(m) ? t('ghosts.mem.atLeast', { used: gb(m.used) }) : t('ghosts.mem.unmeasured'))}
            {row(t('ghosts.mem.rowNeeds'), gb(m.estimate))}
            {row(t('ghosts.mem.rowLeft', { where }), gb(m.left))}
            {row(t('ghosts.mem.rowRoom'), m.full ? t('ghosts.mem.none') : t('ghosts.mem.more', { n: m.fits }))}
          </dl>
        ) : null}
        <p class="muted">{cap ? t('ghosts.mem.capWhat') : m.full && !m.running ? t('ghosts.mem.whatNone', { where }) : m.full ? t('ghosts.mem.what', { where }) : t('ghosts.mem.keep', { reserve: gb(m.reserve), where })}</p>
      </div>
    </Modal>
  );
}
// What New ghost does and says when there is no room: it opens the sheet instead of making one.
const createProps = (m, openNew, openMem) => (m && m.full
  ? { onClick: openMem, 'aria-disabled': 'true', 'aria-haspopup': 'dialog', title: t(fullWord(m)) }
  : { onClick: openNew });
// A SESSION THAT IS A GHOST (ghost-links.jsx) has a project and a session of its own, where a ghost's are the
// ghosts' project and its slug; and its line, until it is given one, says whose session it is.
const sessionOf = (g) => (g.linked ? g.session : g.slug);
const aboutOf = (g) => g.about || (g.linked ? t('ghosts.link.of', { project: g.project_name }) : '');
// This machine's own ghosts, which is what its memory line counts: a session was running before it was one.
const countOf = (ghosts) => ghosts.filter(g => !g.host_key && !g.linked).length;
const rank = (g) => (g?.setup ? SETUP_STEPS.indexOf(g.setup.step) : SETUP_STEPS.length);
const route = (id) => `/ghosts/${encodeURIComponent(id)}`;

// ── A GHOST ON A PAIRED MACHINE (fleet-serve GHOSTS) ─────────────────────────────────────────
// The roster carries each paired machine's ghosts after this one's, each with `host` (the machine's
// label, as every other screen names it) and `host_key`; this machine's have an empty key. Its
// address is `<slug>@<key>`, as a paired project's is, so a link to one never opens a ghost of the
// same name here. With no paired machine there is no key, no `hosts`, and every id is the bare slug
// (`idOf`, ghost-waits.js).
// A verb goes to the machine the ghost runs on: this one, or the paired one it names.
const onHost = (g, body) => (g && g.host_key ? { ...body, host: g.host_key } : body);
// The machines, when there is more than one: this one first, then each paired one that has ghosts
// to show, or that is not answering (one row, never left out).
const machines = (data) => (Array.isArray(data?.hosts) && data.hosts.length > 1 ? data.hosts : null);
const roomOn = (h) => h.self || h.online !== false;
const fullOn = (h) => !!(h.memory && h.memory.full);
// What a machine has room for, in a word or two: under its name in New ghost, on its heading.
const roomWord = (h) => (h.online === false ? t('settings.hostOffline')
  : fullOn(h) ? t(fullWord(h.memory))
  : h.self ? t('settings.hostThis')
  : h.memory && h.memory.known && h.memory.left != null ? t('ghosts.mem.left', { left: gb(h.memory.left) }) : '');
// The memory New ghost answers to: this machine's alone, or with a paired one, full only when no
// machine that answers has room.
const newMemory = (data, hosts) => (hosts && hosts.some(h => roomOn(h) && !fullOn(h)) ? null : data?.memory);
// New ghost from the drawer, which slides away before the page can open the picker: said here, and
// taken by the page when it is next drawn (Ghosts).
const wanted = { picker: false };

// ── what a turn the owner did not type is drawn as (session.jsx Chat eventOf) ───────────────────
// Each kind is read from how it was delivered, never from what it says:
//   - fleet-send's preamble for another agent's request, `[fleet] This request comes from another
//     agent (<socket>/<session>)`, with the sender's --why as its last line;
//   - the Stop hook's relay of an answer, `[fleet] <socket>/<session> answered your request: …`;
//   - fleet-serve's mark on an automation's prompt, `[ghostfleet:automation <id>] …`, looked up
//     among this ghost's routines and its heartbeat.
// The wrapper, the prompt and the sender's tool are never drawn. A request from the ghost that made
// this one, in its first half hour, is that ghost setting it up, and says what access it handed
// over with it (lib/ghosts.mjs handOver), by the name the owner knows. Any other [fleet] line is the
// machine talking to itself and is left out, as is a note (NOTE_MARK) and a check-in that found
// nothing to do, with its HEARTBEAT_OK. So is a prompt a plugin submits between turns, which Claude
// Code frames as `The <plugin> plugin sent a message: …`: live, the ledger's reminder to close an
// item was drawn as the owner's own message, with its ids and its fleet-ledger commands.
const RELAY = /^\[fleet\] This request comes from another agent \(([^)\s]+)\)/;
const ANSWERED = /^\[fleet\] ([^\s/]+\/[^\s/]+) [^:\n]{1,40} your request:/;
const WHY = /\n\nWhy: ([^\n]+)\s*$/;
// What a handed allow is called where the owner reads it: the maker's skill that uses it, or else
// the host, the program, or the app.
const accessName = (x) => x.label || (x.kind === 'http' ? x.host : x.kind === 'program' ? x.program : toolWords(x.tool).app);
export function eventOf(m, next, { g, team }) {
  const text = String(m.text || '');
  if (m.role === 'assistant') return isHeartbeatOk(text) || (m.progress && next?.role === 'assistant' && isHeartbeatOk(next.text)) ? null : undefined;
  if (m.role !== 'user') return undefined;
  if (text.startsWith(NOTE_MARK) || PLUGIN_PROMPT.test(text)) return null;
  const who = (peer) => {
    const i = peer.lastIndexOf('/');
    const x = /(^|-)ghosts$/.test(peer.slice(0, i)) && team.find(a => a.slug === peer.slice(i + 1));
    return x ? x.name : t('ghosts.event.agent');
  };
  if (text.startsWith(AUTOMATION_MARK)) {
    const id = text.slice(AUTOMATION_MARK.length).split(']')[0];
    if (id && id === g.heartbeatId) return next && next.role === 'assistant' && isHeartbeatOk(next.text) ? null : t('ghosts.event.checkin');
    const r = (g.routines || []).find(x => x.id === id && x.trigger);
    return r ? t('ghosts.event.routine', { when: describeTrigger(r.trigger) }) : t('ghosts.event.routineBare');
  }
  let p = RELAY.exec(text);
  if (p) {
    const from = who(p[1]), slug = p[1].slice(p[1].lastIndexOf('/') + 1);
    if (g.madeBy && slug === g.madeBy && (m.ts || 0) - (g.created || 0) < SETUP_WINDOW) {
      const got = [...new Set((g.guard?.allows || []).filter(x => x.from === g.madeBy).map(accessName))];
      return got.length ? t('ghosts.event.setUpWith', { from, to: g.name, what: got.join(', ') }) : t('ghosts.event.setUp', { from, to: g.name });
    }
    const why = (WHY.exec(text)?.[1] || '').trim().replace(/[.!]+$/, '').slice(0, 90);
    const what = why && /^\p{Lu}\p{Ll}/u.test(why) ? why.charAt(0).toLowerCase() + why.slice(1) : why;
    return what ? t('ghosts.event.asked', { from, to: g.name, what }) : t('ghosts.event.askedPlain', { from, to: g.name });
  }
  p = ANSWERED.exec(text);
  if (p) return t('ghosts.event.answered', { from: who(p[1]), to: g.name });
  return text.startsWith('[fleet] ') ? null : undefined;
}

// Ghosts-only (app.jsx): on a desk there is no sidebar, so Settings is reached from here. Anywhere
// else the sidebar has it, and a second gear would be a second way to the same place.
const SettingsGear = () => (
  <a href="#/settings" class="icon-btn ghosts-gear" title={t('nav.settings')} aria-label={t('nav.settings')}><Icon name="gear" /></a>
);
// ...and on a phone, Ghosts-only has no bar above the page: the drawer (Ghosts, Settings) opens from
// the first thing in the page's own top row, where the way back used to be (ghosts.css).
function MenuBtn() {
  const open = useContext(MenuOpen);
  return open ? <button type="button" class="icon-btn ghost-menu" aria-label={t('nav.menu')} title={t('nav.menu')} onClick={open}><Icon name="menu" /></button> : null;
}

// THE DRAWER IN GHOSTS-ONLY IS THE GHOSTS THEMSELVES (app.jsx nav): each one's ship, name and one
// word of state, then New ghost, with Settings at its foot. It held one "Ghosts" row, a tap that
// led to the list a tap would have shown anyway. A ghost tapped opens its chat and the drawer
// closes. The list is read only while the drawer is open, and kept through its slide out.
// WHAT NEW GHOST WAITS FOR, when the app has a say (fleet.ghostGate): in the Team's spaces, the
// person's own Claude (ee/team/web/src/first-run.jsx). `blocked`: the control says so in the gate's
// words, looks disabled, and opens the gate where it is due instead of asking the server, which
// would refuse it. `held`: the page makes no first "Ghost" by itself, while the gate is open or not
// yet read. With no gate (the phone, ghostfleet's own server) nothing waits.
const NO_GATE = { blocked: false, held: false };
function useGhostGate(fleet) {
  const g = fleet.ghostGate;
  const [, bump] = useState(0);
  useEffect(() => (g ? g.subscribe(() => bump(n => n + 1)) : undefined), [g]);
  return g ? { ...g.get(), open: g.open, label: g.label(), hint: g.hint() } : NO_GATE;
}
// A failure the app has already shown (the gate, opened by the server's refusal) is not toasted too.
const said = (e) => { if (!e?.shown) toast(refusal(e), 'bad'); };

export function GhostsDrawer({ open, close, id }) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) { setShown(true); return undefined; }
    const tm = setTimeout(() => setShown(false), 250);
    return () => clearTimeout(tm);
  }, [open]);
  return shown ? <DrawerList close={close} id={id} /> : <div class="side-list" />;
}
function DrawerList({ close, id }) {
  const fleet = useFleet();
  // The Ghosts page's own read, kept under the same key, so the drawer opens on the list already shown.
  const { data, error, reload } = usePoll(() => fleet.ghosts(), 4000, [], { key: 'ghosts' });
  const ghosts = data?.ghosts || [];
  const hosts = machines(data);
  const mine = countOf(ghosts);
  // With a paired machine New ghost asks which (NewGhost), so it is shut only when no machine that
  // answers has room: this one being full is then a reason to pick the other, not a dead button.
  const mem = data?.from_session ? null : newMemory(data, hosts);
  const [adding, setAdding] = useState(false);
  const [memOpen, setMemOpen] = useState(false);
  const gate = useGhostGate(fleet);
  const openNew = async () => {
    // Which machine, or which session, is asked on the page, where the picker opens over the roster.
    if (hosts || data?.from_session) { wanted.picker = true; close(); fleet.go('/ghosts'); dispatchEvent(new Event('gf-ghost-new')); return; }
    setAdding(true);
    try { const r = await fleet.ghostVerb('setup', { new: true }); close(); fleet.go(route(r.ghost.slug)); }
    catch (e) { said(e); }
    finally { setAdding(false); }
  };
  const row = (g) => (
    <a key={idOf(g)} class={`nav ghost-nav${id === idOf(g) ? ' on' : ''}`} href={`#${route(idOf(g))}`} aria-current={id === idOf(g) ? 'true' : undefined}
       onClick={(e) => { e.preventDefault(); close(); fleet.go(route(idOf(g))); }}>
      <Ship state={shipState(stateOf(g))} size={24} hull={g.color} />
      <span class="grow ellipsis ghost-nav-name">{g.name}</span>
      <span class={`ghost-st small c-${statusColor(stateOf(g))}`} title={statusHint(stateOf(g))}>{statusWord(stateOf(g), g)}</span>
    </a>
  );
  return (
    <div class="side-list ghost-drawer">
      <WaitsLink data={data} on={id === WAITS} cls="nav" onGo={() => { close(); fleet.go(WAITS_AT); }} />
      {error && !data ? <Unread say={notRead('read.ghosts', error)} retry={reload} /> : !data ? <Skeleton shape="lines" n={3} /> : null}
      {hosts ? hostGroups(ghosts, hosts).map(({ h, items }) => (h.online === false || items.length ? (
        <Fragment key={`h:${h.key}`}>
          <p class={`side-host ghost-nav-host${h.online === false ? ' down' : ''}`}><span class="ellipsis">{h.label}</span>{h.online === false ? <small>{t('settings.hostOffline')}</small> : h.self ? <small>{t('settings.hostThis')}</small> : null}</p>
          {h.online === false ? <OfflineRow h={h} small /> : items.map(row)}
        </Fragment>
      ) : null)) : ghosts.map(row)}
      {data && gate.blocked ? <button type="button" class="nav ghost-nav-new is-blocked" aria-disabled="true"
                                      onClick={() => { close(); gate.open(ghosts.length ? 'new' : 'first', ghosts.length ? openNew : null); }}><Icon name="lock" /> {gate.label}</button>
        : data ? <button type="button" class="nav ghost-nav-new" {...createProps(mem, openNew, () => setMemOpen(true))} disabled={!!data.conflict || adding}
                         aria-busy={adding ? 'true' : undefined}><Icon name="plus" /> {t('ghosts.new')}</button> : null}
      {memOpen && data?.memory ? <MemorySheet m={data.memory} n={mine} onClose={() => setMemOpen(false)} /> : null}
    </div>
  );
}

// A refusal in the owner's language: a 409 for memory carries its Spanish beside the English.
// The phone's api puts the answer on `json`, the Team app's on `body`: the same answer either way.
const refusal = (e) => (locale() === 'es' && e && (e.json || e.body)?.text_es) || (e && e.message) || String(e);

// A MACHINE THAT IS NOT ANSWERING IS ONE ROW, where its ghosts were: what it is and since when,
// at a ghost row's height, so the rows above it stay where they are and the row is the same one
// every poll until it answers again. Not a link: there is nothing on the other side to open.
function OfflineRow({ h, small = false }) {
  const since = h.last_seen ? Math.max(0, Math.floor(Date.now() / 1000) - h.last_seen) : null;
  const line = since != null ? t('ghosts.host.offline', { ago: ago(since) }) : t('settings.hostOffline');
  return small ? (
    <p class="nav ghost-nav ghost-offline" role="status"><Ship state="idle" size={24} /><span class="grow ellipsis muted">{line}</span></p>
  ) : (
    <div class="ghost-row ghost-offline" role="status">
      <Ship state="idle" size={40} />
      <span class="ghost-row-text">
        <span class="ghost-row-top"><b class="ghost-name">{h.label}</b></span>
        <span class="ghost-row-meta"><span class="ghost-st c-grey">{line}</span></span>
      </span>
    </div>
  );
}

// NEW GHOST, WHEN THERE IS MORE THAN ONE MACHINE: which one it runs on, asked in a sheet over the
// roster before anything is made. This machine is picked already, so the one tap that made a ghost
// still makes it here, unless its memory is full and another's is not; a machine that is not
// answering, or has no room, is shown and cannot be picked, with the reason under its name. The ghost is made where it was picked and opens
// there, introducing itself in its own chat as one made here does.
//   AND WHEN A SESSION IS OPEN THAT CAN BE ONE (`onFrom`), with one machine or more: the same sheet has From a
// session under it. That takes no memory, so a machine with no room (`full`) still opens this, and Make it
// says why it cannot.
function NewGhost({ hosts, full = null, onFull, onFrom, onClose, onMade }) {
  const fleet = useFleet();
  // The first machine with room, which is this one unless it is full.
  const [pick, setPick] = useState(() => (hosts ? (hosts.find(h => roomOn(h) && !fullOn(h)) || hosts[0]).key : ''));
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try { const r = await fleet.ghostVerb('setup', pick ? { new: true, host: pick } : { new: true }); onMade(r); }
    catch (x) { said(x); setBusy(false); }
  };
  return (
    <Modal sheet title={t('ghosts.new')} onClose={onClose}>
      <form class="modal-body ghost-new" onSubmit={go}>
        {hosts ? null : <p>{t('ghosts.new.say')}</p>}
        {hosts ? <fieldset class="field">
          <legend><span>{t('ghosts.host.where')}</span></legend>
          <div class="seg ghost-hosts" role="radiogroup" aria-label={t('ghosts.host.where')}>
            {hosts.map(h => {
              const can = roomOn(h) && !fullOn(h);
              return (
                <button key={h.key} type="button" role="radio" aria-checked={pick === h.key} class={pick === h.key ? 'on' : ''}
                        disabled={!can || busy} onClick={() => setPick(h.key)}>
                  <span class="ellipsis">{h.label}</span><span class="muted small">{roomWord(h)}</span>
                </button>
              );
            })}
          </div>
        </fieldset> : null}
        {onFrom ? (
          <div class="ghost-from">
            <Btn icon="link" aria-haspopup="dialog" disabled={busy} onClick={onFrom}>{t('ghosts.link.from')}</Btn>
            <span class="muted small">{t('ghosts.link.fromHint')}</span>
          </div>
        ) : null}
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          {full ? <Btn kind="primary" {...createProps(full, null, onFull)}>{t('ghosts.host.make')}</Btn>
            : <Btn kind="primary" type="submit" disabled={busy} aria-busy={busy ? 'true' : undefined}>{busy ? t('common.wait') : t('ghosts.host.make')}</Btn>}
        </footer>
      </form>
    </Modal>
  );
}

// ── WHAT THE GHOSTS WAIT ON THE OWNER FOR (ghost-waits.js) ───────────────────────────────────
// A list of its own beside the roster on a desk, a page on a phone. The Queue draws the same items
// with the same card, so what one says the other does. The roster's status word says one ghost
// needs an answer; it cannot say how many, or for what, and a ghost stopped with a question open
// says "Stopped".
const WAITS_AT = `/ghosts/${WAITS}`;
const WAIT_WORD = { intro: 'phone.queueState.question', ask: 'phone.queueState.question', hold: 'ghosts.waits.hold', opening: 'phone.queueState.question', signin: 'ghosts.needsSignin', sms: 'ghosts.waits.sms' };
// In the words its chat has for it, and never more than the chat shows: a held call is what it would
// do as the guard read it (actWords), never its command line, and a text is that one is awaited.
function waitWords({ kind, g, ask, hold, step }) {
  if (kind === 'ask') return ask.q;
  if (kind === 'intro') return t(step === 'name' ? 'ghosts.intro.hi' : `ghosts.intro.${step}`, { name: g.setup.from });
  if (kind === 'signin') return g.signin?.ran ? t('claudeSignin.ran') : t('ghosts.signinSay', { name: g.name });
  if (kind === 'sms') return t('ghosts.waits.smsSay', { name: g.name });
  if (kind === 'opening') return t('ghosts.waits.openingSay', { name: g.name });
  const acts = hold.acts || [], login = acts.find(a => typeof a.login === 'string');
  const words = login ? t('ghosts.hold.login.q', { site: siteOf(login.origin) }) : acts.map(a => actWords(a, g.name)).filter(Boolean).join(' · ');
  return withSites(words, acts.flatMap(sitesOf));
}
export function GhostWaitCard({ w }) {
  const fleet = useFleet();
  const { g } = w, to = waitRoute(w);
  return (
    <a class="card extra-card s-yellow ghost-wait" href={`#${to}`} data-wait={w.key} onClick={(e) => { e.preventDefault(); fleet.go(to); }}>
      <span class="pill c-yellow">{t(WAIT_WORD[w.kind])}</span>
      <h3><Ship state={shipState(stateOf(g))} size={24} hull={g.color} /><span class="ellipsis">{g.name}</span></h3>
      <p class="ghost-wait-say">{waitWords(w)}</p>
      <p class="muted">{joinMeta(g.host_key ? g.host : null, w.at ? ago(Math.max(0, Date.now() / 1000 - w.at)) : '')}</p>
    </a>
  );
}
// A MACHINE THAT DID NOT ANSWER IS SAID, at the end of the list, where a machine going quiet moves
// nothing: left out, what waits on it is missing from a list that reads as whole.
export function WaitsAway({ hosts }) {
  return hosts.map(h => (
    <p key={h.key} class="waits-away muted" role="status"><Icon name="warning" /> <span>{t('phone.hostAway', { host: h.label })}{h.last_seen
      ? ` ${t('phone.hostAwaySeen', { ago: ago(Math.max(0, Math.floor(Date.now() / 1000) - h.last_seen)) })}` : ''}</span></p>
  ));
}
// The way in, always there and always one height, with how many are waiting when some are.
function WaitsLink({ data, on, onGo, cls = '' }) {
  const n = ghostWaits(data).length;
  return (
    <a class={`${cls} ghost-waits-link${on ? ' on' : ''}`} href={`#${WAITS_AT}`} aria-current={on ? 'true' : undefined} onClick={(e) => { e.preventDefault(); onGo(); }}>
      <Icon name="hourglass" /><span class="grow ellipsis">{t('ghosts.waits.title')}</span>{n ? <span class="badge need">{n}</span> : null}</a>
  );
}
function GhostWaits({ data, error, reload, only }) {
  const items = ghostWaits(data), away = awayHosts(data);
  return (
    <div class="ghost-waits">
      <header class="ghost-head">
        {only ? <MenuBtn /> : <BackLink parent="/ghosts" />}
        <div class="ghost-head-text"><h2><span class="ghost-name">{t('ghosts.waits.title')}</span></h2></div>
      </header>
      <div class="ghost-waits-list fleet-extra" data-keep-scroll="waits">
        <Unread say={notRead('read.ghosts', error)} retry={reload} />
        {!data && !error ? <Skeleton shape="cards" box="extra-grid" n={3} /> : null}
        <div class="extra-grid">{items.map(w => <GhostWaitCard key={w.key} w={w} />)}</div>
        {data && !items.length ? <p class="empty">{t(away.length ? 'phone.nothingWaitingHere' : 'ghosts.waits.none')}</p> : null}
        <WaitsAway hosts={away} />
      </div>
    </div>
  );
}

// A GHOST ON ANOTHER MACHINE IS TALKED TO HERE AND CHANGED THERE (fleet-serve GHOSTS): its name and
// colour, Ask me first, its rules, its skills, its routines and removing it are that machine's to
// decide, and the server refuses each one named. So Edit says so, in a sheet like the form it stands
// in for, rather than drawing a form whose every control would be refused.
function PeerSettings({ ghost, onClose }) {
  return (
    <Modal sheet title={t('ghosts.form.editTitle', { name: ghost.name })} onClose={onClose}>
      <div class="modal-body ghost-elsewhere">
        <p>{t(ghost.linked ? 'ghosts.host.session' : 'ghosts.host.settings', { name: ghost.name, host: ghost.host, project: ghost.project_name })}</p>
        <p class="ghost-elsewhere-do"><b>{t('ghosts.host.changeThere', { host: ghost.host })}</b></p>
      </div>
      <footer><Btn kind="primary" onClick={onClose}>{t('common.close')}</Btn></footer>
    </Modal>
  );
}

// The ghost asked for is on a machine that has stopped answering: said in its place, rather than
// opening another ghost under the person's finger.
function GhostAway({ h, id }) {
  const name = id.slice(0, id.lastIndexOf('@'));
  const since = h.last_seen ? Math.max(0, Math.floor(Date.now() / 1000) - h.last_seen) : null;
  return (
    <div class="ghost-stopped" role="status">
      <Ship state="idle" size={64} />
      <p>{t('ghosts.host.away', { name, host: h.label })}</p>
      <p class="muted small">{since != null ? t('ghosts.host.offline', { ago: ago(since) }) : t('settings.hostOffline')}</p>
    </div>
  );
}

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

export function Ghosts({ id, signin = null, openAt = null, way = false, asking = 0 }) {
  const waits = id === WAITS;
  const fleet = useFleet();
  const wide = useWide();
  const ui = useUiMode(fleet), only = ui.mode === 'ghosts';
  const { data, error, loading, reload } = usePoll(() => fleet.ghosts(), 4000, [], { key: 'ghosts' });
  const [form, setForm] = useState(null);               // null | { ghost, signin?, kept? } (Edit)
  const ghosts = data?.ghosts || [];
  // BACK FROM SETTINGS → SMS CODES to the sign-in that went there (ghost-logins.jsx toSmsCodes): the
  // address names this ghost and that sign-in, and nothing else. Its list is read first, and the
  // form, Sign-ins and the sign-in open together on the record as it is saved now, or nothing opens:
  // a ghost or sign-in gone since, or a read that fails, leaves the page as it is, never half-open.
  // Either way the address goes back to the ghost's own, so nothing opens twice. What the form had
  // not saved when the line left is this ghost's to take back, once, and the reopened form starts
  // from it (ghost-logins.jsx takeHeld): taken here whether or not the sign-in is still there.
  useEffect(() => {
    if (!signin || !data) return undefined;
    let live = true;
    const g = ghosts.find(x => !x.host_key && x.slug === id);
    const done = () => fleet.go(route(id), { replace: true });
    if (!g || !smsReturn(id, signin)) { done(); return undefined; }
    const kept = takeHeld(g.slug);
    fleet.ghostVerb('signins', { slug: g.slug }).then((r) => {
      if (!live) return;
      const rec = (r?.signins || []).find(s => s.id === signin);
      if (rec) setForm({ ghost: g, signin: { rec, read: { signins: r.signins, sources: r.sources || [] } }, kept });
      done();
    }, () => { if (live) done(); });
    return () => { live = false; };
  }, [signin, id, !!data]);
  const hosts = machines(data);
  // The principal is this machine's: each machine keeps its own up, and the one the owner talks to
  // on a desk is the one on the desk's own machine.
  const principal = ghosts.find(g => g.principal && !g.host_key) || ghosts.find(g => g.principal);
  // The ghost asked for is on a machine that is not answering: its place says so (GhostAway).
  const away = id && id.includes('@') && hosts ? hosts.find(h => !h.self && h.online === false && id.endsWith(`@${h.key}`)) || null : null;
  // A desk always has someone open: the one asked for, else the principal (the one the owner
  // talks to), else the first. A phone opens one only when asked.
  const sel = ghosts.find(g => idOf(g) === id) || (wide && !away && !waits ? principal || ghosts[0] : null) || null;
  const [memOpen, setMemOpen] = useState(false);
  // This machine's ghosts: its memory line and its sheet count these, not the other machine's.
  const mine = countOf(ghosts);
  const mem = newMemory(data, hosts), fromSession = !!data?.from_session && !!fleet.ghostSessions;
  const done = (slug) => { setForm(null); reload(); if (slug) fleet.go(route(slug)); };
  // AN OFFER OPENS ITSELF: a teammate's copy is found where the ghosts are, by the page putting its
  // sheet up once per offer, never as a row that pushes the roster down. Closed with its ✕ it is
  // still open on the server, and the next visit puts it up again until it is answered or ends.
  const share = fleet.share || null;
  const offers = usePoll(() => (share ? share.offers() : Promise.resolve(null)), 15000, [], { key: 'share-offers' });
  const incoming = offers.data?.incoming || [];
  const [offer, setOffer] = useState(null);
  const shown = useRef(new Set());
  useEffect(() => {
    if (offer || form) return;
    const next = incoming.find(o => !shown.current.has(o.id));
    if (next) { shown.current.add(next.id); setOffer(next); }
  }, [incoming.map(o => o.id).join(' '), !!offer, !!form]);
  const answered = (slug) => { setOffer(null); offers.reload?.(); reload(); if (slug) fleet.go(route(slug)); };
  // NEW GHOST MAKES ONE AND OPENS ITS CHAT, where it introduces itself (GhostIntro). The server
  // names it ("Ghost 2", …) and gives it the first colour nobody has. With a paired machine it
  // first asks which machine (NewGhost), this one already picked.
  const [adding, setAdding] = useState(false);
  const gate = useGhostGate(fleet);
  // Neither Accept nor Decline is taken from an offer that has just come up, or from one whose lock has just
  // given its place to Accept (ui.jsx useStill). Counted here, which stays from one offer to the next.
  const offerWait = useStill(offer ? `${offer.id}${gate.blocked ? ' locked' : ''}` : null);
  const [picking, setPicking] = useState(false);        // New ghost's sheet; 'session' is From a session
  const made = (r) => { setPicking(false); reload(); fleet.go(route(idOf({ ...r.ghost, host_key: r.host_key || '' }))); };
  const openNew = async () => {
    if (hosts || fromSession) { setPicking(true); return; }
    setAdding(true);
    try { made(await fleet.ghostVerb('setup', { new: true })); }
    catch (e) { said(e); reload(); }
    finally { setAdding(false); }
  };
  // Blocked, New ghost opens the gate; once through it, a new ghost is made as if pressed again,
  // and the first one by the page itself (below), so it is never made twice.
  const newBlocked = () => gate.open(ghosts.length ? 'new' : 'first', ghosts.length ? openNew : null);
  useEffect(() => {
    const take = () => { if (wanted.picker) { wanted.picker = false; setPicking(true); } };
    take();
    addEventListener('gf-ghost-new', take);
    return () => removeEventListener('gf-ghost-new', take);
  }, []);
  // NO GHOSTS IS NOT A PAGE OF ITS OWN. Opened with none, the page makes "Ghost" and goes straight
  // to its chat: there was a screen saying there were none, with one button on it, and the button
  // was the only thing anyone could do there. Made once per visit; a refusal is said where the
  // roster would be, with a way to ask again, rather than asked again on every poll.
  const [making, setMaking] = useState({ busy: false, err: '' });
  const asked = useRef(false);
  // Not while the gate holds it; a refusal the gate took (the server said Claude first) is asked
  // again once the gate lets it through, rather than left as an error with a retry. Nor while the
  // page itself is a guess (mode.jsx): somebody who uses Ghostfleet would find a ghost they never made.
  const held = gate.held || !!ui.guess;
  useEffect(() => {
    if (!data || ghosts.length || data.conflict || asked.current || away || waits || gate.blocked || held) return;
    asked.current = true;
    setMaking({ busy: true, err: '' });
    fleet.ghostVerb('setup', {})
      .then((r) => { setMaking({ busy: false, err: '' }); reload(); fleet.go(route(r.ghost.slug), { replace: true }); },
            (e) => { if (e?.shown) asked.current = false; setMaking({ busy: false, err: e?.shown ? '' : e?.name === 'OfflineError' ? whyRead(e) : e.message || String(e) }); });
  }, [data, ghosts.length, gate.blocked, held, waits]);
  const again = () => { asked.current = false; setMaking({ busy: false, err: '' }); reload(); };

  const problem = error ? <Unread say={notRead('read.ghosts', error)} retry={reload} />
    : data?.conflict ? <p class="err" role="alert">{data.conflict}</p>
    : making.err ? <p class="err" role="alert">{making.err} <button type="button" class="link-btn" onClick={again}>{t('phone.retry')}</button></p> : null;
  // While "Ghost" is being made there is nobody to list yet; a phone shows the chat's side
  // already, so the roster does not flash up first and give way to the chat a moment later.
  const opening = !waits && !ghosts.length && !gate.blocked && (making.busy || (data && !data.conflict && !making.err && !asked.current && !held) || !!id);
  const row = (g) => (
    <li key={idOf(g)}>
      <a class="ghost-row" href={`#${route(idOf(g))}`} aria-current={sel && idOf(sel) === idOf(g) ? 'true' : undefined}
         style={{ '--hull': `var(--gf-${g.color})` }}
         onClick={(e) => { e.preventDefault(); fleet.go(route(idOf(g))); }}>
        <Ship state={shipState(stateOf(g))} size={40} hull={g.color} />
        <span class="ghost-row-text">
          <span class="ghost-row-top"><b class="ghost-name">{g.name}</b></span>
          <span class="ghost-row-meta"><span class={`ghost-st c-${statusColor(stateOf(g))}`} title={statusHint(stateOf(g))}>{statusWord(stateOf(g), g)}</span>{g.age != null ? <span class="muted">{ago(g.age)}</span> : null}</span>
          {/* What it is for, one line: a name says who, and this says why you would open it. */}
          <span class="ghost-row-role muted">{aboutOf(g)}</span>
        </span>
      </a>
    </li>
  );
  // ONE HEADING PER MACHINE, this one first, as the project list draws them (shell.jsx hostGroups),
  // only when there is more than one. A machine with nothing to list has no heading; one that is not
  // answering keeps its heading and one row under it, so it is seen to be down, not missed.
  const groups = hosts ? hostGroups(ghosts, hosts).filter(({ h, items }) => h.online === false || items.length) : null;

  return (
    <div class={`page ghosts${sel || opening || away || waits ? ' has-open' : ''}`}>
      <div class="ghosts-split">
        <aside class="ghost-roster" aria-label={t('phone.nav.ghosts')}>
          <header class={`ghost-roster-head${gate.blocked ? ' is-gated' : ''}`}>
            {only ? <MenuBtn /> : null}
            <h1>{t('phone.nav.ghosts')}</h1>
            <span class="ghost-roster-acts">
              {only ? <SettingsGear /> : null}
              {gate.blocked
                ? <Btn kind="is-blocked" icon="lock" aria-disabled="true" onClick={newBlocked}>{gate.label}</Btn>
                : <Btn kind={sel ? '' : 'primary'} icon="plus" {...createProps(fromSession ? null : mem, openNew, () => setMemOpen(true))} disabled={!data || !!data.conflict || adding}
                       aria-busy={adding ? 'true' : undefined}>{t('ghosts.new')}</Btn>}
            </span>
          </header>
          <WaitsLink data={data} on={waits} onGo={() => fleet.go(WAITS_AT)} />
          {problem}
          {data && gate.blocked && !ghosts.length ? <p class="ghost-gate muted">{gate.hint}</p> : null}
          {loading && !data ? <Skeleton shape="rows" n={3} /> : groups ? (
            <div class="ghost-list ghost-hosts-list">
              {groups.map(({ h, items }) => (
                <section key={`h:${h.key}`} class="ghost-host-group" aria-label={h.label}>
                  <h2 class={`ghost-host${h.online === false ? ' down' : ''}`}><span class="ellipsis">{h.label}</span>
                    {h.online === false ? <small>{t('settings.hostOffline')}</small> : h.self ? <small class="muted">{t('settings.hostThis')}</small> : null}
                    {!h.self && h.online !== false && roomWord(h) ? <small class={`ghost-host-n ${fullOn(h) ? 'c-yellow' : 'muted'}`}>{roomWord(h)}</small> : null}</h2>
                  {h.online === false ? <OfflineRow h={h} /> : <ul class="ghost-group">{items.map(row)}</ul>}
                </section>
              ))}
            </div>
          ) : (
            <ul class="ghost-list">{ghosts.map(row)}</ul>
          )}
          {/* Between the list and the line at its foot: the list is what gives it room, so it moves neither. */}
          {way ? <ToFleet cls="ghost-to-fleet" waits={asking} /> : null}
          {/* Always drawn, a line tall before the first read, so nothing under the roster moves. With a
              paired machine it is this machine's, and says so: the other's is on its heading. */}
          <button type="button" class="ghost-count muted small" aria-haspopup="dialog" disabled={!data?.memory} onClick={() => setMemOpen(true)}>
            <span class="ellipsis">{hosts ? `${(hosts.find(h => h.self) || hosts[0]).label} · ` : null}<MemoryLine m={data?.memory} n={mine} /></span>
          </button>
        </aside>
        <section class="ghost-pane">
          {waits ? <GhostWaits data={data} error={error} reload={reload} only={only} />
            : sel ? <GhostChat key={idOf(sel)} g={sel} openAt={openAt} team={ghosts.filter(x => (x.host_key || '') === (sel.host_key || ''))}
                            project={sel.host_key || sel.linked ? sel.project : data.project} only={only} display={sel.host_key ? true : data?.browser_display !== false} onEdit={() => setForm({ ghost: sel })} onChanged={reload} />
            : away ? <GhostAway h={away} id={id} /> : null}
        </section>
      </div>
      {memOpen && data?.memory ? <MemorySheet m={data.memory} n={mine} onClose={() => setMemOpen(false)} /> : null}
      {offer ? <OfferSheet o={offer} wait={offerWait} onClose={() => setOffer(null)} onDone={answered} /> : null}
      {form && form.ghost.host_key ? <PeerSettings ghost={form.ghost} onClose={() => setForm(null)} />
        : form && form.ghost.linked ? <LinkedSettings ghost={form.ghost} onClose={() => setForm(null)} onDone={() => done(null)}
                                                      onGone={() => { done(null); fleet.go('/ghosts', { replace: true }); }} />
        : form ? <GhostForm ghost={form.ghost} current={ghosts.find(x => !x.host_key && x.slug === form.ghost.slug)} project={data?.project} team={ghosts.filter(x => !x.host_key)} here={data?.screen_here} mac={data?.screen_mac}
                         browserHere={data?.browser_here} browserInstall={data?.browser_install} space={!!data?.space} display={data?.browser_display !== false} signin={form.signin || null} kept={form.kept || null}
                         working={ghosts.find(x => !x.host_key && x.slug === form.ghost.slug)?.status === 'working'}
                         onClose={() => setForm(null)} onDone={done} onChanged={reload} /> : null}
      {picking === 'session' ? <FromSession team={ghosts.filter(g => !g.host_key)} onClose={() => setPicking(false)} onMade={(slug) => { setPicking(false); done(slug); }} />
        : picking && (hosts || fromSession) ? <NewGhost hosts={hosts} full={mem?.full ? mem : null} onFull={() => { setPicking(false); setMemOpen(true); }}
                                                        onFrom={fromSession ? () => setPicking('session') : null} onClose={() => setPicking(false)} onMade={made} /> : null}
    </div>
  );
}

// One ghost: who it is above, its conversation below. A ghost being introduced has no session yet,
// so its chat is its introduction (GhostIntro); once that is answered its session starts, and the
// session's chat opens with the introduction still at its top, as the first thing that was said. A
// ghost that is not running (stopped, or a start that failed) has the one thing that brings it back.
function GhostChat({ g: polled, team = [], project, only = false, display = true, openAt = null, onEdit, onChanged }) {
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
  // RESTARTING TO LOAD A CHANGE (lib/ghosts.mjs keep) it is the same conversation before and after,
  // so the chat stays, on the card it had, for the seconds its session is replaced: not the
  // not-running box and then the chat again, which would be a page lost and found for nothing.
  const lastCard = useRef(null);
  // So does a session whose fleet missed one read; one its owner closed has a card and no conversation to draw.
  if (g.card) lastCard.current = g.card;
  else if (g.status !== 'reloading' && !(g.linked && g.status === 'unknown')) lastCard.current = null;
  const card = g.linked && g.status === 'closed' ? null : g.card || lastCard.current;
  const intro = introducing(g);
  const showIntro = !card && (intro || g.status === 'starting' || g.status === 'working' || (g.setup && waking && Date.now() - waking < 60000));
  // Told what to help with, it is at work on it from the answer on (lib/ghosts.mjs setup sends it).
  const status = showIntro && !intro ? (g.setup?.role ? 'working' : 'starting') : stateOf(g);
  // It has ended, so what Claude asks when it is started again is asked anew, though it reads the same.
  const ended = g.status === 'stopped' || g.status === 'crashed';
  useEffect(() => { if (ended) forgetRequest(`session:${project}/${sessionOf(g)}`); }, [ended, project, g.slug]);
  // WHAT CLAUDE ASKED INSTEAD OF STARTING is on this page by itself, and so is the owner's No to it. A notice about
  // it would lie over the two answers for as long as it is read, so it is for whoever has left the page since.
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const shows = (r) => here.current && ['asking', 'no'].includes(r.ghost?.opening?.state);
  const start = async () => {
    setBusy(true);
    try { const r = await fleet.ghostVerb('start', onHost(g, { slug: g.slug })); if (!shows(r)) toast(r.text || t('ghosts.started', { name: g.name }), r.ghost?.opening ? '' : 'good'); onChanged(); }
    catch (e) { said(e); onChanged(); }
    finally { setBusy(false); }
  };
  // ITS ONE CONTROL, beside its state: Stop while it works, and Reopen when its process is gone,
  // which a message cannot wake. Nothing otherwise: the session's row of controls is not drawn for
  // a ghost (session.jsx `simple`), and a square that only stops is the kind of control Pause was.
  // Stop is the ghost's own route (lib/ghosts.mjs stop-turn), so it reaches a ghost on a paired
  // machine as a ghost's Stop; Reopen is the session's, which already crosses for every project.
  // SIGN IN TO CLAUDE: a sheet over the page (claude-signin.jsx), and only for a ghost on this
  // machine, which is the Claude that sheet signs in. Once it is signed in the ghost starts again by
  // itself (lib/ghosts.mjs keep), so there is no Start to press after it.
  const signinHere = status === 'signin' && !g.host_key && !!fleet.openClaudeSignin;
  const ranOut = !!g.signin?.ran, signIn = () => claudeSignin.open({ name: g.name, ran: ranOut });
  const turnAct = async (tool) => {
    if (busy) return;
    if (tool === 'signin') { signIn(); return; }
    setBusy(true);
    try {
      if (tool === 'stop' && !g.linked) await fleet.ghostVerb('stop-turn', onHost(g, { slug: g.slug }));
      else await fleet.act(tool === 'stop' ? 'fleet_interrupt' : tool, { project, session: sessionOf(g) });
      onChanged();
    }
    catch (e) { said(e); }
    finally { setBusy(false); }
  };
  const control = !card ? null
    : signinHere ? ['signin', t(ranOut ? 'claudeSignin.renew' : 'claudeSignin.btn')]
    // Not for a session on another machine: a project's session is not stopped across, and this is one.
    : status === 'working' ? (g.linked && g.host_key ? null : ['stop', t('sess.stopTurn')])
    : status === 'lost' ? ['fleet_reopen', t('sess.reopen')] : null;
  const answer = async (ans) => {
    if (busy) return false;
    setBusy(true);
    if (ans.step === 'color') setTapped(ans.color);
    // The last answer starts its session, which takes seconds. The answer, the closing line and
    // its state are drawn at once, so nothing goes quiet after Send; a refusal puts the question back.
    const last = ans.step === 'role';
    if (last) {
      const role = ans.skip ? '' : String(ans.role || '').trim();
      setAhead({ ...g, role, setup: { ...g.setup, step: 'done', role, begins: true, at: [...g.setup.at, Math.floor(Date.now() / 1000)] } });
      setWaking(Date.now());
    }
    try {
      const r = await fleet.ghostVerb('setup', onHost(g, { slug: g.slug, answer: ans }));
      setAhead(r.ghost);
      if (r.started) setWaking(Date.now());
      else if (r.started === false) { setWaking(0); if (!shows(r)) toast(r.text, r.ghost?.opening ? '' : 'bad'); }   // Claude asks its owner something first: no failure
      onChanged();
      return true;
    } catch (e) {
      if (last) { setAhead(null); setWaking(0); }
      // A 409 is another tab (or a double tap) having answered first, or no memory for its
      // session (lib/ghosts.mjs setup asks before writing): read where it really is.
      said(e);
      onChanged();
      return false;
    } finally { setBusy(false); setTapped(null); }
  };
  // ITS QUESTIONS, answered here the moment the server says so, before the roster's next read.
  const [answers, setAnswers] = useState({});
  const asks = (g.asks || []).map(x => (!x.answered && answers[x.id] ? answers[x.id] : x));
  // One it took back ended no turn, so what it said after is drawn, as it is after a held call.
  const cards = asks.map(x => ({ key: x.id, row: `ask-${x.id}`, at: x.at, goesOn: x.answered?.kind === 'withdrawn', rev: x.answered ? x.answered.kind : '',
    node: <AskCard key={x.id} g={g} x={x} display={display} onAnswered={(a) => { setAnswers(m => ({ ...m, [a.id]: a })); onChanged(); }} /> }));
  // ITS HELD CALLS, the same way: answered here at once, the roster catching up after.
  const [held, setHeld] = useState({});
  for (const h of g.holds || []) {
    const x = !h.state && held[h.id] ? held[h.id] : h;
    cards.push({ key: `hold-${x.id}`, row: `hold-${x.id}`, at: x.at, goesOn: true, rev: x.state ? `${x.state}${x.ran ? '-ran' : ''}` : '',
                 node: <HoldCard key={x.id} g={g} h={x} onAnswered={(a) => { setHeld(m => ({ ...m, [a.id]: a })); onChanged(); }} /> });
  }
  // A SKILL IT LEARNED is one line where it learned it, in the place of no message: the folder's
  // own birth (lib/ghosts.mjs noteSkills), so it sits after the turn that wrote it. An event, not
  // a box, so what the ghost said after writing it is drawn (session.jsx Chat `quiet`).
  for (const s of g.learned || []) {
    const k = `skill-${s.dir}-${s.at}`;
    cards.push({ key: k, at: s.at, event: true, node: <p data-k={k} class="start event muted center">{t('ghosts.event.learned', { name: s.title })}</p> });
  }
  // WHAT IT LEARNED FROM THE OWNER'S CORRECTIONS (lib/ghost-learn.mjs), one card a day and only for a day that
  // changed something. Nothing waits on it: the lessons are in use already, and Undo works on any day.
  const [learnt, setLearnt] = useLessons(g);
  for (const d of learnt?.days || []) {
    cards.push({ key: `learn-${d.id}`, row: `learn-${d.id}`, at: d.at, goesOn: true, rev: d.lines.map(l => l.state).join(),
                 node: <LearnCard key={d.id} g={g} d={d} onAnswered={(v) => { setLearnt(v); onChanged(); }} /> });
  }
  // A RESTART TO LOAD A CHANGE is one line, the same kind, where it was asked for (lib/ghosts.mjs
  // askReload): that it restarts once it is free, then that it is restarting, then that it did,
  // in that one place. So the chat says why the ghost has what it has now, and that nothing of the
  // conversation went with the old session. All three wordings are drawn and one is seen
  // (ghosts.css .ghost-reload), so a state that wraps where the last did not moves no message.
  const what = (why) => why.map(w => t(`ghosts.reload.${w}`)).join(', ');
  // One that only loads what it learned is not said: the day's card has said it, and nobody asked for a restart.
  const said1 = (r) => r.why.some(w => w !== 'lessons');
  const reloads = new Map((g.reloaded || []).map(r => [r.at, 'ghosts.event.reloaded']));
  if (g.reload) reloads.set(g.reload.at, g.reload.now ? 'ghosts.event.reloading' : 'ghosts.event.reloadSoon');
  for (const r of [...(g.reloaded || []), ...(g.reload ? [g.reload] : [])].filter(said1)) {
    const k = `reload-${r.at}`;
    if (cards.some(c => c.key === k)) continue;
    cards.push({ key: k, at: r.at, event: true, node: (
      <p data-k={k} class="start event muted center ghost-reload">
        {RELOAD_LINES.map(w => <span key={w} aria-hidden={w === reloads.get(r.at) ? undefined : 'true'}>{t(w, { what: what(r.why) })}</span>)}</p>) });
  }
  // A WATCH ON A PAGE THE OWNER HAS A STEP IN (lib/ghost-watch.mjs) is one line while it lasts, the same
  // kind, where the ghost began it: it goes on by itself, so nobody is left thinking it waits for a word.
  if (g.watch) {
    const k = `watch-${g.watch.at}`;
    cards.push({ key: k, at: g.watch.at, event: true, node: <p data-k={k} class="start event muted center">{t('ghosts.event.watching')}</p> });
  }
  // The owner's message that carried an answer is the answer the box already shows.
  // So is what it was asked to help with, which is also its first message (lib/ghosts.mjs setup):
  // the question shows it as the answer, in the minute after the introduction ended.
  const sd = g.setup && g.setup.step === 'done' && g.setup.role ? g.setup : null;
  const sdAt = sd ? sd.at.at(-1) || 0 : 0;
  const hideMsg = (m) => m.role === 'user' && (asks.some(x => x.answered && x.said && (m.ts || 0) >= x.at && String(m.text || '').trim() === x.said.trim())
    || (sd && (m.ts || 0) >= sdAt - 5 && (m.ts || 0) <= sdAt + 120 && String(m.text || '').trim() === sd.role.trim()));
  const scope = `${project}/${sessionOf(g)}`;
  return (
    <div class="ghost-chat" data-drop-root style={{ '--hull': `var(--gf-${color})` }}>
      <header class="ghost-head">
        {only ? <MenuBtn /> : <BackLink parent="/ghosts" />}
        <Ship state={shipState(status)} size={36} hull={color} />
        <div class="ghost-head-text">
          {/* No "principal" tag: it is the team's word, and the person talking to a ghost has no use for it. */}
          {/* A ghost on the other machine says which, right after its name. */}
          {/* USE THIS COMPUTER, while it is on: one small mark beside the name, the same size every
              time, so a ghost that asks about nothing never looks like one that asks. */}
          <h2><span class="ghost-name">{g.name}</span>
            {g.host_key ? <small class="muted ghost-on">{g.host}</small> : null}
            {g.linked ? <small class="muted ghost-on">{t('ghosts.link.badge')}</small> : null}
            {notAsked(g) ? <span class="ghost-computer-badge">{t('ghosts.link.notAskedShort')}</span> : null}
            {g.guard?.computer ? <span class="ghost-computer-badge">{t('ghosts.computer.on')}</span> : null}</h2>
          {/* Its state first, then what it is for: the session's own header row, which said the
              state alone (a ghost has no branch, PR or label), is not drawn here (ghosts.css). */}
          <p class="ghost-head-line"><span class={`ghost-st c-${statusColor(status)}`} title={statusHint(status)}>{statusWord(status, g)}</span>
            {control ? <button type="button" class="link-btn ghost-turn" disabled={busy} aria-busy={busy ? 'true' : undefined}
                               aria-haspopup={control[0] === 'signin' ? 'dialog' : undefined} onClick={() => turnAct(control[0])}>{control[1]}</button> : null}
            <span class="ghost-role muted">{g.about || (g.linked ? g.project_name : '')}</span></p>
        </div>
        {/* Nor how often it checks in or how many routines it has: a ghost sets its own, and says so
            in words when it matters. */}
        {/* Its introduction IS its edit while it lasts: a form beside the questions would be two
            places to say the same thing. */}
        {intro ? null : <Btn kind="ghost-edit" icon="gear" onClick={onEdit}><span class="ghost-edit-word">{t('ghosts.edit')}</span></Btn>}
      </header>
      {card ? (
        <SessionView project={project} name={sessionOf(g)} speaker={g.name} simple card={card} answerOn={g.host_key ? g.host : null} embedded keepName onChanged={onChanged} onGone={onChanged}
                     prelude={g.setup ? <IntroLines g={g} scope={scope} /> : null} cards={cards} hideMsg={hideMsg}
                     eventOf={(m, next) => eventOf(m, next, { g, team })}
                     // Opened at an item of the list, once: its address then goes back to the ghost's
                     // own, so a reload or a step back to it finds the chat where it was left.
                     openAt={openAt} onOpened={() => readdress(route(idOf(g)))} />
      ) : g.linked ? <LinkedAway g={g} /> : showIntro ? (
        <GhostIntro g={g} scope={scope} busy={busy} tapped={tapped} onAnswer={answer} />
      ) : (
        // NOT RUNNING, and why: stopped; coming back on its own (lib/ghosts.mjs keep); waiting for
        // memory to come back; or crashed three times, with the last lines its pane showed, which
        // are all there is to go on once its session is gone. The same box and the same button in
        // each, so the page does not jump as one turns into the next.
        <div class={`ghost-stopped${status === 'crashed' ? ' ghost-crashed' : ''}`} aria-live="polite">
          <Ship state={shipState(status === 'stopped' ? 'stopped' : status)} size={64} hull={color} />
          {status === 'crashed' ? (
            <>
              <p><b>{t('ghosts.crashedSay', { name: g.name, n: g.crashed?.n || 3 })}</b></p>
              {g.crashed?.tail?.length ? <pre class="ghost-tail" aria-label={t('ghosts.lastLines')}>{g.crashed.tail.join('\n')}</pre> : null}
              <p class="muted small">{t('ghosts.crashedHint')}</p>
            </>
          ) : status === 'restarting' ? <p>{t('ghosts.restartingSay', { name: g.name })}</p>
            : status === 'reloading' ? <p>{t('ghosts.reloadingSay', { name: g.name })}</p>
            : status === 'signin' ? (
              <>
                <p>{ranOut ? t('claudeSignin.ran') : t('ghosts.signinSay', { name: g.name })}</p>
                <p class="muted small">{signinHere ? t('claudeSignin.hint') : t('ghosts.signinHint')}</p>
              </>
            )
            : status === 'memory' ? (
              <>
                <p>{t('ghosts.memorySay', { name: g.name })}</p>
                {g.waitingFor ? <p class="muted small">{locale() === 'es' ? g.waitingFor.es : g.waitingFor.en}</p> : null}
              </>
            ) : (
              <>
                <p>{t('ghosts.notRunning', { name: g.name })}</p>
                {/* Its owner's own answer to what Claude asks before it starts (lib/ghosts.mjs CLAUDE'S OWN QUESTION). */}
                {g.opening?.state === 'no' && status === 'stopped' ? <p class="muted small">{t('ghosts.saidNo')}</p> : null}
              </>
            )}
          {/* Its one button stays where Start is: Sign in to Claude while that is what it waits for. */}
          {signinHere ? <Btn kind="primary" icon="key" onClick={signIn} aria-haspopup="dialog">{t(ranOut ? 'claudeSignin.renew' : 'claudeSignin.btn')}</Btn>
            : <Btn kind="primary" icon="play" onClick={start} disabled={busy || KEPT[status]?.ship === 'starting'} aria-busy={busy || KEPT[status]?.ship === 'starting' ? 'true' : undefined}>
              {KEPT[status]?.ship === 'starting' ? t('ghosts.restartingBtn') : busy ? t('ghosts.starting') : t('ghosts.start')}</Btn>}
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
  // A QUESTION THAT COMES NEXT ARRIVES as the ghost's answer to the last one would (session.jsx
  // Chat): the rows there when the introduction was opened stand still, and each one after comes in
  // once. Live only: the session's chat draws these same rows at its top, already said.
  const shown = 1 + (step >= 1) + (step >= 2) + (step > 2);
  const first = useRef(null), born = useRef(new Map());
  if (live && first.current == null) first.current = shown;
  const now = Date.now();
  const enter = (i) => {
    if (!live || i < first.current) return null;
    if (!born.current.has(i)) born.current.set(i, now);
    return now - born.current.get(i) < 600 ? 0 : null;
  };
  // AN ANSWERED QUESTION SETTLES where it stands, as the ghost's own do (AskCard useSettle): its
  // box and the way out give way to the answer, and the message eases to its new height rather
  // than snapping shut over the question that arrives under it. One for each that is typed into.
  const settles = [useSettle(step > 0 ? 'said' : 'asking'), null, useSettle(step > 2 ? 'said' : 'asking')];
  // No read-aloud beside the name, as in the rest of a ghost's chat (SessionView `simple`).
  const said = (i, who, text, choices = null) => (
    <Said key={`intro-${i}`} k={`intro-${i}`} who={who} ts={at(i)} text={text} enter={enter(i)} box={settles[i] || null}>
      <Markdown text={text} />
      {choices}
    </Said>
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
  // A question typed into is answered in its own box, as the ghost's own questions are (AskCard):
  // the box, Send beside it, and the way out under it. Answered, the box gives way to the answer.
  rows.push(said(0, s.from, t('ghosts.intro.hi', { name: s.from }), step > 0
    ? <Answered text={s.name ?? keep} />
    : <AnswerBox q={t('ghosts.intro.hi', { name: s.from })} ph={t('ghosts.intro.nameBox')} max={LIMITS.name} live={live} busy={busy}
                 onSend={(name) => onAnswer({ step: 'name', name })} out={keep} onOut={() => onAnswer({ step: 'name', keep: true })} />));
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
    rows.push(said(2, named, t('ghosts.intro.role'), step > 2
      ? (s.role ? <Answered text={s.role} /> : <Answered skipped />)
      : <AnswerBox q={t('ghosts.intro.role')} ph={t('ghosts.ask.ph')} max={LIMITS.role} live={live} busy={busy}
                   onSend={(role) => onAnswer({ step: 'role', role })} out={t('ghosts.intro.skip')} onOut={() => onAnswer({ step: 'role', skip: true })} />));
  }
  // What it was asked to help with is also its first message, so it is at work on it from then on.
  if (step > 2) rows.push(said(3, named, t(introEnd(g))));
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

// A CARD ANSWERED IN PLACE SETTLES THERE: its buttons or its box give way to the answer in the
// same row, and the row goes from its old height to its new one with the answer fading in
// (motion.js settleHeight), rather than every line above it jumping. `state` is what it shows: the
// bubble's height is noted after every draw, and a change of state animates from the last one
// noted. The BUBBLE, not the row: the row's box is invisible, and a row eased while its bubble
// took its new size at once was a border that jumped with empty space easing under it.
function useSettle(state) {
  const box = useRef(null), h = useRef(0), was = useRef(state);
  useLayoutEffect(() => {
    const n = box.current?.querySelector(':scope > .bubble');
    if (n && was.current !== state) settleHeight(n, h.current, n.querySelector('.ghost-ask-done, .ghost-answer, .ghost-hold-done, .ghost-choices, .ghost-ask'));
    was.current = state;
    if (n) h.current = n.offsetHeight;
  });
  return box;
}

// ── A GHOST ASKS ITS OWNER ───────────────────────────────────────────────────────────────────
// What it needs (a link, an account, a key), one thing at a time, as the introduction asked for a
// name and a colour: the ghost's own message, the question, and under it ONE box and Skip. It was
// put there by the ghost itself (fleet-ghost ask, lib/ghosts.mjs ask) and the chat draws it among
// the messages by when it was asked (session.jsx Chat cards), so a new one is the chat's last row.
//   Answered, the box gives way to the answer, in the same place; the message that carried it to
// the ghost is not drawn a second time (GhostChat hideMsg).
//   A KEY'S BOX HIDES WHAT IS TYPED, and what is typed lives in the input and the one request that
// saves it, as in secrets.jsx: never in state, storage, a toast or the chat. The ghost is told the
// name it was saved under and uses it by that name.
//   AN ASK FOR THE BROWSER (fleet-ghost ask --browser, docs/ghosts/browser.md §9) has two answers
// and no box: Show the browser sends its first choice, and the server shows it; where the ghost's
// machine has no display that is the live view, which opens here. Not now is a skip. Both are drawn
// in the owner's language, before and after: the choices on the wire are the server's English.
//   EVERY BUTTON THAT ANSWERS OR SKIPS WAITS until the card has stood still for a moment (ui.jsx useStill),
// as a held call's do. What is typed into the box does not, nor does the Enter that sends it.
function AskCard({ g, x, display = true, onAnswered, enter = null }) {
  const fleet = useFleet();
  const [busy, setBusy] = useState('');                 // '' | 'send' | 'skip' | 'pick'
  // A TAPPED CHOICE IS THE ANSWER AT ONCE: the card settles on it before the server has it, and goes
  // back to its buttons with the reason if the server refuses.
  const [picked, setPicked] = useState(null);
  const view = useBrowserView(g);
  const a = x.answered || (picked ? { kind: 'text', text: picked } : null);
  const browser = !!x.browser && !x.key;
  const choices = x.key || browser ? [] : x.choices || [];
  const box = useSettle(a ? a.kind : '');
  const wait = useStill(a ? null : `ask-${x.id}`, box), notReady = wait.still ? undefined : 'true';
  const showIt = async () => {
    if (busy || a || !wait.take()) return;
    const c = (x.choices || [])[0] || 'Show the browser';
    setPicked(c);
    if (!await answer(false, c, 'pick')) { setPicked(null); return; }
    if (!display) view.open();
  };
  const pick = async (c) => { if (busy || a || !wait.take()) return; setPicked(c); if (!await answer(false, c, 'pick')) setPicked(null); };
  const skip = () => { if (!busy && !a && wait.take()) answer(true); };
  const answer = async (skip, v = '', why = skip ? 'skip' : 'send') => {
    if (busy || x.answered) return false;
    setBusy(why);
    try {
      const r = await fleet.ghostVerb('ask-answer', onHost(g, { slug: g.slug, id: x.id, ...(skip ? { skip: true } : x.key ? { value: v } : { text: v.trim() }) }));
      onAnswered(r.ask);
      return true;
    } catch (e) { toast(e.message || String(e), 'bad'); return false; }
    finally { setBusy(''); }
  };
  const label = x.key ? x.key.label : '';
  return (
    <Said k={`ask-${x.id}`} who={g.name} ts={x.at} enter={enter} box={box}>
      <p class="plain">{x.q}</p>
      {!a && choices.length ? (
        <div class="ghost-choices ghost-picks" role="group" aria-label={x.q}>
          {choices.map(c => <button key={c} type="button" class="btn ghost-choice" disabled={!!busy} aria-disabled={notReady} onClick={() => pick(c)}>{c}</button>)}
        </div>
      ) : null}
      {!a && browser ? (
        <div class="ghost-choices ghost-picks ghost-browser-ask" role="group" aria-label={x.q}>
          <button type="button" class="btn ghost-choice" disabled={!!busy} aria-disabled={notReady} aria-busy={busy === 'pick' ? 'true' : undefined} onClick={showIt}>{t('ghosts.ask.browser.show')}</button>
          <button type="button" class="btn ghost-choice" disabled={!!busy} aria-disabled={notReady} aria-busy={busy === 'skip' ? 'true' : undefined} onClick={skip}>{t('ghosts.ask.browser.later')}</button>
        </div>
      ) : null}
      {a && a.kind === 'withdrawn' ? <Answered withdrawn />
      : browser ? (a ? <Answered text={t(a.kind === 'skip' ? 'ghosts.ask.browser.later' : 'ghosts.ask.browser.show')} /> : null)
      : !a ? (
        <AnswerBox q={x.q} secret={!!x.key} ph={x.key ? t('ghosts.ask.keyPh', { name: label }) : choices.length ? t('ghosts.ask.other') : t('ghosts.ask.ph')}
                   max={x.key ? 16384 : LIMITS.answer} send={t(x.key ? 'ghosts.ask.save' : 'ghosts.ask.send')} busy={busy} onSend={(v) => answer(false, v)}
                   wait={wait} out={choices.length ? null : t('ghosts.intro.skip')} onOut={skip} note={x.key ? t('ghosts.ask.keyNote') : null} />
      ) : a.kind === 'saved' ? (
        <p class="ghost-ask-done"><Icon name="lock" /><span>{t('ghosts.ask.saved', { name: label })}</span></p>
      ) : a.kind === 'skip' ? <Answered skipped /> : <Answered text={a.text} />}
      {view.sheet}
    </Said>
  );
}

// ONE BOX FOR EVERY QUESTION a ghost asks in its chat, its introduction's and its own: the box,
// Send beside it, and under it the low-weight way out (Keep its name, Skip). Enter sends.
//   What is typed lives in the input until the one request that sends it: never in state, so a
// key's box holds the key nowhere else (secrets.jsx). `has` is only whether it holds anything.
//   `wait` (ui.jsx useStill) is the card's, for one that can move under a finger: a press on Send asks it.
// Enter in the box does not: whoever pressed it was typing the answer. A browser reports that Enter as a
// click on Send that no pointer made, with the focus still in the box.
function AnswerBox({ q, ph, max, secret = false, send = t('ghosts.ask.send'), live = true, busy = false, wait = null, onSend, out, onOut, note = null }) {
  const input = useRef(null);
  const [has, setHas] = useState(false);
  const [show, setShow] = useState(false);
  useEffect(() => { const n = input.current; return () => { if (n) n.value = ''; }; }, []);
  const off = !live || !!busy, notReady = !wait || wait.still ? undefined : 'true';
  const pressed = (e) => { if (wait && !(e.detail === 0 && document.activeElement === input.current) && !wait.take()) e.preventDefault(); };
  const go = async () => {
    const v = input.current?.value || '';
    if (off || !v.trim()) { input.current?.focus(); return; }
    setShow(false);
    if (await onSend(secret ? v : v.trim()) !== false && input.current) { input.current.value = ''; setHas(false); }
  };
  return (
    <form class="ghost-ask" onSubmit={(e) => { e.preventDefault(); go(); }} autoComplete="off" aria-busy={busy ? 'true' : undefined}>
      <div class="ghost-ask-row">
        <input ref={input} type={secret && !show ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'} autoCapitalize={secret ? 'none' : 'sentences'}
               spellCheck={!secret} maxLength={max} disabled={off} aria-label={q} placeholder={ph}
               onInput={(e) => setHas(!!e.currentTarget.value.trim())} />
        {secret ? <button type="button" class="link-btn ghost-ask-show" aria-pressed={show ? 'true' : 'false'} disabled={off}
                          onClick={() => setShow(v => !v)}>{t(show ? 'secrets.hide' : 'secrets.show')}</button> : null}
        <Btn kind="primary" type="submit" disabled={!has || off} aria-disabled={notReady} aria-busy={busy === 'send' ? 'true' : undefined} onClick={pressed}>{send}</Btn>
      </div>
      {out || note ? (
        <div class="ghost-choices ghost-ask-acts">
          {out ? <button type="button" class="btn ghost-choice" disabled={off} aria-disabled={notReady} aria-busy={busy === 'skip' ? 'true' : undefined}
                         onClick={() => { if (!off) onOut(); }}>{out}</button> : null}
          {note ? <span class="muted small ghost-ask-note"><Icon name="lock" /> {note}</span> : null}
        </div>
      ) : null}
    </form>
  );
}

// An answer, under its question, in the owner's own words: what they typed or the choice they
// picked, plainly, and not a ticked row that reads like a checklist. A skip says so, quietly, and so
// does a question the ghost took back (lib/ghosts.mjs withdrawAsk), which nobody answered.
function Answered({ text = '', skipped = false, withdrawn = false }) {
  return skipped || withdrawn ? <p class="ghost-ask-done muted"><span>{t(withdrawn ? 'ghosts.ask.withdrawn' : 'ghosts.ask.skipped')}</span></p>
    : <p class="ghost-answer"><span class="ghost-answer-who">{t('sess.you')}</span><span class="ghost-answer-text">{text}</span></p>;
}

// ── ASK ME FIRST, in words ───────────────────────────────────────────────────────────────────
// What a held call would do, as the guard read it (lib/ghost-guard.mjs actOf): never the command
// line, which is the ghost's and may hold what it should not show, but what the call does and
// where. The same reading as lib/ghosts-model.mjs actPlain, which tells the ghost, in the screen's
// own language.
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const where = (a) => `${a.host || ''}${a.path || ''}`;
// A press on the screen (lib/ghost-guard.mjs screenAct), by the name the app shows for it.
const KEY_NAMES = { enter: 'Enter', space: 'Space', delete: 'Delete', escape: 'Esc', tab: 'Tab', backspace: 'Backspace' };
const keyName = (k) => String(k || '').split('+').map(x => KEY_NAMES[x] || (x.length === 1 ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1))).join('+');
//   With what its window shows, when that is why it waits (`sums`, `unread`): the amounts there, or that it could not be read.
function screenWords(a, ghost = '') {
  const said = pressWords(a, ghost);
  if (a.action === 'hands' || !(a.unread || a.sums?.length)) return said;
  const at = a.window || a.process, what = a.action === 'type' && at ? t('ghosts.hold.screen.in', { what: said, where: at }) : said;
  return a.unread ? t('ghosts.hold.screen.unread', { what }) : t('ghosts.hold.screen.sum', { what, sum: `${a.sums.slice(0, 3).join(', ')}${a.sums.length > 3 ? '…' : ''}` });
}
function pressWords(a, ghost) {
  const n = a.name || a.help;
  const what = n ? `“${n}”` : t('ghosts.hold.screen.noName');
  const where = a.window || a.process || '';
  // The person's own mouse and keyboard, asked only when a press could not be made in the
  // background: what they are for is that press, said on its own (the window is said once).
  if (a.action === 'hands') {
    // Keys a field takes as editing (Ctrl+A) keep no `key` of their own: said, not read as typing.
    const keys = a.does === 'type' && !a.key && !a.length && a.keys?.length ? a.keys : null;
    const inner = keys ? t('ghosts.hold.screen.press', { key: keys.map(keyName).join(', '), what })
      : screenWords({ ...a, action: a.does === 'type' ? 'type' : 'click', window: '', process: '' });
    const doing = inner ? inner[0].toLocaleLowerCase(locale()) + inner.slice(1) : inner;
    return t(where ? 'ghosts.hold.screen.hands' : 'ghosts.hold.screen.handsHere', { ghost, where, what: doing });
  }
  if (a.action === 'type' && a.key && a.key !== 'typing') return t('ghosts.hold.screen.press', { key: keyName(a.key), what });
  if (a.action === 'type') return t('ghosts.hold.screen.type', { what });
  return where ? t('ghosts.hold.screen.click', { what, where }) : t('ghosts.hold.screen.clickHere', { what });
}
// A press in the ghost's own browser (lib/ghost-guard.mjs browserAct), on the site it is on: an
// address without its scheme, as lib/ghosts-model.mjs browserPlain says it to the ghost.
const siteOf = (o) => String(o || '').replace(/^https?:\/\//, '');
// Every site a held act names (its page, where its form or write goes, a request's host): drawn by
// the card as one name each (ghost-logins.jsx Site).
const sitesOf = (a) => [siteOf(a.origin), siteOf(a.to), a.form?.host, a.sent?.host, a.host];
function browserWords(a) {
  const site = siteOf(a.origin);
  const what = a.name ? `“${a.name}”` : t('ghosts.hold.browser.noName');
  // What the press does past its own words, as browserPlain tells the ghost: the other site its form
  // goes to, the button Enter in a field presses (`button`: why Enter in "Card" spends money), and
  // the other site a write the page sent after it was going to (`sent`), which the owner's answer
  // lets go. A write to the page's own site is the reason line's "Sends a form", said once.
  const to = (w) => {
    let s = a.to && a.to !== a.origin ? t('ghosts.hold.browser.to', { what: w, site: siteOf(a.to) }) : w;
    if (a.button) s = t('ghosts.hold.browser.button', { what: s, button: `“${a.button}”` });
    if (a.sent?.host && a.sent.host !== site.toLowerCase()) s = t('ghosts.hold.browser.sends', { what: s, site: a.sent.host });
    return s;
  };
  if (a.action === 'open') return t('ghosts.hold.browser.open', { site: siteOf(a.to || a.origin) });
  // A sign-in's first submit (lib/ghost-guard.mjs browserDecide, login): the page and the button, and
  // where it sends, when that is not the page itself (the path the owner's Once keeps).
  if (typeof a.login === 'string') return t(a.login === a.page ? 'ghosts.hold.browser.login' : 'ghosts.hold.browser.loginTo',
    { what: a.action === 'key' && a.button ? `“${a.button}”` : what, page: a.page || '/', path: a.login });
  if (a.action === 'type') return t('ghosts.hold.browser.type', { what, site });
  if (a.action === 'key') return a.name || a.role ? to(t('ghosts.hold.browser.press', { key: keyName(a.key), what, site })) : t('ghosts.hold.browser.pressPage', { key: keyName(a.key), site });
  if (a.action === 'click') return to(t('ghosts.hold.browser.click', { what, site }));
  return t('ghosts.hold.browser.other', { site });
}
function actWords(a, ghost = '') {
  if (!a) return '';
  if (a.kind === 'screen') return screenWords(a, ghost);
  if (a.kind === 'browser') return browserWords(a);
  if (a.kind === 'http') return READS.has(a.method) ? t('ghosts.hold.open', { where: where(a) }) : t('ghosts.hold.send', { method: a.method, where: where(a) });
  if (a.kind === 'file') return t(a.op === 'delete' ? 'ghosts.hold.delete' : 'ghosts.hold.change', { name: baseName(a.path) });
  const mails = mailsWith(a);
  if (mails !== null) return mails ? t('ghosts.hold.emailWith', { app: mails }) : t('ghosts.hold.email');
  if (a.kind === 'program') return t('ghosts.hold.run', { name: a.program });
  if (a.kind === 'tool') { const w = toolWords(a.tool); return w.what ? t('ghosts.hold.use', { app: w.app, what: w.what }) : t('ghosts.hold.useApp', { app: w.app }); }
  if (a.kind === 'ghost') return t('ghosts.hold.ghost', { name: a.ghost });
  if (a.kind === 'sweep' && a.follows) return t('ghosts.hold.sweep.links');
  if (a.kind === 'sweep') return t(`ghosts.hold.sweep.${sweepAt(a.what)}`);
  if (a.kind === 'unknown' && a.cdp) return t('ghosts.hold.cdp');
  if (a.kind === 'unknown' && a.enrol) return t('ghosts.hold.enrol');
  if (a.kind === 'unknown' && a.built) return t('ghosts.hold.built');
  return t('ghosts.hold.unknown', { what: a.what || t('ghosts.hold.aCommand') });
}
// A walk over a folder that holds the browsers' sign-ins (lib/ghost-guard.mjs reachActs sends it as
// `~`, `~/…`, `/` or a folder above the home folder): said as the folder a person knows, never as a
// `~`. The home folder and the whole computer need no name; any other folder is named in the small
// line, where it tells two of them apart. One that follows links (`follows`) is held wherever it is,
// its own folder too, for where a link could lead: said so, since that folder holds nothing of theirs.
const sweepAt = (w = '') => (w === '/' ? 'computer' : !w || w === '~' ? 'home' : w.startsWith('~/') ? 'inHome' : 'aboveHome');
const sweepFolder = (w = '') => (w.startsWith('~/') ? w.slice(2) : w);
function reasonWords(r, rules = [], a = null) {
  if (String(r).startsWith('rule:')) {
    const x = rules.find(k => `rule:${k.id}` === r);
    return x ? t('ghosts.why.rule', { words: x.words }) : t('ghosts.why.aRule');
  }
  if (r === 'sweep' && a?.follows) return t('ghosts.why.sweepLinks', { folder: sweepFolder(a.what) });
  if (r === 'sweep' && a && ['inHome', 'aboveHome'].includes(sweepAt(a.what))) return t('ghosts.why.sweepIn', { folder: sweepFolder(a.what) });
  return t(`ghosts.why.${r}`);
}
// An Always, as the Edit sheet lists it: what it lets the ghost do without asking.
function allowWords(x) {
  if (x.kind === 'screen' && x.hands) return t('ghosts.allow.screenHands', { app: x.process });
  if (x.kind === 'screen') return t('ghosts.allow.screen', { what: `“${x.name}”`, app: x.process });
  if (x.kind === 'browser') return t(`ghosts.allow.browser.${x.action}`, { site: siteOf(x.origin) });
  if (x.kind === 'http') return actWords(x);
  if (x.kind === 'host') return t('ghosts.allow.host', { host: x.host });
  if (x.kind === 'call') return t('ghosts.allow.call', { what: x.label || t('ghosts.hold.aCommand') });
  if (x.kind === 'file') return t('ghosts.hold.change', { name: baseName(x.path) });
  if (x.kind === 'ghost') return t('ghosts.allow.ghost', { name: x.ghost });
  return actWords(x);
}

// A CALL THE GUARD HELD is the ghost asking, in its own chat, in the shape its questions have
// (AskCard): its words, then what it wants to do and why it stopped to ask, then the answers.
// THREE ANSWERS OF EQUAL WEIGHT, because none is the expected one: Allow once runs this call,
// Always lets this exact call through from now on (Edit lists it, and takes it back), Don't tells
// the ghost no. A tapped answer is the card's at once, where the buttons were, and goes back to
// the buttons with the reason if the server refuses it. The hold is kept by the server
// (lib/ghosts.mjs guardCheck), so a reload, another device or the next day finds it asking.
//   TWO, with no Always, when what it holds could reach the browsers' sign-ins (lib/ghost-guard.mjs
// onceOnly: a walk over the folder that holds them or one that follows links, a path built as the
// command runs, a browser's debugging port). One Always would let every later run of the same words
// through; the server refuses to keep one either way. And a sign-in's first submit (login), whose
// Once names its login page: the card asks that question instead of its own. And what pays, which is asked
// about every time.
//   NONE OF THEM IS TAKEN FROM A CARD THAT HAS JUST COME UP OR JUST MOVED (ui.jsx useStill): a line that
// lands under it, or the next held call, put Allow once under a finger that was tapping something else.
const ANSWERS = ['once', 'always', 'no'];
const ONCE_ONLY = new Set(['sweep', 'built', 'cdp', 'login', 'enrol', 'pay', 'money']);
const answersOf = (h) => ((h.acts || []).some(a => (a.reasons || []).some(r => ONCE_ONLY.has(r))) ? ['once', 'no'] : ANSWERS);
function HoldCard({ g, h, onAnswered, enter = null }) {
  const fleet = useFleet();
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState(null);
  const state = h.state || picked;
  const rules = g.guard?.rules || [];
  const answers = answersOf(h);
  const login = h.acts.find(a => typeof a.login === 'string');
  const q = login ? t('ghosts.hold.login.q', { site: siteOf(login.origin) }) : t('ghosts.hold.q');
  const box = useSettle(state || '');
  const wait = useStill(state ? null : `hold-${h.id}`, box);
  const answer = async (k) => {
    if (busy || state || !wait.take()) return;
    setBusy(true); setPicked(k);
    try {
      const r = await fleet.ghostVerb('hold-answer', onHost(g, { slug: g.slug, id: h.id, answer: k }));
      if (r.warning) toast(r.warning, 'bad');
      onAnswered(r.hold);
    } catch (e) { setPicked(null); toast(e.message || String(e), 'bad'); }
    finally { setBusy(false); }
  };
  const done = state === 'once' ? t(h.ran ? 'ghosts.hold.onceRan' : 'ghosts.hold.onceDone')
    : state === 'always' ? t('ghosts.hold.alwaysDone') : t('ghosts.hold.noDone');
  return (
    <Said k={`hold-${h.id}`} who={g.name} ts={h.at} enter={enter} box={box}>
      <p class="plain">{login ? withSites(q, sitesOf(login)) : q}</p>
      <ul class="ghost-hold">
        {h.acts.map((a, i) => (
          <li key={i}>
            <span class="ghost-hold-what">{withSites(actWords(a, g.name), sitesOf(a))}</span>
            {a.reasons?.length ? <span class="ghost-hold-why">{withSites(a.reasons.map(r => reasonWords(r, rules, a)).join(' · '), sitesOf(a))}</span> : null}
          </li>
        ))}
      </ul>
      {!state ? (
        <div class={`ghost-choices ghost-hold-answers${answers.length === 2 ? ' two' : ''}`} role="group" aria-label={q} data-hick="equal">
          {answers.map(k => <button key={k} type="button" class="btn ghost-choice" disabled={busy} aria-disabled={wait.still ? undefined : 'true'} onClick={() => answer(k)}>{t(`ghosts.hold.${k}`)}</button>)}
        </div>
      ) : (
        <p class={`ghost-ask-done ghost-hold-done${state === 'no' ? ' muted' : ''}`}>
          <Icon name={state === 'no' ? 'close' : 'check'} /><span>{done}</span>
        </p>
      )}
    </Said>
  );
}

// ── WHAT IT LEARNED (lib/ghost-learn.mjs) ────────────────────────────────────────────────────
// The answer to a press comes back before the roster is read again, and is drawn until that read says
// something else.
function useLessons(g) {
  const [mine, setMine] = useState(null);
  const now = JSON.stringify(g.lessons ?? null);
  return [mine && mine.over === now ? mine.view : g.lessons, (view) => setMine({ over: now, view })];
}
// Why a lesson is no longer used, in the words of the list and of the card. One the owner had kept says so.
const awayWords = (say, l) => say(l.kept && l.why === 'contradicted' ? 'ghosts.learn.away.kept' : `ghosts.learn.away.${l.why}`);
// ONE DAY'S SUMMARY: each lesson in its own row, with its Keep and Undo beside it, and what was put away with
// Undo alone. IN THE LANGUAGE THE OWNER WRITES IN, which the reading noted, and not the app's: the lessons
// themselves are in it.
function LearnCard({ g, d, onAnswered, enter = null }) {
  const fleet = useFleet();
  const say = (k, v) => translate(normLang(d.lang) || locale(), k, v);
  const [busy, setBusy] = useState('');
  const box = useSettle(d.lines.map(l => l.state).join());
  const wait = useStill(d.lines.some(l => l.state === 'open') ? `learn-${d.id}` : null, box);
  const answer = async (l, act) => {
    if (busy || !wait.take()) return;
    setBusy(l.id);
    try { onAnswered((await fleet.ghostVerb('lesson', onHost(g, { slug: g.slug, id: l.id, do: act }))).lessons); }
    catch (e) { toast(e.message || String(e), 'bad'); }
    finally { setBusy(''); }
  };
  // Open when this card was first drawn. One answered while it is looked at keeps the room of its line and its
  // buttons, unseen, with what was done laid over them: nothing under them moves, and the next lesson can be answered at once (useStill waits after a card
  // that changed its shape). One answered before has no buttons, and no hole where they were.
  const [asked] = useState(() => new Set(d.lines.filter(l => l.state === 'open').map(l => l.id)));
  const lead = d.lines.some(l => l.what === 'learned') ? 'ghosts.learn.lead' : 'ghosts.learn.leadAway';
  return (
    <Said k={`learn-${d.id}`} who={g.name} ts={d.at} enter={enter} box={box}>
      <p class="plain">{say(lead)}</p>
      <ul class="ghost-hold ghost-lessons">
        {d.lines.map(l => {
          const acts = l.what === 'learned' ? ['keep', 'undo'] : ['undo'];
          const done = l.what === 'away' && l.state === 'undone' ? 'back' : l.state;
          return (
            <li key={l.id} class={l.state === 'undone' ? (l.what === 'away' ? '' : 'is-away') : l.what === 'away' || l.state === 'away' ? 'is-away' : ''}>
              <span class="ghost-hold-what">{l.text}</span>
              <div class="ghost-lesson-row">
                {l.state === 'open' || asked.has(l.id) ? <div class={`ghost-lesson-ask${l.state === 'open' ? '' : ' is-gone'}`}>
                  <span class="ghost-hold-why">{l.what === 'learned' ? say('ghosts.learn.new') : awayWords(say, l)}</span>
                  <span class="ghost-lesson-acts">
                    {acts.map(k => <Btn key={k} disabled={l.state !== 'open' || busy === l.id} aria-disabled={wait.still ? undefined : 'true'} aria-label={say(`ghosts.learn.${k}One`, { line: l.text })}
                                        onClick={() => answer(l, k)}>{say(`ghosts.learn.${k}`)}</Btn>)}
                  </span>
                </div> : null}
                {l.state === 'open' ? null : <span class="ghost-hold-why ghost-lesson-end"><Icon name={done === 'kept' || done === 'back' ? 'check' : 'close'} />{say(`ghosts.learn.${done}`)}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {d.setting ? <p class="muted small ghost-lesson-setting">{say('ghosts.learn.setting')}</p> : null}
    </Said>
  );
}
// The same lessons in Edit: the switch, what is in use, and what was put away lately, each with Undo.
function LearnList({ g, onChanged }) {
  const fleet = useFleet();
  const [v, setV] = useLessons(g);
  const [busy, setBusy] = useState('');
  if (!v) return null;
  const ask = async (id, verb, body, word) => {
    if (busy) return;
    setBusy(id);
    try { setV((await fleet.ghostVerb(verb, { slug: g.slug, ...body })).lessons); toast(t(word), 'good'); onChanged?.(); }
    catch (e) { toast(e.message || String(e), 'bad'); }
    finally { setBusy(''); }
  };
  const row = (x, line, word) => (
    <li key={x.id} class={x.why ? 'is-away' : ''}>
      <span class="ghost-routine-line ghost-skill"><span>{x.text}</span><span class="muted small">{line}</span></span>
      {x.log ? <Btn kind="ghost-drop" disabled={busy === x.id} aria-label={t('ghosts.learn.undoOne', { line: x.text })}
                    onClick={() => ask(x.id, 'lesson', { id: x.log, do: 'undo' }, word)}>{t('ghosts.learn.undo')}</Btn> : null}
    </li>
  );
  const day = (x) => t('ghosts.learn.from', { date: dayWords(x.at * 1000) });
  return (
    <div class="ghost-learnt">
      <h3 class="ghost-sub">{t('ghosts.learn.title')}</h3>
      <label class={`ghost-switch-row${v.on ? ' is-on' : ''}`} for="ghost-sw-learn">
        <span class="ghost-switch-text"><span>{t('ghosts.learn.switch')}</span><span class="muted small">{t('ghosts.learn.hint')}</span></span>
        <span class="switch"><input id="ghost-sw-learn" type="checkbox" role="switch" checked={v.on} disabled={busy === 'on'} aria-busy={busy === 'on' ? 'true' : undefined}
                                    onChange={(e) => {
                                      const on = e.currentTarget.checked;
                                      e.currentTarget.checked = v.on;
                                      ask('on', 'learn', { on }, on ? 'ghosts.learn.onDone' : 'ghosts.learn.offDone');
                                    }} /><i /></span>
      </label>
      {v.list.length || v.away.length ? (
        <ul class={`ghost-routines${v.on ? '' : ' is-off'}`}>
          {v.list.map(x => row(x, x.new ? `${t('ghosts.learn.newTag')} · ${day(x)}` : day(x), 'ghosts.learn.undone'))}
          {v.away.map(x => row(x, awayWords(t, x), 'ghosts.learn.back'))}
        </ul>
      ) : <p class="muted ghost-empty">{t('ghosts.learn.empty', { name: g.name })}</p>}
    </div>
  );
}

// Edit: a ghost's name, its colour and what it does, and Remove. A ghost is MADE in its own chat
// (GhostIntro), never here, and anything on a schedule is asked of the ghost in its chat, which
// sets it up itself (its CLAUDE.md says how). Every field is the server's to judge again
// (lib/ghosts-model.mjs), so this only keeps a person from sending what cannot be right: no name,
// or a role emptied that was there (one skipped in the introduction may stay empty).
// THE MODEL, AS THREE PLAIN WORDS: the owner picks how a ghost thinks, not a model id. Each word
// carries its model's name as a muted hint, so the word never hides what it means. What is lit is
// what the ghost runs on now (fleet-serve sessionModels `now`), or the move already asked for.
// ── A GHOST SHARED AS A COPY (Team only: ee/team/server/share.mjs, lib/ghost-bundle.mjs) ──────
// The maker sends a copy from its Edit; the teammate reads what comes before anything is made, and
// says Accept or Decline. A copy is the teammate's own from then on: it never updates, and what the
// maker may still do is take back an Always they gave it, which only makes the copy ask again.
// The apps without a Team server have no `share`, and none of this is drawn there.
const dayWords = (ms) => new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
// What never leaves the maker's space, said the same way on both sheets.
const STAYS = ['chats', 'notes', 'files', 'accounts', 'login', 'log'];
function WhatStays({ title }) {
  return (
    <div class="ghost-share-part">
      <h3 class="ghost-sub">{title}</h3>
      <ul class="ghost-share-stays">{STAYS.map(k => <li key={k} class="muted">{t(`ghosts.share.stays.${k}`)}</li>)}</ul>
    </div>
  );
}
// What goes, from the summary the server built (lib/ghost-bundle.mjs summaryOf): skills by name,
// routines as sentences, every rule and Always in the words the Edit sheet uses for them.
function WhatGoes({ what, title }) {
  const rows = [
    ['skills', what.skills.map(x => ({ k: x.dir, a: x.title, b: x.line }))],
    ['routines', what.routines.map((r, i) => ({ k: i, a: `${describeTrigger(r.trigger)} · ${r.about || routineWords({ prompt: r.prompt })}` }))],
    ['rules', what.rules.map(r => ({ k: r.id, a: t('ghosts.rule.words', { words: r.words }), code: r.says }))],
    ['allows', what.allows.map(x => ({ k: x.id, a: allowWords(x) }))],
  ].filter(([, xs]) => xs.length);
  return (
    <div class="ghost-share-part">
      <h3 class="ghost-sub">{title}</h3>
      <p class="ghost-share-basics">{t('ghosts.share.basics')}</p>
      {rows.map(([k, xs]) => (
        <div key={k} class="ghost-share-group">
          <p class="ghost-share-kind muted small">{t(`ghosts.share.kind.${k}`, { n: xs.length })}</p>
          <ul class="ghost-routines">
            {xs.map(x => (
              <li key={x.k}><span class="ghost-routine-line ghost-skill"><span>{x.a}</span>
                {x.b ? <span class="muted small">{x.b}</span> : null}
                {x.code ? <span class="small ghost-rule-form"><code>{x.code}</code></span> : null}</span></li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

// SHARE A COPY, from the maker's Edit. Who gets it, what goes and what stays, then Send. Below,
// whom this ghost was already sent to, and for a copy that was accepted, each Always it was given,
// with Take back. Everything is read before the sheet draws its body, so nothing arrives under the
// person's eyes and moves what they were reading.
function ShareSheet({ g, onClose }) {
  const fleet = useFleet();
  const share = fleet.share;
  const [read, setRead] = useState(null);         // { people, what | null, why, sent }
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [taking, setTaking] = useState(null);     // { o, x }
  const load = () => Promise.all([
    share.people().then(r => r.people || [], () => []),
    share.look(g.slug).then(r => ({ what: r.what, why: '' }), (e) => ({ what: null, why: refusal(e) })),
    share.offers().then(r => (r.sent || []).filter(o => o.ghost.slug === g.slug), () => []),
  ]).then(([people, look, sent]) => setRead({ people, ...look, sent }));
  useEffect(() => { load(); }, [g.slug]);
  const send = async (e) => {
    e.preventDefault();
    if (!to || busy || !read?.what) return;
    setBusy(true); setErr('');
    try { const r = await share.offer(g.slug, to); toast(r.text, 'good'); onClose(); }
    catch (x) { setErr(refusal(x)); setBusy(false); }
  };
  const state = (o) => (o.state === 'open' ? t('ghosts.share.waiting', { date: dayWords(o.expires) })
    : o.state === 'accepted' ? t('ghosts.share.accepted') : o.state === 'declined' ? t('ghosts.share.declined') : t('ghosts.share.expired'));
  const ask = taking ? (
    <Confirm title={t('ghosts.share.backTitle', { name: taking.o.to.name })} action={t('ghosts.share.backYes')} danger sheet
             body={<><p>{allowWords(taking.x)}</p><p class="muted">{t('ghosts.share.backBody', { ghost: taking.o.copy?.name || g.name, name: taking.o.to.name })}</p></>}
             onYes={async () => {
               try { const r = await share.back(taking.o.id, [taking.x.id]); toast(r.text, 'good'); await load(); }
               catch (x) { toast(refusal(x), 'bad'); }
             }}
             onClose={() => setTaking(null)} />
  ) : null;
  return (
    <Modal sheet wide title={t('ghosts.share.title', { name: g.name })} onClose={onClose} over={ask}>
      <form class="ghost-form ghost-share" onSubmit={send} noValidate>
        <div class="ghost-form-body">
          {!read ? <Skeleton shape="lines" n={6} /> : (<>
            <p class="muted ghost-guard-lead">{t('ghosts.share.lead')}</p>
            <fieldset class="field ghost-share-to">
              <legend><span>{t('ghosts.share.to')}</span></legend>
              {read.people.length ? (
                <ul class="ghost-routines" role="radiogroup" aria-label={t('ghosts.share.to')}>
                  {read.people.map(u => (
                    <li key={u.id}>
                      <label class="ghost-share-person">
                        <input type="radio" name="ghost-share-to" value={u.id} checked={to === u.id} disabled={busy} onChange={() => setTo(u.id)} />
                        <span class="grow">{u.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : <p class="muted ghost-empty">{t('ghosts.share.nobody')}</p>}
            </fieldset>
            {read.what ? <WhatGoes what={read.what} title={t('ghosts.share.goesTitle')} />
              : <p class="err" role="alert">{read.why}</p>}
            <WhatStays title={t('ghosts.share.staysMine')} />
            {read.sent.length ? (
              <div class="ghost-share-part">
                <h3 class="ghost-sub">{t('ghosts.share.sentTitle')}</h3>
                <ul class="ghost-routines">
                  {read.sent.map(o => {
                    const given = o.state === 'accepted' ? o.what.allows.filter(x => !o.back.includes(x.id)) : [];
                    return (
                      <li key={o.id} class="ghost-share-sent">
                        <span class="ghost-routine-line ghost-skill"><span>{o.to.name}</span><span class="muted small">{state(o)}</span></span>
                        {given.length ? (
                          <ul class="ghost-share-given">
                            {given.map(x => (
                              <li key={x.id}>
                                <span class="ghost-routine-line">{allowWords(x)}</span>
                                <Btn kind="ghost-drop" aria-label={t('ghosts.share.backOne', { line: allowWords(x), name: o.to.name })}
                                     onClick={() => setTaking({ o, x })}>{t('ghosts.share.back')}</Btn>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </>)}
        </div>
        <footer>
          {err ? <p class="err grow" role="alert">{err}</p> : <p class="muted grow small">{t('ghosts.share.snapshot')}</p>}
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!to || busy || !read?.what} aria-busy={busy ? 'true' : undefined}>
            {busy ? t('ghosts.share.sending') : t('ghosts.share.send')}
          </Btn>
        </footer>
      </form>
    </Modal>
  );
}

// AN OFFER, opened by the page when it arrives (Ghosts): who sent what, what comes and what does
// not, a name for the copy, then Accept or Decline. Accept waits for the person's Claude as New
// ghost does (the same lock and the same stepper), and a refusal is said in the words the server
// used for it: no Claude, no memory, or an offer that ended.
function OfferSheet({ o, wait, onClose, onDone }) {
  const fleet = useFleet();
  const gate = useGhostGate(fleet);
  const [name, setName] = useState(o.ghost.name);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const notReady = wait.still ? undefined : 'true';
  const act = async (k) => {
    if (busy || !wait.take()) return;
    setBusy(k); setErr('');
    try {
      const r = k === 'accept' ? await fleet.share.accept(o.id, name.trim()) : await fleet.share.decline(o.id);
      toast(r.text, 'good');
      onDone(k === 'accept' ? r.ghost?.slug || null : null);
    } catch (x) {
      setBusy('');
      if (x?.shown) onClose(); else setErr(refusal(x));
    }
  };
  return (
    <Modal sheet wide title={t('ghosts.offer.title', { name: o.from.name, ghost: o.ghost.name })} at={wait.at} onClose={onClose}>
      <form class="ghost-form ghost-share" onSubmit={(e) => { e.preventDefault(); if (!gate.blocked) act('accept'); }} noValidate>
        <div class="ghost-form-body">
          <p class="muted ghost-guard-lead">{t('ghosts.offer.lead', { name: o.from.name, date: dayWords(o.expires) })}</p>
          <label class="field">
            <span>{t('ghosts.offer.name')}</span>
            <input value={name} maxLength={LIMITS.name} autoComplete="off" disabled={!!busy} onInput={(e) => setName(e.currentTarget.value)} />
          </label>
          <WhatGoes what={o.what} title={t('ghosts.offer.comesTitle')} />
          <WhatStays title={t('ghosts.share.staysTitle', { name: o.from.name })} />
        </div>
        <footer>
          {err ? <p class="err grow" role="alert">{err}</p> : <p class="muted grow small">{t('ghosts.offer.snapshot', { name: o.from.name })}</p>}
          <Btn disabled={!!busy} aria-disabled={notReady} aria-busy={busy === 'decline' ? 'true' : undefined} onClick={() => act('decline')}>
            {busy === 'decline' ? t('common.wait') : t('ghosts.offer.decline')}</Btn>
          {gate.blocked
            ? <Btn kind="is-blocked" icon="lock" aria-disabled="true" onClick={() => gate.open('new', null)}>{gate.label}</Btn>
            : <Btn kind="primary" type="submit" disabled={!!busy || !name.trim()} aria-disabled={notReady} aria-busy={busy === 'accept' ? 'true' : undefined}>
                {busy === 'accept' ? t('ghosts.offer.accepting') : t('ghosts.offer.accept')}</Btn>}
        </footer>
      </form>
    </Modal>
  );
}

const TIERS = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']];
const tierOf = (m) => (/haiku|sonnet|opus/.exec(String(m || '').toLowerCase()) || [null])[0];

// How often a check-in runs, in words: "30 minutes", "hour", "2 hours", "day".
const everyText = (m) => (m % 1440 === 0 ? (m === 1440 ? t('ghosts.every.day') : t('ghosts.every.days', { n: m / 1440 }))
  : m % 60 === 0 ? (m === 60 ? t('ghosts.every.hour') : t('ghosts.every.hours', { n: m / 60 })) : t('ghosts.every.min', { n: m }));
const TABS = ['basics', 'guard', 'routines'];

// EDIT, IN THREE TABS. Basics is what the owner sets: name, colour, model, the plain line of what it
// does. Ask me first is what the ghost stops and asks about: four switches, the owner's own rules
// and what they said Always to. Routines reads what the ghost does on its own — each schedule as a
// sentence, its check-in, the skills it taught itself, the keys it was given by name — and lets one
// be removed; nothing is made there, since asking the ghost in the chat is how a schedule is made.
//   ASK ME FIRST IS A TAB OF ITS OWN, not a section of Basics: it is a different task (what the
// ghost may do, not who it is), its two lists grow with use, and under Basics it would push Remove
// below the fold of a phone's sheet and make the one pane that is a form scroll. As a tab it is
// one tap from the gear, and named for what it does.
//   The panes share one grid cell and the sheet is as tall as the tallest, so a tab switch moves
// nothing. Everything in the second and third tabs takes effect when tapped, as a switch does
// everywhere else in the app; Save is for Basics.
// WHY USE THE SCREEN CANNOT BE TURNED ON HERE, by what this machine said (lib/ghost-screen.mjs
// screenState `here`), as the name of its sheet's words. Anything not named is a machine with no
// screen to use: a Linux box that is not WSL, a company container.
const SCREEN_BLOCK = { 'no-powershell': 'noPowershell', 'mac-setup': 'macSetup', 'mac-tools': 'macTools', 'mac-old': 'macOld' };
// A line of words with one command in it, the command set as code so it reads as what to type.
function CodeIn({ text, code }) {
  const [a, b = ''] = String(text).split('{code}');
  return <>{a}<code>{code}</code>{b}</>;
}

// THE MAC'S SETUP (lib/ghosts.mjs screenSetup): its two switches in System Settings → Privacy &
// Security, Accessibility and then Screen & System Audio Recording, each turned on for Ghostfleet
// Screen and for nothing else. Each step says whether it is on, as this Mac says it now, and has its
// own button, which asks this Mac to make the helper if it is not made, to list it under that switch,
// and to open System Settings there. The switch itself is the owner's to turn on, on the Mac.
//   He comes back from System Settings to this sheet, so it reads the Mac again when the page is
// seen again or gets the focus, and slowly while it is open, and a step turns on where it stands.
// Each step's state and its button share one cell, and the sheet's last line its three wordings, so
// a switch landing moves nothing. Both on, the sheet says so, and its Continue is what a tap on the
// switch now does: Use this computer first, or the ask with the passkey.
//   OWNER ONLY, as the route is: this sheet is drawn from this machine's own ghost's Edit, which a
// paired machine's ghost never opens (PeerSettings), and its buttons only where this client can
// ask this machine (fleet.ghostScreenHere), so no other machine is offered this Mac's setup.
const MAC_STEPS = ['accessibility', 'recording'];
const MAC_POLL = 5000;
function MacSetup({ g, st, onState, onContinue, onClose }) {
  const fleet = useFleet();
  const mac = st.mac || {};
  const owner = !!fleet.ghostScreenHere && !!fleet.ghostVerb;
  const [busy, setBusy] = useState('');
  // The help under a step that still reads Off: he pressed its Open, left, came back, and the Mac
  // read after he came back still says Off. The switch itself cannot be read here (the list lives
  // in a database a user program cannot open), so this is the only sign a row he turned on is an
  // old one, from a program made earlier with the same id, which macOS does not count for this one.
  const [stuck, setStuck] = useState([]);
  const opened = useRef(new Set());   // steps whose Open he pressed this time the sheet has been up
  const comeBack = useRef(false);     // he has come back since: the next read is the one that counts
  const wasStale = useRef(false);     // the helper was made from an older source when the sheet saw it
  const said = useRef(onState); said.current = onState;
  useEffect(() => {
    if (!owner) return undefined;
    // A read asked for while one is out is not dropped: it runs again once that one is back. The
    // one out was sent before the owner came back from System Settings, so its answer is the Mac as
    // it was. Dropped, his switch waited for the next slow read, seconds later (a staging run went
    // red on exactly that: the page seen again while a slow read was out).
    let live = true, asking = false, again = false;
    const read = async () => {
      if (document.visibilityState === 'hidden') return;
      if (asking) { again = true; return; }
      asking = true; again = false;
      // Only a read that went out after he came back counts as "still Off after coming back": the
      // slow read every few seconds, sent while he was away in System Settings, must not.
      const back = comeBack.current; comeBack.current = false;
      try {
        const r = await fleet.ghostScreenHere();
        if (live && r && typeof r.here === 'string') {
          said.current({ here: r.here, mac: r.mac || null });
          if (back) setStuck([...opened.current]);
        }
      }
      catch {} finally { asking = false; }
      if (again && live) read();
    };
    const returned = () => { if (opened.current.size) comeBack.current = true; read(); };
    read();
    const every = setInterval(read, MAC_POLL);
    addEventListener('focus', returned); document.addEventListener('visibilitychange', returned);
    return () => { live = false; clearInterval(every); removeEventListener('focus', returned); document.removeEventListener('visibilitychange', returned); };
  }, [owner]);
  const on = (k) => mac[k] === true;
  const both = st.here === 'ok' && on('accessibility') && on('recording');
  const next = MAC_STEPS.find(k => !on(k));
  const open = async (which) => {
    if (busy || !owner) return;
    opened.current.add(which); setStuck(x => x.filter(k => k !== which));   // pressed again: say nothing until he is back again
    setBusy(which);
    try {
      const r = await fleet.ghostVerb('screen-setup', { open: which });
      if (r && typeof r.here === 'string') onState({ here: r.here, mac: r.mac || null });
      toast(t('ghosts.screen.macSetup.opened', { what: t(`ghosts.screen.macSetup.${which}`) }), 'good');
    } catch (x) { toast(x.message || String(x), 'bad'); }
    finally { setBusy(''); }
  };
  if (mac.built === 'stale') wasStale.current = true;
  const last = both ? 'done' : wasStale.current ? 'stale' : mac.built !== 'current' ? 'first' : 'back';
  return (
    <Modal sheet title={t('ghosts.screen.macSetup.title')} onClose={onClose}>
      <div class="modal-body ghost-elsewhere ghost-mac">
        <p>{t('ghosts.screen.macSetup.body', { name: g.name })}</p>
        <ol class="ghost-mac-steps">
          {MAC_STEPS.map((k, i) => (
            <li key={k} class={`ghost-mac-step${on(k) ? ' is-on' : ''}`} data-step={k} data-on={on(k) ? 'true' : 'false'}>
              <span class="ghost-mac-n" aria-hidden="true">{on(k) ? <Icon name="check" /> : i + 1}</span>
              <span class="ghost-mac-text"><span>{t(`ghosts.screen.macSetup.${k}`)}</span><span class="ghost-mac-sub small">
                <span class="muted">{t(`ghosts.screen.macSetup.${k}.what`)}</span>
                <span class="ghost-mac-stuck" data-stuck={stuck.includes(k) && !on(k) ? 'true' : undefined} aria-hidden={!(stuck.includes(k) && !on(k)) || undefined}>{t('ghosts.screen.macSetup.stuck')}</span>
              </span></span>
              <span class="ghost-mac-state">
                <span class="ghost-mac-on" aria-hidden={!on(k) || undefined}>{t('ghosts.screen.macSetup.on')}</span>
                <span class="ghost-mac-off" aria-hidden={on(k) || undefined}>
                  <span class="muted">{t('ghosts.screen.macSetup.off')}</span>
                  {owner ? (
                    <Btn kind={k === next ? 'primary' : ''} disabled={!!busy || on(k)} aria-busy={busy === k ? 'true' : undefined} tabIndex={on(k) ? -1 : undefined}
                         aria-label={t('ghosts.screen.macSetup.openLabel', { what: t(`ghosts.screen.macSetup.${k}`) })} onClick={() => open(k)}>
                      {busy === k ? t(mac.built !== 'current' ? 'ghosts.screen.macSetup.making' : 'ghosts.screen.macSetup.opening') : t('ghosts.screen.macSetup.open')}
                    </Btn>
                  ) : null}
                </span>
              </span>
            </li>
          ))}
        </ol>
        <p class="ghost-mac-last" aria-live="polite">
          {['first', 'stale', 'back', 'done'].map(k => (
            <span key={k} class={`ghost-mac-${k}`} aria-hidden={k !== last || undefined}>
              {k === 'done' ? <><Icon name="check" /><span>{t('ghosts.screen.macSetup.done', { name: g.name })}</span></> : t(`ghosts.screen.macSetup.${k}`)}
            </span>
          ))}
        </p>
      </div>
      <footer>
        {both ? <Btn kind="primary" onClick={onContinue}>{t('ghosts.screen.macSetup.continue')}</Btn>
          : <Btn onClick={onClose}>{t('common.close')}</Btn>}
      </footer>
    </Modal>
  );
}

// `signin` is a sign-in to come back to (Ghosts, back from SMS codes): the form opens on Ask me
// first, with Sign-ins and that sign-in open over it. `kept` is what this form had not saved when
// the sign-in's SMS line left it (unsaved, below): it starts from those, still unsaved.
function GhostForm({ ghost, current, project, team = [], working = false, here, mac = null, browserHere = 'ok', browserInstall = '', space = false, display = true, signin = null, kept = null, onClose, onDone, onChanged }) {
  const fleet = useFleet();
  const g = current || ghost;
  const [name, setName] = useState(kept?.name ?? ghost.name);
  const [color, setColor] = useState(kept?.color ?? ghost.color);
  // The plain line, never the role: the role is the ghost's instructions, with its commands and
  // key names, and a change to the line is told to the ghost by a note (lib/ghosts.mjs edit).
  const [about, setAbout] = useState(kept?.about ?? (ghost.about || ''));
  const [tab, setTab] = useState(signin ? 'guard' : 'basics');
  const [drop, setDrop] = useState(null);
  const [gone, setGone] = useState([]);
  // undefined while it is read, null when it cannot be: the control is drawn either way, disabled
  // until it knows, so the sheet does not grow under the person's eyes.
  const [live, setLive] = useState(undefined);
  const [tier, setTier] = useState(null);
  useEffect(() => {
    let on = true;
    if (!project) { setLive(null); return undefined; }
    fleet.models(project, ghost.slug).then((d) => {
      if (!on) return;
      const now = tierOf(d?.switching?.model || d?.now || d?.model);
      setLive(now); setTier(kept?.tier || now);
    }, () => { if (on) setLive(null); });
    return () => { on = false; };
  }, [project, ghost.slug]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [removing, setRemoving] = useState(false);
  const [sharing, setSharing] = useState(false);
  // A copy someone shared is its holder's to keep, not to pass on (lib/ghosts.mjs shareOut).
  const canShare = !!fleet.share && !g.copiedFrom && !introducing(g);
  const copied = g.copiedFrom || null;
  const ready = name.trim() && !busy;
  const routines = (g.routines || []).filter(r => !r.missing && !gone.includes(r.id));
  const beat = gone.includes('checkin') ? 0 : g.heartbeat;
  const keys = [...new Set((g.asks || []).filter(x => x.key && x.answered?.kind === 'saved').map(x => x.key.label))];
  const skills = (g.skills || []).filter(x => !gone.includes(`skill:${x.dir}`));

  // ── Ask me first: each change is sent when made, shown at once, and put back if refused ──
  const guard = g.guard || { switches: {}, rules: [], allows: [] };
  const [sw, setSw] = useState({});
  const [swBusy, setSwBusy] = useState('');
  // A switch the server now agrees with is the server's again, so another device's change shows.
  useEffect(() => { setSw(m => Object.fromEntries(Object.entries(m).filter(([k, v]) => guard.switches[k] !== v))); }, [JSON.stringify(guard.switches)]);
  const switches = { ...guard.switches, ...sw };
  const flip = async (k, v) => {
    if (swBusy) return;
    setSw(m => ({ ...m, [k]: v })); setSwBusy(k);
    try { await fleet.ghostVerb('guard', { slug: ghost.slug, switches: { [k]: v } }); onChanged?.(); }
    catch (x) { setSw(m => { const n = { ...m }; delete n[k]; return n; }); toast(x.message || String(x), 'bad'); }
    finally { setSwBusy(''); }
  };
  // USE THIS COMPUTER: on only after the confirm sheet says what it hands over (and, away from this
  // machine, a passkey: lib/ghosts.mjs needsPasskey); off at once, since it takes nothing from
  // anyone. The four switches keep their own values under it, so off puts them back as they were.
  const [comp, setComp] = useState(null);
  const [compAsk, setCompAsk] = useState(false);
  // ...and on this computer's own app with no passkey yet, its refusal opens the sheet that makes one
  // (passkey-setup.jsx), whose last button turns the switch on again, for its own passkey.
  const pks = usePasskeySetup();
  const [compBusy, setCompBusy] = useState(false);
  useEffect(() => { setComp(c => (c === !!guard.computer ? null : c)); }, [!!guard.computer]);
  const computer = comp === null ? !!guard.computer : comp;
  const setComputer = async (on) => {
    if (compBusy) return;
    setCompBusy(true); setComp(on);
    try {
      await fleet.ghostVerb('computer', { slug: ghost.slug, on });
      toast(t(on ? 'ghosts.computer.onDone' : 'ghosts.computer.offDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) { setComp(null); if (!pks.take(x, () => setComputer(true))) toast(x.message || String(x), 'bad'); }
    finally { setCompBusy(false); }
  };
  // SKIP PERMISSIONS (lib/ghosts.mjs setSkip): what Use this computer still asks about goes through
  // too. It is only there while that one is on, and goes off with it, so off or shut it is drawn off;
  // shut, its tap says in a sheet what to turn on first. On asks in a sheet of its own, with a passkey.
  const [skp, setSkp] = useState(null);
  const [skpAsk, setSkpAsk] = useState(false);
  const [skpWhy, setSkpWhy] = useState(false);
  const [skpBusy, setSkpBusy] = useState(false);
  useEffect(() => { setSkp(v => (v === !!guard.skip ? null : v)); }, [!!guard.skip]);
  const skip = computer && (skp === null ? !!guard.skip : skp);
  const setSkip = async (on) => {
    if (skpBusy) return;
    setSkpBusy(true); setSkp(on);
    try {
      await fleet.ghostVerb('skip', { slug: ghost.slug, on });
      toast(t(on ? 'ghosts.skip.onDone' : 'ghosts.skip.offDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) { setSkp(null); if (!pks.take(x, () => setSkip(true))) toast(x.message || String(x), 'bad'); }
    finally { setSkpBusy(false); }
  };
  // THE THREE ASKED BEFORE A PRESS on a window (guard.screen), drawn from what the server holds and
  // covered by Skip permissions as the four are by Use this computer. Turning one OFF is what lets
  // more through here, so that way takes the passkey (lib/ghosts.mjs screenLoosened).
  const pressed = guard.screen || {};
  const [ps, setPs] = useState({});
  const [psBusy, setPsBusy] = useState('');
  useEffect(() => { setPs(m => Object.fromEntries(Object.entries(m).filter(([k, v]) => (pressed[k] !== false) !== v))); }, [JSON.stringify(pressed)]);
  const press = (k) => (k in ps ? ps[k] : pressed[k] !== false);
  const flipPress = async (k, v) => {
    if (psBusy) return;
    setPs(m => ({ ...m, [k]: v })); setPsBusy(k);
    try { await fleet.ghostVerb('guard', { slug: ghost.slug, screen: { [k]: v } }); onChanged?.(); }
    catch (x) {
      setPs(m => { const n = { ...m }; delete n[k]; return n; });
      if (!pks.take(x, () => flipPress(k, v))) toast(x.message || String(x), 'bad');
    } finally { setPsBusy(''); }
  };
  // USE THE SCREEN (lib/ghost-screen.mjs, lib/ghosts.mjs setScreen): the ghost's hands on a Windows
  // desktop, or on a Mac's apps through their accessibility. It can be turned on only where that
  // can work, which is this machine's to say (here: 'ok' on a Windows PC from its WSL, or on a Mac
  // whose helper is made and has both of its switches), and only while Use this computer is on,
  // since a ghost that may not run what it likes may not press what it likes either. Where it cannot
  // be, the switch looks shut and still takes a tap, which opens a sheet saying why. On asks first,
  // like Use this computer, with a passkey; off is at once and always open.
  //   A MAC is told by `mac` (the roster's screen_mac), never by `here`: 'ok' is the same word on
  // both, and every Mac word below is chosen by it, so a Linux box that is no Mac and no WSL keeps
  // the Windows sheet and the Windows words. The Mac's own sheet reads the machine again while it is
  // open (MacSetup), and what it read stands in for the roster's answer until the roster's changes.
  const [scrNow, setScrNow] = useState(null);
  useEffect(() => { setScrNow(null); }, [here, JSON.stringify(mac)]);
  const hereNow = scrNow ? scrNow.here : here;
  const macNow = scrNow ? scrNow.mac : mac;
  const onMac = !!macNow;
  const [scr, setScr] = useState(null);
  const [scrAsk, setScrAsk] = useState(false);
  // The block the sheet was opened for, kept while it is open: the Mac's sheet must still say both
  // switches are on once they are, when the block under it has become Use this computer's.
  const [scrWhy, setScrWhy] = useState(null);
  const [scrBusy, setScrBusy] = useState(false);
  useEffect(() => { setScr(c => (c === !!guard.usesScreen ? null : c)); }, [!!guard.usesScreen]);
  const screen = scr === null ? !!guard.usesScreen : scr;
  const scrBlock = hereNow !== 'ok' ? (SCREEN_BLOCK[hereNow] || 'notWindows') : !computer ? 'needsComputer' : null;
  // ON, AND IT CANNOT WORK ON THIS MAC: a switch of the Mac's is off or its helper has to be made
  // again, or this ghost's own helper was refused though both are on (guard.screenRefused, which its
  // tool reported). The sheet's check runs a helper of its own, so on its word alone the switch stood
  // here on, with nothing said, over a ghost whose helper was refused. One line in the hint's place;
  // the hint keeps its room under it, and no line is longer than it on a phone, in either language
  // (which is why none has the ghost's name in it), so the row is as tall either way.
  const macOff = onMac && hereNow !== 'ok' ? (macNow.built !== 'current' ? 'remake' : MAC_STEPS.find(k => macNow[k] !== true) || 'remake') : null;
  const scrWarn = !screen || !onMac ? null
    : macOff === 'remake' ? t('ghosts.screen.warn.remake')
    : macOff ? t('ghosts.screen.warn.off', { what: t(`ghosts.screen.macSetup.${macOff}`) })
    : guard.screenRefused ? t('ghosts.screen.warn.refused') : null;
  // What the tap on a shut switch does, and the Mac sheet's Continue once both switches are on.
  const screenNext = () => { if (scrBlock) setScrWhy(scrBlock); else setScrAsk(true); };
  const setScreen = async (on) => {
    if (scrBusy) return;
    setScrBusy(true); setScr(on);
    try {
      const r = await fleet.ghostVerb('screen', { slug: ghost.slug, on });
      // Running, it restarts on its own chat to load the change (lib/ghosts.mjs askReload); stopped,
      // or where nothing keeps it, it has it when it next starts.
      toast(t(r?.restarting ? (on ? 'ghosts.screen.onRestart' : 'ghosts.screen.offRestart') : on ? 'ghosts.screen.onDone' : 'ghosts.screen.offDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) { setScr(null); if (!pks.take(x, () => setScreen(true))) toast(x.message || String(x), 'bad'); }
    finally { setScrBusy(false); }
  };
  const [words, setWords] = useState(kept?.words ?? '');
  const [added, setAdded] = useState([]);
  const [ruleOn, setRuleOn] = useState([]);
  const [ruleBusy, setRuleBusy] = useState('');
  const rules = [...guard.rules, ...added.filter(r => !guard.rules.some(x => x.id === r.id))]
    .filter(r => !gone.includes(`rule:${r.id}`)).map(r => (ruleOn.includes(r.id) ? { ...r, state: 'on' } : r));
  const allows = guard.allows.filter(x => !gone.includes(`allow:${x.id}`));
  const addRule = async () => {
    const w = words.replace(/\s+/g, ' ').trim();
    if (!w || ruleBusy) return;
    setRuleBusy('add');
    try {
      const r = await fleet.ghostVerb('rule-add', { slug: ghost.slug, words: w });
      if (r.warning) toast(r.warning, 'bad');
      setAdded(x => [...x, r.rule]); setWords(''); onChanged?.();
    } catch (x) { toast(x.message || String(x), 'bad'); }
    finally { setRuleBusy(''); }
  };
  const useRule = async (r) => {
    if (ruleBusy) return;
    setRuleBusy(r.id); setRuleOn(x => [...x, r.id]);
    try { await fleet.ghostVerb('rule-confirm', { slug: ghost.slug, id: r.id }); toast(t('ghosts.rule.onDone'), 'good'); onChanged?.(); }
    catch (x) { setRuleOn(y => y.filter(i => i !== r.id)); toast(x.message || String(x), 'bad'); }
    finally { setRuleBusy(''); }
  };
  // An Always taken back only makes the ghost ask again, so it goes at once, with no confirm.
  const unallow = async (x) => {
    setGone(y => [...y, `allow:${x.id}`]);
    try { await fleet.ghostVerb('allow-remove', { slug: ghost.slug, id: x.id }); toast(t('ghosts.allow.dropDone'), 'good'); onChanged?.(); }
    catch (e) { setGone(y => y.filter(i => i !== `allow:${x.id}`)); toast(e.message || String(e), 'bad'); }
  };
  const tabKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const k = TABS[(TABS.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    setTab(k); e.currentTarget.parentNode.querySelector(`#ghost-tab-${k}`)?.focus();
  };

  const save = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setErr('');
    try {
      const slug = ghost.slug, patch = {};
      if (name.trim() !== ghost.name) patch.name = name.trim();
      if (color !== ghost.color) patch.color = color;
      if (about.trim() !== (ghost.about || '')) patch.about = about.trim();
      if (Object.keys(patch).length) await fleet.ghostVerb('edit', { slug, patch });
      // The same fleet_model the session screen's switch and the CLI use: a ghost at work is moved
      // when its turn ends, so nothing it is doing is cut off, and Save does not wait for that.
      if (tier && live !== undefined && tier !== live) await fleet.act('fleet_model', { project, session: slug, model: tier });
      toast(t('ghosts.saved'), 'good');
      onDone(slug);
    } catch (x) {
      setErr(x.message || String(x));
      setBusy(false);
    }
  };

  // A routine or the check-in goes the way the chat's own commands take it away (routine-remove,
  // heartbeat off), behind a confirm that reads the line back. Gone from the list at once; the
  // screen's next read agrees.
  // A skill goes with its folder, and a rule of the owner's is a guardrail taken away: each asks
  // first too, saying what goes.
  //   EACH ASKS OVER THE FORM, never in its place (Modal `over`): the form drawn in place of a
  // confirm left the screen and came back, sliding down and up again, for a question about one
  // line of it. Now it stays where it is under the question, on the tab it was on.
  // What Save would send and has not, and a rule half typed: what the SMS line holds while it is in
  // Settings, for this form to start from on the way back (`kept`).
  const unsaved = () => {
    const e = {};
    if (name !== ghost.name) e.name = name;
    if (color !== ghost.color) e.color = color;
    if (about !== (ghost.about || '')) e.about = about;
    if (tier && live && tier !== live) e.tier = tier;
    if (words) e.words = words;
    return e;
  };
  const br = useBrowserSetting({ g, here: browserHere, install: browserInstall, space, display, open: signin, hold: unsaved, onChanged });
  let ask = null;
  if (drop) {
    const k = drop.kind;
    const DROP = {
      checkin: ['ghosts.routines.offTitle', 'ghosts.routines.offYes', 'ghosts.routines.offDone', () => fleet.ghostVerb('heartbeat', { slug: ghost.slug, minutes: 0 }), 'checkin'],
      routine: ['ghosts.routines.dropTitle', 'ghosts.routines.dropYes', 'ghosts.routines.dropDone', () => fleet.ghostVerb('routine-remove', { slug: ghost.slug, id: drop.id }), drop.id],
      skill: ['ghosts.skills.dropTitle', 'ghosts.skills.dropYes', 'ghosts.skills.dropDone', () => fleet.ghostVerb('skill-remove', { slug: ghost.slug, dir: drop.id }), `skill:${drop.id}`],
      rule: ['ghosts.rule.dropTitle', 'ghosts.rule.dropYes', 'ghosts.rule.dropDone', () => fleet.ghostVerb('rule-remove', { slug: ghost.slug, id: drop.id }), `rule:${drop.id}`],
    }[k];
    ask = (
      <Confirm title={t(DROP[0])} action={t(DROP[1])} danger sheet
               body={<>{<p>{drop.line}</p>}{drop.note ? <p class="muted">{drop.note}</p> : null}</>}
               onYes={async () => {
                 try {
                   const r = await DROP[3]();
                   setGone((x) => [...x, DROP[4]]);
                   if (r?.warning) toast(r.warning, 'bad');
                   toast(t(DROP[2]), 'good');
                   onChanged?.();
                 } catch (x) { toast(x.message || String(x), 'bad'); }
               }}
               onClose={() => setDrop(null)} />
    );
  }

  // Use this computer asks first, over the form, in the words of what it hands over.
  if (compAsk) {
    ask = (
      <Confirm title={t('ghosts.computer.title', { name: g.name })} action={t('ghosts.computer.yes')} danger sheet
               body={<><p>{t('ghosts.computer.body', { name: g.name })}</p><p>{t('ghosts.computer.trust', { name: g.name })}</p>
                      <p class="muted">{t('ghosts.computer.kept')}</p></>}
               onYes={() => setComputer(true)}
               onClose={() => setCompAsk(false)} />
    );
  }
  // Skip permissions, the same way and keyed for the same reason as the screen's below: what it will
  // no longer ask about, the script nobody can read, and what still asks.
  if (skpAsk) {
    ask = (
      <Confirm key="skip" title={t('ghosts.skip.title', { name: g.name })} action={t('ghosts.skip.yes')} danger sheet
               body={<><p>{t('ghosts.skip.body', { name: g.name })}</p><p>{t('ghosts.skip.scripts')}</p>
                      <p>{t('ghosts.skip.asks')}</p><p class="muted">{t('ghosts.skip.kept')}</p></>}
               onYes={() => setSkip(true)}
               onClose={() => setSkpAsk(false)} />
    );
  }
  if (skpWhy) {
    ask = (
      <Modal key="skip-why" sheet title={t('ghosts.screen.needsComputer.title')} onClose={() => setSkpWhy(false)}>
        <div class="modal-body ghost-elsewhere">
          <p>{t('ghosts.skip.needsComputer')}</p>
          <p class="ghost-elsewhere-do"><b>{t('ghosts.screen.needsComputer.do')}</b></p>
        </div>
        <footer><Btn kind="primary" onClick={() => setSkpWhy(false)}>{t('common.close')}</Btn></footer>
      </Modal>
    );
  }
  // Use the screen asks first the same way, in the words of what it hands over and what still holds.
  // Keyed: a Confirm in the slot Use this computer's just left would be that one, reused, and would
  // open already busy if that one's answer had not come back yet.
  if (scrAsk) {
    ask = (
      <Confirm key="screen" title={t('ghosts.screen.title', { name: g.name })} action={t('ghosts.screen.yes')} danger sheet
               body={<><p>{t(onMac ? 'ghosts.screen.mac.body' : 'ghosts.screen.body', { name: g.name })}</p>
                      <p>{t(onMac ? 'ghosts.screen.mac.holds' : 'ghosts.screen.holds', { name: g.name })}</p>
                      <p class="muted">{t('ghosts.screen.kept')}</p></>}
               onYes={() => setScreen(true)}
               onClose={() => setScrAsk(false)} />
    );
  }
  // ...and where it cannot be turned on, the tap opens why, in a sheet over the form, never a line
  // under the switch that would push the rows below it.
  //   A Mac whose helper is not made, or whose switches are not both on, opens its setup instead: the
  // two switches, each with its own button, read again while the owner is away in System Settings.
  // Keyed, for the reason the screen's Confirm is.
  if (scrWhy === 'macSetup') {
    ask = <MacSetup key="mac-setup" g={g} st={{ here: hereNow, mac: macNow || {} }} onState={setScrNow}
                    onContinue={() => { setScrWhy(null); screenNext(); }} onClose={() => setScrWhy(null)} />;
  } else if (scrWhy) {
    // Use this computer first says what the screen hands over where it runs: on a Mac, its apps
    // through their accessibility, not the person's mouse and keyboard.
    const body = scrWhy === 'needsComputer' && onMac ? 'ghosts.screen.needsComputer.mac' : `ghosts.screen.${scrWhy}.body`;
    ask = (
      <Modal key={`why-${scrWhy}`} sheet title={t(`ghosts.screen.${scrWhy}.title`)} onClose={() => setScrWhy(null)}>
        <div class="modal-body ghost-elsewhere">
          <p>{t(body, { name: g.name, macos: macNow?.macos || '' })}</p>
          <p class="ghost-elsewhere-do"><b>{scrWhy === 'macTools' ? <CodeIn text={t('ghosts.screen.macTools.do')} code="xcode-select --install" />
            : t(`ghosts.screen.${scrWhy}.do`)}</b></p>
        </div>
        <footer><Btn kind="primary" onClick={() => setScrWhy(null)}>{t('common.close')}</Btn></footer>
      </Modal>
    );
  }
  // USE A BROWSER asks, says what to install, opens its view and its sign-ins the same way, over
  // the form (ghost-logins.jsx).
  if (br.ask) ask = br.ask;
  // A passkey for this computer, opened by one of those switches' refusal.
  if (pks.sheet) ask = pks.sheet;
  // Share a copy opens over the form as Remove does, and the form is where it was when it closes.
  if (sharing) ask = <ShareSheet g={g} onClose={() => setSharing(false)} />;

  // Remove asks first, in a modal of its own over the form: it ends the ghost's session.
  if (removing) {
    ask = (
      <Confirm title={t('ghosts.removeTitle', { name: ghost.name })} action={t('ghosts.removeYes')} danger sheet
               body={<p>{t('ghosts.removeBody')}</p>}
               onYes={async () => {
                 try { await fleet.ghostVerb('remove', { slug: ghost.slug }); toast(t('ghosts.removed', { name: ghost.name }), 'good'); onDone(null); fleet.go('/ghosts', { replace: true }); }
                 catch (x) { toast(x.message || String(x), 'bad'); }
               }}
               onClose={() => setRemoving(false)} />
    );
  }

  return (
    <Modal sheet wide title={t('ghosts.form.editTitle', { name: ghost.name })} onClose={onClose} over={ask}>
      <form class="ghost-form" onSubmit={save} noValidate>
        <div class="seg ghost-tabs" role="tablist" aria-label={t('ghosts.form.editTitle', { name: ghost.name })}>
          {TABS.map(k => (
            <button key={k} type="button" role="tab" id={`ghost-tab-${k}`} aria-controls={`ghost-pane-${k}`} aria-selected={tab === k}
                    tabIndex={tab === k ? 0 : -1} class={tab === k ? 'on' : ''} onClick={() => setTab(k)} onKeyDown={tabKey}>{t(`ghosts.tab.${k}`)}</button>
          ))}
        </div>
        <div class="ghost-form-body">
         <div class="ghost-panes">
          <div class="ghost-pane-basics" role="tabpanel" id="ghost-pane-basics" aria-labelledby="ghost-tab-basics" data-off={tab !== 'basics' || undefined} inert={tab !== 'basics' || undefined}>
          {copied ? (
            <p class="ghost-copied muted"><Icon name="clipboard" />
              <span>{t('ghosts.copy.line', { ghost: copied.ghost, name: copied.name, date: dayWords(copied.at * 1000) })}</span></p>
          ) : null}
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

          <fieldset class="field ghost-model">
            <legend><span>{t('ghosts.form.model')}</span></legend>
            <div class="seg ghost-tiers" role="radiogroup" aria-label={t('ghosts.form.model')}>
              {TIERS.map(([k, hint]) => (
                <button key={k} type="button" role="radio" aria-checked={tier === k} class={tier === k ? 'on' : ''}
                        disabled={live === undefined || busy} onClick={() => setTier(k)}>
                  <span>{t(`ghosts.tier.${k}`)}</span><span class="muted small">{hint}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <label class="field">
            <span>{t('ghosts.form.role')}</span>
            <input class="ghost-about" value={about} maxLength={LIMITS.about} autoComplete="off" placeholder={t('ghosts.form.aboutPh')} onInput={(e) => setAbout(e.currentTarget.value)} />
          </label>

          {canShare ? (
            <div class="ghost-share-open">
              <Btn icon="send" aria-haspopup="dialog" onClick={() => setSharing(true)}>{t('ghosts.share.open')}</Btn>
              <span class="muted small">{t('ghosts.share.openHint')}</span>
            </div>
          ) : null}

          <div class="ghost-danger">
            <Btn kind="danger ghost-rm" onClick={() => setRemoving(true)}>{t('ghosts.remove')}</Btn>
          </div>
          </div>

          <div class="ghost-pane-guard" role="tabpanel" id="ghost-pane-guard" aria-labelledby="ghost-tab-guard" data-off={tab !== 'guard' || undefined} inert={tab !== 'guard' || undefined}>
            {/* USE THIS COMPUTER first, apart from the four it covers. Its change opens nothing here:
                turning it on asks in a sheet over the form, and the lines below swap in place. */}
            <label class={`ghost-switch-row ghost-computer${computer ? ' is-on' : ''}`} for="ghost-sw-computer">
              <span class="ghost-switch-text"><span>{t('ghosts.computer')}</span><span class="muted small">{t('ghosts.computer.hint')}</span></span>
              <span class="switch"><input id="ghost-sw-computer" type="checkbox" role="switch" checked={computer} disabled={compBusy}
                                          aria-busy={compBusy ? 'true' : undefined}
                                          onChange={(e) => {
                                            const on = e.currentTarget.checked;
                                            // Not on until the sheet says yes: the switch stays where it was under it.
                                            e.currentTarget.checked = computer;
                                            if (on) setCompAsk(true); else setComputer(false);
                                          }} /><i /></span>
            </label>
            {/* SKIP PERMISSIONS, under the switch it needs and goes off with: a switch of its own, since
                letting a ghost run commands is not letting it press Send. */}
            <label class={`ghost-switch-row ghost-skip${skip ? ' is-on' : ''}${!computer ? ' is-shut' : ''}`} for="ghost-sw-skip">
              <span class="ghost-switch-text"><span>{t('ghosts.skip')}</span><span class="muted small">{t('ghosts.skip.hint')}</span></span>
              <span class="switch"><input id="ghost-sw-skip" type="checkbox" role="switch" checked={skip} disabled={skpBusy}
                                          aria-disabled={!computer ? 'true' : undefined} aria-busy={skpBusy ? 'true' : undefined}
                                          onChange={(e) => {
                                            const on = e.currentTarget.checked;
                                            e.currentTarget.checked = skip;
                                            if (!on) setSkip(false); else if (!computer) setSkpWhy(true); else setSkpAsk(true);
                                          }} /><i /></span>
            </label>
            {/* USE THE SCREEN, under the switch it needs. Shut (it cannot be turned on here or yet),
                it is drawn the same, its switch dimmed, and a tap says why in a sheet. */}
            <label class={`ghost-switch-row ghost-screen${screen ? ' is-on' : ''}${!screen && scrBlock ? ' is-shut' : ''}`} for="ghost-sw-screen">
              <span class="ghost-switch-text"><span>{t('ghosts.screen')}</span>
                <span class="ghost-screen-line small"><span class="muted" aria-hidden={scrWarn ? 'true' : undefined}>{t(onMac ? 'ghosts.screen.mac.hint' : 'ghosts.screen.hint')}</span>
                  {scrWarn ? <span class="ghost-screen-warn">{scrWarn}</span> : null}</span></span>
              <span class="switch"><input id="ghost-sw-screen" type="checkbox" role="switch" checked={screen} disabled={scrBusy}
                                          aria-disabled={!screen && scrBlock ? 'true' : undefined} aria-busy={scrBusy ? 'true' : undefined}
                                          onChange={(e) => {
                                            const on = e.currentTarget.checked;
                                            e.currentTarget.checked = screen;
                                            if (!on) setScreen(false); else screenNext();
                                          }} /><i /></span>
            </label>
            {/* USE A BROWSER, its window while it is on, and the sign-ins it uses there: the ghost's
                own browser, so it does not need Use this computer (docs/ghosts/browser.md §8). */}
            {br.rows}
            {/* Both lines are drawn in one cell and only one is seen, so the cell is as tall as the
                longer at every width and the switches under it never move. */}
            <p class="muted ghost-guard-lead">
              <span aria-hidden={computer || undefined}>{t('ghosts.guard.lead', { name: g.name })}</span>
              <span aria-hidden={!computer || undefined}>{t('ghosts.computer.covered', { name: g.name })}</span>
            </p>
            <ul class={`ghost-switches${computer ? ' is-covered' : ''}`}>
              {GUARD_SWITCHES.map(k => (
                <li key={k}>
                  <label class="ghost-switch-row" for={`ghost-sw-${k}`}>
                    <span class="ghost-switch-text"><span>{t(`ghosts.sw.${k}`)}</span><span class="muted small">{t(`ghosts.sw.${k}.hint`)}</span></span>
                    <span class="switch"><input id={`ghost-sw-${k}`} type="checkbox" role="switch" checked={switches[k] !== false} disabled={!!swBusy || computer}
                                                aria-busy={swBusy === k ? 'true' : undefined} onChange={(e) => flip(k, e.currentTarget.checked)} /><i /></span>
                  </label>
                </li>
              ))}
            </ul>
            {/* The three asked before a press on a window, under the four and drawn the same: always
                there, covered while Skip permissions is on, their two lead lines in one cell too. */}
            <p class="muted ghost-guard-lead ghost-press-lead">
              <span aria-hidden={skip || undefined}>{t('ghosts.press.lead', { name: g.name })}</span>
              <span aria-hidden={!skip || undefined}>{t('ghosts.press.covered', { name: g.name })}</span>
            </p>
            <ul class={`ghost-switches${skip ? ' is-covered' : ''}`}>
              {PRESS_SWITCHES.map(k => (
                <li key={k}>
                  <label class="ghost-switch-row" for={`ghost-sw-${k}`}>
                    <span class="ghost-switch-text"><span>{t(`ghosts.why.${k}`)}</span><span class="muted small">{t(`ghosts.press.${k}.hint`)}</span></span>
                    <span class="switch"><input id={`ghost-sw-${k}`} type="checkbox" role="switch" checked={press(k)} disabled={!!psBusy || skip}
                                                aria-busy={psBusy === k ? 'true' : undefined}
                                                onChange={(e) => {
                                                  const on = e.currentTarget.checked;
                                                  e.currentTarget.checked = press(k);
                                                  flipPress(k, on);
                                                }} /><i /></span>
                  </label>
                </li>
              ))}
            </ul>

            {/* THE OWNER'S OWN RULES, in their words, made exact by the ghost and on only once the
                owner has read the exact form and said Use this rule: the machine enforces that
                form, never the words (lib/ghost-guard.mjs). A rule in each state keeps two lines,
                so the exact form arriving moves nothing. */}
            <div class="ghost-rules">
              <h3 class="ghost-sub">{t('ghosts.rule.title')}</h3>
              {rules.length ? (
                <ul class="ghost-routines">
                  {rules.map(r => (
                    <li key={r.id} class={`ghost-rule is-${r.state}`}>
                      <span class="ghost-routine-line ghost-rule-text">
                        <span>{t('ghosts.rule.words', { words: r.words })}{r.copied ? <span class="muted"> · {t('ghosts.allow.from', { name: copied?.name || r.from })}</span> : null}</span>
                        {r.state === 'asked' || !r.says
                          ? <span class="muted small">{t('ghosts.rule.writing', { name: g.name })}</span>
                          : <span class="small ghost-rule-form"><span class="muted">{t(r.state === 'on' ? 'ghosts.rule.on' : 'ghosts.rule.exact')}</span> <code>{r.says}</code></span>}
                      </span>
                      {r.state === 'proposed' && r.says ? (
                        <Btn kind="ghost-use" disabled={!!ruleBusy} aria-busy={ruleBusy === r.id ? 'true' : undefined} onClick={() => useRule(r)}>{t('ghosts.rule.use')}</Btn>
                      ) : null}
                      <Btn kind="ghost-drop" aria-label={t('ghosts.routines.dropOne', { line: r.words })}
                           onClick={() => setDrop({ kind: 'rule', id: r.id, line: t('ghosts.rule.words', { words: r.words }), note: t('ghosts.rule.dropBody', { name: g.name }) })}>{t('ghosts.routines.drop')}</Btn>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div class="ghost-rule-add">
                <input value={words} maxLength={160} autoComplete="off" aria-label={t('ghosts.rule.add')} placeholder={t('ghosts.rule.ph')}
                       disabled={ruleBusy === 'add'} onInput={(e) => setWords(e.currentTarget.value)}
                       onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRule(); } }} />
                <Btn disabled={!words.trim() || !!ruleBusy} aria-busy={ruleBusy === 'add' ? 'true' : undefined} onClick={addRule}>{t('ghosts.rule.add')}</Btn>
              </div>
            </div>

            <div class="ghost-allows">
              <h3 class="ghost-sub">{t('ghosts.allow.title')}</h3>
              {allows.length ? (
                <ul class="ghost-routines">
                  {allows.map(x => {
                    const line = allowWords(x);
                    // Handed over by the ghost that made this one: said, so the owner knows it is
                    // a copy, and that taking it back here leaves the maker's own alone.
                    // A copy's names the teammate it came from (lib/ghosts.mjs shareIn).
                    const by = x.copied ? copied?.name || x.from : x.from ? (team.find(a => a.slug === x.from)?.name || x.from) : null;
                    return (
                      <li key={x.id}>
                        <span class="ghost-routine-line">{line}{by ? <span class="muted"> · {t('ghosts.allow.from', { name: by })}</span> : null}</span>
                        <Btn kind="ghost-drop" aria-label={t('ghosts.routines.dropOne', { line })} onClick={() => unallow(x)}>{t('ghosts.routines.drop')}</Btn>
                      </li>
                    );
                  })}
                </ul>
              ) : <p class="muted ghost-empty">{t('ghosts.allow.empty', { name: g.name })}</p>}
            </div>
          </div>

          <div class="ghost-pane-routines" role="tabpanel" id="ghost-pane-routines" aria-labelledby="ghost-tab-routines" data-off={tab !== 'routines' || undefined} inert={tab !== 'routines' || undefined}>
            {routines.length || beat ? (
              <ul class="ghost-routines">
                {routines.map((r) => {
                  const line = `${describeTrigger(r.trigger)} · ${routineWords(r, g.name)}`;
                  return (
                    <li key={r.id}>
                      <span class="ghost-routine-line">{line}</span>
                      <Btn kind="ghost-drop" aria-label={t('ghosts.routines.dropOne', { line })} onClick={() => setDrop({ kind: 'routine', id: r.id, line })}>{t('ghosts.routines.drop')}</Btn>
                    </li>
                  );
                })}
                {beat ? (() => {
                  const line = t('ghosts.routines.checkin', { every: everyText(beat) });
                  return (
                    <li key="checkin">
                      <span class="ghost-routine-line">{line}</span>
                      <Btn kind="ghost-drop" aria-label={t('ghosts.routines.offOne', { line })} onClick={() => setDrop({ kind: 'checkin', line })}>{t('ghosts.routines.off')}</Btn>
                    </li>
                  );
                })() : null}
              </ul>
            ) : <p class="muted ghost-routines-empty">{t('ghosts.routines.empty', { name: g.name })}</p>}
            {/* WHAT IT TAUGHT ITSELF: each skill by the name its file gives and the one line of what
                it is for, never a path. Remove deletes its folder (lib/ghosts.mjs removeSkill). */}
            <div class="ghost-skills">
              <h3 class="ghost-sub">{t('ghosts.skills.title')}</h3>
              {skills.length ? (
                <ul class="ghost-routines">
                  {skills.map(x => (
                    <li key={x.dir}>
                      <span class="ghost-routine-line ghost-skill"><span>{x.title}</span>{x.line ? <span class="muted small">{x.line}</span> : null}</span>
                      <Btn kind="ghost-drop" aria-label={t('ghosts.routines.dropOne', { line: x.title })}
                           onClick={() => setDrop({ kind: 'skill', id: x.dir, line: x.title, note: t('ghosts.skills.dropBody', { name: g.name }) })}>{t('ghosts.routines.drop')}</Btn>
                    </li>
                  ))}
                </ul>
              ) : <p class="muted ghost-empty">{t('ghosts.skills.empty', { name: g.name })}</p>}
            </div>
            <LearnList g={g} onChanged={onChanged} />
            {keys.length ? (
              <div class="ghost-keys">
                <h3 class="ghost-sub">{t('ghosts.routines.keys')}</h3>
                <ul>{keys.map(k => <li key={k}>{k}</li>)}</ul>
              </div>
            ) : null}
          </div>
         </div>
        </div>
        <footer>
          {err ? <p class="err grow" role="alert">{err}</p> : (
            <p class="muted grow ghost-model-later" aria-live="polite">
              {working && tier && live !== undefined && tier !== live ? t('ghosts.form.modelLater', { name: ghost.name }) : ''}
            </p>
          )}
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!ready} aria-busy={busy ? 'true' : undefined}>
            {busy ? t('ghosts.form.saving') : t('ghosts.form.save')}
          </Btn>
        </footer>
      </form>
    </Modal>
  );
}
