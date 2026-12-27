// The team app's side of web/ui/adapter.jsx: the shared screens' fleet, over this app's server.
// Every call is the server's own, scoped to the signed-in person; the slots are teamSlots(ctx).
import { teamScreenExtras } from './adapter-extras.js';
import { screenPlace } from '../../../../web/ui/phone-places.js';
import { api, ATTACH_PER_MESSAGE } from './api.js';
import { teamSlots } from './slots.jsx';
import { firstRun, ghostGate, CLAUDE_FIRST } from './first-run.jsx';
import { t } from './i18n.js';

// What this app's own route is called on a back button. The shared pages are named by web/ui:
// back.jsx names home, the map, a project or session, Activity and Settings, and phone-places.js
// names the others. That is composed in front of this, as the phone's adapter composes it.
const PLACES = { admin: 'nav.admin' };
const appPlace = (to) => { const k = PLACES[String(to).replace(/^#?\/?/, '').split('/')[0]]; return k ? t(k) : null; };
export const place = (to) => screenPlace(to) || appPlace(to);

// Who may type into a project's terminal: the server's can(user, project, 'prompt')
// (server/access.mjs), read from the account the client already has. An admin, or a member
// whose grant on the project is member or admin. The server decides again on every ticket, and
// a 404 from it hides the tab (web/ui/terminal.jsx), so a grant taken away since sign-in costs
// one refused open, not a tab that keeps failing.
const RANK = { viewer: 1, member: 2, admin: 3 };
export function canTerm(me, project) {
  if (!me || me.disabled) return false;
  if (me.role === 'admin') return true;
  if (me.role !== 'member') return false;
  const g = me.projects && Object.hasOwn(me.projects, project) ? me.projects[project] : null;
  return (RANK[g] || 0) >= RANK.member;
}

// A create or start the server refused because the space has no Claude (server/people.mjs
// claudeFirst, code claude-not-connected) opens the first-run stepper at that step, and the error
// goes on marked `shown`, so the page that asked says nothing more than the stepper does. What ③
// then says follows what was asked: the first ghost, a new one, or one that exists.
export function claudeFirst(fn, verbOf) {
  return async (...a) => {
    try { return await fn(...a); }
    catch (e) {
      if (e?.body?.code === CLAUDE_FIRST) {
        const [verb, body] = verbOf ? a : [];
        firstRun.refused(verb === 'setup' && typeof body?.slug !== 'string' ? (body?.new ? 'new' : 'first') : 'start');
        e.shown = true;
      }
      throw e;
    }
  };
}

// Accept is asked as the stepper's "a new ghost": that is what it makes.
const acceptCopy = claudeFirst((verb, body) => api.shareAccept(body.id, body.name), true);

// Spaces mode (GFW_SPACES=1): every person has a space of their own, and the app is Ghosts in it
// and nothing else. The relay (server/spaces.mjs route()) answers the paths below from the
// signed-in person's space; the Team server's shared-fleet pages (projects, the queue, tasks,
// activity, automations, the assistant) have no fleet behind them here and the server answers
// them 404, so they are not offered either: web/ui hides a page whose member is missing, and
// `fixedMode` means there is no choice of app to make (web/ui/mode.jsx). Hiding is presentation;
// the 404 is the guard. An admin keeps Administration (main.jsx `keep`).
export function spacesAdapter(ctx) {
  return {
    hasPeople: false,
    fixedMode: 'ghosts',
    ghosts: api.ghosts,
    ghostVerb: claudeFirst(api.ghostVerb, true),
    // A ghost's browser is turned on with a passkey its space knows, which a phone paired with it has.
    browserFrom: ctx.app ? 'app' : 'none',
    // New ghost waits for the person's Claude (first-run.jsx; web/ui/ghosts.jsx reads it).
    ghostGate,
    // A ghost shared with a teammate as a copy, through this server (server/share.mjs). Accept
    // makes a ghost, so it waits for the same Claude New ghost does, and opens the same stepper.
    //   Not on a hosted server (GFW_HOSTED): the people there do not know each other, and choosing one
    // would show them all. The server has none of it either.
    share: ctx.hosted ? null : {
      people: api.sharePeople,
      offers: api.shareOffers,
      look: api.shareLook,
      offer: api.shareOffer,
      accept: (id, name) => acceptCopy('setup', { new: true, id, name }),
      decline: api.shareDecline,
      back: api.shareBack,
    },
    grid: api.grid,
    session: api.session,
    pane: api.pane,
    act: claudeFirst(api.act, false),
    attach: api.attach,
    attachPerMessage: ATTACH_PER_MESSAGE,
    // A space is one person's: whoever is signed in may answer in it.
    canAnswer: () => true,
    // What a ghost can be switched to: the space's own fleet-serve /api/models, through the relay.
    models: api.models,
    signIn: ctx.signIn,
    go: ctx.go,
    place,
    saveLang: api.setLang,
    settings: {
      connection: { state: () => ({ text: ctx.mode === 'demo' ? t('settings.demo') : t('settings.real') }) },
    },
    slots: teamSlots(ctx),
  };
}

export function teamAdapter(ctx) {
  if (ctx.spaces) return spacesAdapter(ctx);
  return {
    ...teamScreenExtras(ctx),
    hasPeople: true,
    automations: async () => ({ ...await api.automations(), capabilities:{actions:['send','spawn','pause','resume','wake','interrupt','reopen','stop','check','notify','wait','summary'],events:['finished','need-you','started','limit','lost'],states:['need-you','working','ready','idle','parked','limit','interrupted','asleep','lost']} }),
    saveAutomation: api.saveAutomation,
    deleteAutomation: api.deleteAutomation,
    runAutomation: api.runAutomation,
    automationAI: api.automationAI,
    grid: api.grid,
    session: api.session,
    pane: api.pane,
    act: api.act,
    attach: api.attach,
    attachPerMessage: ATTACH_PER_MESSAGE,
    lead: api.lead,
    presence: api.presence,
    canTerm: (project) => canTerm(ctx.me, project),
    canAnswer: (project) => canTerm(ctx.me, project),
    termOpen: api.termOpen,
    termSocket: api.termSocket,
    termAccount: () => api.health().then(r => r.user || null),
    signIn: ctx.signIn,
    changePassword: ctx.changePassword,
    go: ctx.go,
    place,
    // Every shared page: the team server serves the queue, held items, screen reviews and sign-ins
    // too (server/screen-routes.mjs), so nothing is hidden and `offers` is left out.
    // An assignment's row names the new owner, which only this app can put a name to.
    activity: () => api.activity().then(r => ({ ...r, rows: (r.rows || []).map(x => (x.args?.owner !== undefined
      ? { ...x, detail: ctx.usersById[x.args.owner]?.name || t('activity.nobody') } : x)) })),
    saveLang: api.setLang,
    // Which app this person uses (web/ui/mode.jsx), on their account; and whose it is, since several
    // people may sign in on one browser, and what one of them saw last is nothing to the next.
    uiMode: api.uiMode,
    setUiMode: api.setUiMode,
    uiModeFor: () => `${location.origin} ${ctx.me.id}`,
    // Ghosts are an admin's (server/index.mjs): anyone else has no such page, and no choice of it.
    // Ghosts run on the server's own machine, so only a real server's admin has them (the server's
    // /api/ghosts is 404 for anyone else); without them there is no app to choose (web/ui/mode.jsx).
    ...(ctx.admin && ctx.mode === 'real' ? { ghosts: api.ghosts, ghostVerb: api.ghostVerb } : {}),
    // The assistant (web/ui/agent.js): the dispatcher and the list of what was asked are this
    // server's (server/router.mjs, server/tasks.mjs), and so is the voice.
    route: api.route,
    tasks: api.tasks,
    taskSent: api.taskSent,
    taskPlace: api.taskPlace,
    taskDone: api.taskDone,
    assign: api.assign,
    voice: api.voice,
    hear: api.hear,
    speak: api.speak,
    speakStop: api.speakStop,
    speakAudio: (id) => `/api/speak/${encodeURIComponent(id)}`,
    voices: api.voices,
    // Only an admin installs or deletes a voice; the server answers anyone else with 404.
    ...(ctx.admin ? { installVoice: api.installVoice, deleteVoice: api.deleteVoice } : {}),
    // The speech detector ships with this app (scripts/copy-vad.mjs puts its files beside it).
    vad: () => import('@ricky0123/vad-web'),
    settings: {
      connection: {
        state: () => ({ text: ctx.mode === 'demo' ? t('settings.demo') : t('settings.real') }),
        ...(ctx.mode === 'demo' && ctx.admin ? { reset: api.resetDemo } : {}),
      },
    },
    slots: teamSlots(ctx),
  };
}
