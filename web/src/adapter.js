// web/src/adapter.js — the phone's side of web/ui/adapter.jsx: the shared screens' fleet, over
// fleet-serve (bin/fleet-serve.mjs), through the client that has always talked to it (web/api.js).
//
// The team app's adapter (ee/team/web/src/adapter.js) speaks to a multi-user server that already
// answers in the shapes the screens draw. fleet-serve answers in its own, older ones, so this file
// is mostly translation, and every translation is here rather than in a screen:
//   - a project: /api/projects's row and rollup, plus its sessions — from /api/digest for this
//     machine's fleets (one read for all of them) and from the grid for a paired host's;
//   - a session: `queue` is what the screens call `queued`;
//   - Activity: the hash-chained audit log, newest first, with the device that did it as `by`;
//   - the assistant: fleet-serve has no router and no task list, so web/src/tasks.js is both;
//   - voice: /api/voice, /api/voice/hear and /api/speak, the sentence audio fetched with the
//     session's bearer token and handed back as a blob URL (an <audio> cannot send a header).
//
// THE PASSKEY IS ASKED FOR HERE, at the moment of a change, for exactly the verbs fleet-serve
// gates on one (TOOLS_ALLOWED `passkey: true`). It is not the enforcement — the server is — it is
// what makes a phone in someone else's hand different from a phone plus its owner.
import * as api from '../api.js';
import * as pk from '../passkey.js';
import * as lc from './listcache.js';
import * as push from './push.js';
import { createTasks } from './tasks.js';
import { t } from '../ui/i18n.js';
import { screenPlace } from '../ui/phone-places.js';
import { adapterExtras } from './adapter-extras.js';
import { makeLead } from './lead.js';

// fleet-serve's TOOLS_ALLOWED entries marked `passkey: true`.
export const PASSKEY = new Set(['fleet_spawn', 'fleet_stop', 'fleet_rename', 'fleet_worktree_remove', 'fleet_project_add']);
// The team server's own verbs for a card's label and its scheduled continue. fleet-serve refuses
// both by name (its NOT_YET table: the grid owns those marker files, and a second writer of them
// would drift), so the session screen does not offer them here (`can`) instead of offering them
// and failing on every tap.
export const NOT_SERVED = new Set(['gfw_label', 'gfw_schedule', 'gfw_unschedule']);

// Which of the two devices passkey.js knows this is, so the words can be whole sentences in
// each language rather than its English noun ("this Mac") spliced into a Spanish one.
export const devKind = () => (/Mac/.test(pk.device().noun) ? 'mac' : 'phone');

// Another machine's project is addressed `<name>@<host key>` (fleet-serve mergeProjects).
export const remote = (project) => /@[^@]+$/.test(String(project || ''));

// A destructive verb's assertion. One prepared ahead of the tap is used when there is one
// (passkey.js freshNow: WebKit keeps the tap's activation only if nothing is awaited first);
// otherwise the ceremony fetches its own challenge. Fixtures with no passkey need none.
function assertFor(purpose) {
  if (api.localTrusted()) return Promise.resolve(null);
  if (!pk.available() || !pk.registered()) {
    if (pk.bypassAllowed()) return Promise.resolve(null);
    return Promise.reject(new Error(t('lock.noPasskey', { why: pk.unavailableReason() || t('lock.enrolHint') })));
  }
  return pk.freshReady() ? pk.freshNow(purpose) : pk.fresh(purpose);
}

// A passkey for an action the server will not take on local trust alone. With none enrolled here
// there is nothing to touch, and the server's refusal says where the action can be done instead.
function passkeyFor(purpose) {
  if (pk.available() && pk.registered()) return pk.freshReady() ? pk.freshNow(purpose) : pk.fresh(purpose);
  if (api.localTrusted() || pk.bypassAllowed()) return Promise.resolve(null);
  return Promise.reject(new Error(t('lock.noPasskey', { why: pk.unavailableReason() || t('lock.enrolHint') })));
}

// Sessions as the shared Board and map draw them: name, status, the time of its last activity,
// and whether it is the lead.
//   ASLEEP AND LOST ARE FLAGS on a card, beside a status that is only what the session last was
// (fleet-grid keeps an asleep card's last status, or `unknown`; ui.jsx statusOf reads the flags
// first), and this is the read a paired machine's boats come from. Taking `status` alone drew an
// asleep session on the other machine as whatever it was when it went to sleep (a ready one as
// just finished, an unknown one in the warning red), never as off, and its tap went to a page
// with nobody on it instead of waking it (board.jsx). The digest says `asleep` itself.
const fromCards = (cards) => {
  const at = Math.floor(Date.now() / 1000);
  return (cards || []).map(c => ({ name: c.name, status: c.lost ? 'lost' : c.asleep ? 'asleep' : c.status,
                                   ts: at - (Number(c.age) || 0), lead: !!c.lead }));
};
function counted(sessions) {
  const counts = { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: 0 };
  for (const s of sessions) {
    counts.total++;
    if (s.status === 'need-you') counts.need_you++;
    else if (s.status in counts) counts[s.status]++;
  }
  return counts;
}

export function phoneAdapter({ lock, go, place }) {
  // Every read and write goes through here, so a session the server let lapse locks the app
  // wherever it was noticed, instead of each screen showing "the server rejected the token".
  //   ONLY IF THE SESSION IS GONE. An AuthError now also stands for a refusal of a token this
  // page no longer holds (api.js refused): a slow read sent before a relock answers after the
  // next unlock, and locking on that would ask for Face ID again. A refusal of the current token
  // has already cleared it by the time this runs, so haveAccess() is what tells the two apart,
  // and lock() is told that it was a refusal: it has nothing left to clear (phone.jsx).
  const guard = (p) => p.catch((e) => { if (e instanceof api.AuthError && !api.haveAccess()) lock({ refused: true }); throw e; });

  // AUTOMATIONS ARE A SWITCH ON THE DAEMON, and a daemon with it off answers their read with a 404
  // (fixture mode answers the same way, api.js). The old client then had no Automations at all; the
  // shared app had a link that opened onto "/api/automations → HTTP 404". So a 404 takes the link
  // and the page away, through offers(), and anything else leaves them. Asked once per adapter (one
  // per unlock), outside the guard: before the unlock there is no token, and a 401 here is no answer.
  //   THE ANSWER IS KEPT ON THE DEVICE, so the next launch starts from it. Asked fresh every time,
  // the link was drawn, the 404 came back, and the link left: every row of the menu under it went
  // up 34 px a moment after the app opened. Now a daemon that had them off last time has no link
  // from the first frame, and one that turns them on gets the link back when this read answers.
  const OFF_KEY = 'gf.off';
  const off = new Set((() => { try { return JSON.parse(localStorage.getItem(OFF_KEY) || '[]'); } catch { return []; } })());
  const keepOff = () => { try { localStorage.setItem(OFF_KEY, JSON.stringify([...off])); } catch {} };
  const noted = (view) => (e) => { if (e?.status === 404) { off.add(view); keepOff(); } throw e; };
  api.getAutomations().then(() => { if (off.delete('automations')) keepOff(); }).catch(noted('automations')).catch(() => {});
  // Ghosts the same way: a daemon (or fixture mode) without /api/ghosts takes the link away.
  api.getGhosts().then(() => { if (off.delete('ghosts')) keepOff(); }).catch(noted('ghosts')).catch(() => {});

  // A paired host's grid is read only for its boats, and it is the most expensive read there is
  // (one fleet-grid run on the other machine, through this one): kept for 15 s.
  const peerGrids = new Map();
  async function peerSessions(name) {
    const hit = peerGrids.get(name);
    if (hit && Date.now() - hit.at < 15000) return hit.sessions;
    let sessions = hit ? hit.sessions : [];
    const g = await within(api.getGrid(name), null);
    if (g) sessions = fromCards(g.cards);
    peerGrids.set(name, { at: Date.now(), sessions });
    return sessions;
  }

  // A read that never answers must not hold the whole list: one stalled grid read (a paired machine
  // that stopped replying, a project whose fleet is wedged) kept `Promise.all` pending for ever, so
  // the sidebar sat on "Loading..." while the rest of the app, which polls its own routes, had loaded.
  // Past the limit the side read is taken as empty and the next poll asks again.
  const SIDE_READ_MS = 8000;
  const within = (p, fallback) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), SIDE_READ_MS);
    Promise.resolve(p).then(v => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(fallback); });
  });

  // Projects, in the shape every shared screen reads, with the machine each one is on.
  async function projects() {
    // ONE READ: the list, with every row's sessions on it (`sessions`), a paired machine's rows
    // included. It used to be the list and this machine's digest, and then a grid read for every
    // row of a paired machine, through this one: 25-30 of them on a launch, in waves of six, and
    // `Promise.all` held the whole list until the last answered. Measured from the unlock to the
    // first list: 1.4 s with fourteen projects on loopback, 1-6 s on the phone.
    //   A row with no list is read the old way: a paired machine too old to send one through its
    // grids, and this machine's own rows through ONE digest read for all of them, as before the
    // lists, never a grid each. A grid each was a burst of reads at exactly the moment the daemon's
    // digest had failed, which is when it is too loaded to take them (chat-lands-check "slow").
    // The list is asked for WITHOUT its rollup, a grid run per fleet on the daemon for a count
    // nothing here reads (api.js getProjects).
    const j = await guard(api.getProjects({ rollup: false, sessions: true }));
    const all = j.projects || [];
    const listed = (p) => Array.isArray(p.session_list);
    const digest = all.some(p => !p.host_key && !listed(p)) ? await within(api.getDigest(), null) : null;
    const local = new Map((digest?.projects || []).map(p => [p.name, p]));
    const pick = (list) => list.map(s => ({ name: s.name, status: s.status, ts: s.ts, lead: !!s.lead }));
    const rows = await Promise.all(all.map(async (p) => {
      const d = !p.host_key && !listed(p) && local.get(p.name);
      const sessions = listed(p) ? pick(p.session_list)
        : d ? pick(d.sessions || [])
        : p.host_key ? await peerSessions(p.name)
        : fromCards((await within(api.getGrid(p.name), { cards: [] })).cards);
      return { name: p.name, path: p.path, profile: p.profile, agent: p.agent || null, model: p.model || null,
               host: p.host || '', host_key: p.host_key || '', sched: p.sched || null, ghosts: !!p.ghosts, counts: counted(sessions), sessions };
    }));
    return { projects: rows, hosts: j.hosts || [] };
  }

  // Jarvis's project on this machine, if it runs one: where a request with no page goes.
  let jarvisAt = 0, jarvis = null, jarvisOff = false;
  const noteJarvis = (j) => { jarvisAt = Date.now(); jarvis = j && j.present !== false && j.project ? j.project : null; return j; };
  async function jarvisProject() {
    if (jarvisOff || Date.now() - jarvisAt < 60000) return jarvis;
    jarvisAt = Date.now();
    try { noteJarvis(await api.getJarvis()); }
    catch (e) { jarvis = null; if (e?.status === 404) jarvisOff = true; }
    return jarvis;
  }

  async function act(tool, args = {}, opts = {}) {
    void opts;
    if (NOT_SERVED.has(tool)) throw new Error(t('phone.notServed'));
    const assertion = PASSKEY.has(tool) ? await assertFor(`${tool} ${args.session || args.name || args.path || ''}`.trim()) : null;
    const r = await guard(api.verb(tool, args, assertion));
    // A session this woke is not asleep on the board when it is gone back to: the other
    // machine's boats are kept for 15 s (peerSessions), and they would say it still was.
    if (tool === 'fleet_wake' && args.project) peerGrids.delete(args.project);
    return r;
  }

  // The lead, started if it is not running: the team server's /api/lead, done from here (lead.js,
  // where the suite runs it against a daemon that refuses the wake).
  const lead = makeLead({
    grid: (project, opts) => guard(api.getGrid(project, '', opts)),
    projects: () => api.getProjects(),
    act,
    wait: (ms) => new Promise(r => setTimeout(r, ms)),
    noLead: (project) => new Error(t('phone.noLead', { project })),
  });

  const tasks = createTasks({
    projects: async () => ((await api.getProjects({ rollup: false })).projects || []).map(p => p.name),
    jarvis: jarvisProject,
    session: (project, name) => api.getSession(project, name),
    grid: (project) => api.getGrid(project),
  }, t);

  // The sentence audio, as URLs an <audio> can play. The last few are kept and the older ones
  // let go, so a long reply does not pin every sentence it ever spoke in memory.
  const urls = [];
  async function speakAudio(id, plan = '') {
    const buf = await guard(api.speakAudio(id, plan));
    const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    urls.push(url);
    while (urls.length > 8) { try { URL.revokeObjectURL(urls.shift()); } catch {} }
    return url;
  }

  const server = () => api.mode() === 'server';

  return {
    secrets: {
      list: () => guard(api.getSecrets()),
      answer: body => guard(api.answerSecret(body)),
      forget: (name, host, store) => guard(api.forgetSecret(name, host, store)),
    },
    // Connected apps (web/ui/connect.jsx): what is registered and who holds a token, and revoke.
    //   IN THE RELAY'S FRAME there is no list to read: the machine refuses these routes, and a phone's
    // QR's below, to anything that comes through a tunnel (docs/relay.md §9). So neither is asked,
    // and the section is one line saying where it is done (`onComputer`, web/ui/views.jsx). A getter,
    // so it is said in the language of the moment it is drawn.
    connect: api.bridged() ? { get onComputer() { return t('connect.onComputer'); } } : {
      list: () => guard(api.connectApps()),
      revoke: (id, host) => guard(api.connectRevoke(id, host)),
      // ON asks for the passkey first, inside the tap that confirmed it (WebKit, assertFor); the
      // server takes nothing less, so here even local trust touches one when one is enrolled. A
      // token on a paired host is flipped through this one, which checks the passkey before it asks.
      approveSignin: async (id, on, host = '') => guard(api.connectApproveSignin(id, on, on ? await passkeyFor(`approve-signin ${id}`) : null, host)),
    },
    // A NEW PASSKEY, TOLD TO THE OTHER DEVICES (web/ui/enrol-notice.jsx). A session is told only of
    // other devices' (fleet-serve). This computer's own app on local trust is asked only when this
    // browser holds a passkey of its own, and is not shown the notice about that one; it answers
    // with that passkey, touched for it inside the tap, since this computer alone answers nothing.
    notices: {
      asks: api.localTrusted(),
      list: async () => {
        const local = api.localTrusted();
        if (local && server() && !pk.registered()) return [];
        const mine = local ? pk.credId().slice(0, 12) : '';
        const j = await guard(api.getNotices());
        return (j.notices || []).filter((n) => !(mine && n.cred === mine));
      },
      prepare: () => (api.localTrusted() && server() && pk.registered() ? pk.prepareFresh() : Promise.resolve()),
      answer: (n, answer) => (api.localTrusted() && server() ? passkeyFor('enrolment notice') : Promise.resolve(null))
        .then((a) => guard(api.answerNotice(n.id, answer, a))),
    },
    // A passkey for this computer's own app (web/ui/passkey-setup.jsx), the sheet an owner's switch
    // opens on local trust with none here (adapter-extras.js ghostVerb). prepare() is the round
    // trips, asked when the sheet opens; make() is create() itself, called inside the tap with
    // nothing awaited before it.
    passkeySetup: {
      able: () => pk.canMake(),
      prepare: () => guard(pk.prepareEnrol(() => api.openDeskEnrol())),
      ready: () => pk.enrolReady(),
      make: () => pk.enrolNow(),
    },
    // The queue, held items, screen reviews, sign-ins, stacks, search and automations: web/ui's
    // members over the same api.js and passkey.js (adapter-extras.js; hasPeople: false keeps the
    // people tabs away). Each call goes through the guard like every other here, so a token the
    // server let lapse locks the app from these pages too.
    ...Object.fromEntries(Object.entries(adapterExtras).map(([k, v]) =>
      [k, typeof v === 'function' ? (...a) => guard(Promise.resolve().then(() => v(...a))
        .catch(k === 'automations' || k === 'ghosts' ? noted(k) : (e) => { throw e; })) : v])),
    projects,
    grid: (project) => guard(api.getGrid(project)),
    // Conditional when web/ui's transcript poll asks (`etag`), and abortable (`signal`): a 304 comes
    // back as { notModified } and the chat keeps what it holds.
    session: async (project, name, before, opts) => {
      const r = await guard(api.getSession(project, name, before, opts || {}));
      return r && r.notModified ? r : { ...r, queued: r.queue || r.queued || [] };
    },
    // The daemon's Retry-After, still running: the transcript's next read waits it out rather than
    // being refused locally on every tick.
    heldFor: api.heldFor,
    // The Claude accounts line at the top of Projects (web/ui/accounts.jsx): fleet-accounts' own
    // figures, read only. The team app has no such member, so it draws nothing there.
    usage: () => guard(api.getUsage()),
    pane: (project, name) => guard(api.getPane(project, name)),
    // A session's Details (web/ui/session.jsx): the last scan of what it left listening, running
    // or booted (lib/ports.mjs). Read once when the sheet opens, never polled. The team app has
    // no such member, so it draws no Details entry.
    ports: (project, name) => guard(api.getPorts(project, name)),
    portsRefresh: (project) => guard(api.refreshPorts(project)),
    portsStop: (project, name, want, kill) => guard(api.stopPorts(project, name, want, kill)),
    // A session's Switch agent sheet (web/ui/switch.jsx): the models each agent offers and what
    // the session runs now, read once when the sheet opens. The switch itself is fleet_model
    // through act. The team app has no such member, so it offers no switch.
    models: (project, name) => guard(api.getModels(project, name)),
    act,
    attach: (project, session, file) => guard(api.attach(project, session, file)),
    attachPerMessage: api.ATTACH_PER_MESSAGE,
    attachMaxMb: api.ATTACH_MAX_BYTES / 1048576,
    lead,
    // The same authorization as chat, including paired projects. Fixtures have no shell.
    canTerm: () => server(),
    termWhy: () => '',
    // THE CALLS JARVIS TRIED THAT A TOOL REFUSED UNTIL THE OWNER SAYS YES (docs/jarvis.md): the old
    // Jarvis screen's list, which the one assistant draws now (assistant.jsx Proposals). The same
    // read tells routing where Jarvis is, so the list adds no second /api/jarvis poll. Switched off,
    // every /api/jarvis* is a 404: no list, and it is not asked again until the next unlock.
    proposals: async () => {
      if (jarvisOff) return [];
      try { const j = noteJarvis(await guard(api.getJarvis())); return (j && j.present !== false && j.pending) || []; }
      catch (e) { if (e?.status === 404) { jarvisOff = true; return []; } throw e; }
    },
    // A yes lets the call run, so it costs a fresh passkey like the verb itself would; a no costs
    // nothing. The ceremony starts before anything is awaited, inside the tap (assertFor).
    answerProposal: async (p, yes) => guard(api.jarvisConfirm(p.id, yes ? 'yes' : 'no', yes ? await assertFor(`jarvis yes ${p.id}`) : null)),
    termOpen: (project, kind, size) => guard(api.termOpen(project, size, null, kind)),
    termSocket: api.termSocket,
    // A ghost's browser, live (web/ui/browser-view.jsx): the terminal's ticket-then-socket, for the
    // owner alone. The socket is not guarded: it is made inside the tap's answer, synchronously.
    ghostViewOpen: (body) => guard(api.ghostViewOpen(body)),
    ghostViewSocket: api.ghostViewSocket,
    go,
    // web/ui's names for its pages first (phone-places.js), then the phone's own, as the team's adapter.
    place: (to) => screenPlace(to) || place?.(to) || null,
    // Every shared page: fleet-serve has them all, but automations only while its switch is on,
    // and ghosts only from a daemon that has the route.
    offers: (view) => !off.has(view),
    can: (verb) => !NOT_SERVED.has(verb),
    activity: async () => {
      const j = await guard(api.getAudit(100));
      return { rows: (j.rows || []).filter(r => !r.unparseable).reverse()
        .map(r => ({ ...r, by: r.client || '', result: r.result === 'ran' ? 'ran' : r.result === 'refused' ? 'refused' : r.result })) };
    },
    // The assistant (web/ui/agent.js).
    ...tasks,
    voice: async () => {
      const j = await api.getVoice();
      // `fix` is the command that sets each half up, and `machine` the computer it is run on —
      // what the "voice is not set up" sheet shows (web/ui/voicesetup.jsx).
      // The fixture hears only when the suite says what it hears (api.js `gf.fixture.hear`).
      return { hear: { ready: (server() || api.fixtureHearing()) && !!j.voice?.ready, why: j.voice?.why || null, fix: j.voice?.fix || null },
               speak: { ready: server() && !!j.speak?.ready, why: j.speak?.why || null, fix: j.speak?.fix || null },
               machine: j.machine || null };
    },
    hear: (wav) => guard(api.hear(wav)),
    speak: (text, voice, opts) => guard(api.speakPlan(text, opts)),
    speakAudio,
    speakStop: (plan) => api.speakStop(plan),
    settings: {
      push: {
        state: () => (api.fixturePush() ? api.fixturePushState() : push.state(t)),
        set: (on) => (api.fixturePush() ? api.fixturePushSet({ on }) : on ? push.enable(t) : push.disable()),
        // "Notify me about workers too" (fleet-serve deviceSends): this device's own answer.
        setWorkers: (on) => (api.fixturePush() ? api.fixturePushSet({ workers: on }) : push.setWorkers(on)),
      },
      // "Connect a phone": for the app on this computer, or a device with a passkey here, which is
      // asked for it again every time (fleet-serve holds the rule). A getter: local trust is the
      // probe's answer, and may not be in yet. passkeyFor is called with nothing awaited before
      // it, so the passkey sheet is still inside the tap that asked.
      //   ON LOCAL TRUST the server opens a window alone only while no passkey is set up here
      // (fleet-serve windowGate); after that it takes one, touched for this, as it takes a phone's.
      // So this computer's app asks for its own passkey when this browser holds one, and with none
      // sends the call bare: the refusal (`why: 'enrolled'`, with the terminal's command) is put
      // into words by the sheet (web/ui/phonepair.jsx), never shown as a bare 428.
      // The Update button (web/ui/update.jsx): only a computer has one to press.
      get update() {
        if (!server()) return null;
        return {
          read: () => guard(api.getUpdate()),
          start: () => guard(api.startUpdate()),
          // An installed app goes on running the client it has until it is closed and opened again
          // (CLAUDE.md, "Deploying a change"); a browser tab needs only a reload.
          installed: () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
          touch: () => matchMedia('(pointer: coarse)').matches,
          reload: () => location.reload(),
        };
      },
      get phonePair() {
        if (api.bridged()) return { onComputer: t('pair.onComputer') };   // `connect`, above
        const local = api.localTrusted();
        const mine = server() && pk.available() && pk.registered();
        if (!local && !mine) return null;
        return {
          passkey: mine,
          prepare: () => (mine ? pk.prepareFresh() : Promise.resolve()),
          open: () => passkeyFor('phone-pair').then((a) => guard(api.openPhonePair(a))),
          status: () => guard(api.phonePairStatus()),
          // The same sheet through the relay (docs/relay.md §3, §6.2): read when the section is
          // drawn, so the tap already knows which code to ask for; each POST under its own
          // purpose, so an assertion made to show the QR cannot join and the other way round.
          relay: {
            state: () => guard(api.relayPairState()),
            // `itself`: join our relay first, on the same tap and the same passkey.
            open: (itself = false) => passkeyFor('relay-pair').then((a) => guard(api.openRelayPair(a, itself))),
            status: () => guard(api.relayPairState()),
            join: (code) => passkeyFor('relay-join').then((a) => guard(api.joinRelay(code, a))),
          },
        };
      },
      hosts: {
        list: async () => ((await guard(api.getProjects({ rollup: false }))).hosts || []),
        unpair: (key) => guard(api.unpairHost(key)),
      },
      device: {
        state: () => {
          if (api.localTrusted()) return { text: t('phone.localAccess') };
          const k = devKind();
          if (!pk.available()) return { text: t('phone.noSensor'), detail: pk.unavailableReason() };
          return pk.registered() ? { text: t(`dev.${k}.has`) } : { text: t(`dev.${k}.none`), detail: t(`dev.${k}.enrol`) };
        },
        actions: () => api.localTrusted() ? [] : [
          { id: 'lock', label: t('phone.lockNow'), run: () => lock() },
          ...(pk.registered() ? [{ id: 'forget', label: t('phone.forget'), kind: 'danger', run: () => { pk.forget(); lc.forget(); lock(); } }] : []),
        ],
      },
      connection: {
        state: () => {
          const r = api.resolution(), pref = api.pref();
          return { text: r.detail || api.modeLabel(), choice: pref.kind, detail: pref.base || '' };
        },
        choices: () => [
          { value: 'auto', label: t('phone.conn.auto') },
          { value: 'fixtures', label: t('phone.conn.fixtures') },
          { value: 'server', label: t('phone.conn.server') },
        ],
        // Pointing the app somewhere else is a new session: the lock comes down, as a cold open's would. It comes down
        // first: what the new place answers, whenever that is, is then taken as a cold open takes it (phone.jsx), and the
        // computer this page is on needs no passkey for having been slow. The session of the place it leaves ends here.
        choose: async (v, url) => {
          if (v === 'server' && !/^https?:\/\//.test(String(url || ''))) return;
          api.clearToken();
          if (v === 'auto') api.useAutoDetect();
          else if (v === 'fixtures') api.useFixtures();
          else api.setBaseUrl(url);
          lock();
          await api.ready().catch(() => {});       // for the line that says where it is talking to; the lock says the rest
        },
      },
      about: () => t('phone.about', { shell: push.shellVersion() || '?', mode: api.modeLabel() }),
    },
    slots: {},
  };
}
