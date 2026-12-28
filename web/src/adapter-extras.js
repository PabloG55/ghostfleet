// The phone's additional shared-screen members. Spread into its main adapter.
// Existing api.js owns tokens, paired-host routing and request auditing; sign-in calls
// deliberately use its dedicated, unrecorded path instead of verb().
import * as api from '../api.js';
import * as passkey from '../passkey.js';
import { t } from '../ui/i18n.js';
import { lang as appLang } from '../ui/i18n.js';
import { langIsChoice } from '../ui/lang.js';
import { mergeStatus } from '../../lib/status-rows.mjs';
import { ACTIONS, EVENTS, STATES, needsPasskey } from '../../lib/automations-model.mjs';
// THE APP'S LANGUAGE, told to the ghosts (lib/ghosts.mjs setLang): when the owner changes it in
// Settings, and each time the roster is read, for an owner who chose it before this existed.
// It is only ever sent when it differs from what this page last sent; a refusal is swallowed, since
// the screen works without it: the ghosts answer in what the owner types, and use this only before that.
// What it sends says whether the language is the person's own choice or only the page's guess (the
// browser's, or the page around a relay frame's), which the server never lets replace a choice.
let toldLang = null;
function tellLang(l) {
  const v = l || appLang(), guess = l ? false : !langIsChoice(), key = `${v} ${guess}`;
  if (key === toldLang) return Promise.resolve();
  toldLang = key;
  return api.ghostVerb('lang', guess ? { lang: v, guess: true } : { lang: v }).catch(() => { toldLang = null; });
}
async function assertion(purpose) {
  if (api.localTrusted()) return null;
  if (!passkey.available() || !passkey.registered()) {
    if (passkey.bypassAllowed()) return null;
    throw new Error('Register a passkey before continuing');
  }
  return passkey.fresh(purpose);
}
// The owner's switches that hand a ghost more than a session: Use this computer, Use the screen,
// Use a browser and this Mac's Messages, each turned ON. The server takes a passkey touched for it
// now and never local trust (lib/ghosts.mjs PASSKEY_ON), so this asks this browser's passkey at
// the desk too (adapter.js passkeyFor's shape). With none here, away from this computer, it says
// where it can be done rather than sending a call the server can only refuse.
//   THIS COMPUTER'S OWN APP WITH NO PASSKEY sends the call bare, and the server's 428 comes back as
// `needs: 'passkey-setup'`: the screen opens the sheet that makes one (web/ui/passkey-setup.jsx),
// and the switch is asked again after it, for its own passkey. The 428 is the server's word, not a
// guess from here: a server that took local trust for these would simply turn the switch on.
const SWITCHES = new Set(['computer', 'skip', 'screen', 'browser', 'sms-mac']);
// Skip permissions is one of them, and so is turning OFF one of the three switches that ask before a
// press on the screen: that is the way round in which those let more through.
const letsMore = (verb, body) => (SWITCHES.has(verb) && body?.on === true)
  || (verb === 'guard' && Object.values(body?.screen || {}).includes(false));
const deskWithNone = () => api.localTrusted() && !passkey.registered() && !passkey.bypassAllowed();
function switchPasskey(purpose) {
  if (passkey.available() && passkey.registered()) return passkey.freshReady() ? passkey.freshNow(purpose) : passkey.fresh(purpose);
  if (passkey.bypassAllowed()) return Promise.resolve(null);
  return Promise.reject(new Error(t('lock.noPasskey', { why: passkey.unavailableReason() || t('lock.enrolHint') })));
}
async function switchBare(verb, body) {
  try { return await api.ghostVerb(verb, body, null); }
  catch (e) {
    if (e && e.status === 428 && (e.json && e.json.needs) === 'passkey')
      throw Object.assign(new Error(t('ghosts.switchNoPasskey')), { needs: 'passkey-setup', verb });
    throw e;
  }
}
const toPhone = value => JSON.parse(JSON.stringify(value).replace(/\{proyecto\}/g, '{project}').replace(/\{sesion\}/g, '{session}').replace(/\{fecha\}/g, '{date}').replace(/\{hora\}/g, '{time}'));
const toShared = value => JSON.parse(JSON.stringify(value).replace(/\{project\}/g, '{proyecto}').replace(/\{session\}/g, '{sesion}').replace(/\{date\}/g, '{fecha}').replace(/\{time\}/g, '{hora}'));
let automations = [];
export const adapterExtras = {
  hasPeople: false,
  screenProjects: api.getProjects,
  waiting: api.getWaiting,
  // Status (web/ui/status.jsx). The demo's rows are put in order and added up by the server's own rule,
  // here because api.js is served as written and reaches nothing outside web/.
  async projectStatus() {
    const j = await api.getStatus();
    return j && j.demo ? mergeStatus(j.demo.local, j.demo.answers, j.demo.self) : j;
  },
  // since-you-left (web/ui/since.jsx): the card for an absence, or null
  since: api.getSince,
  watches: api.getWatches,
  watchPr: api.watchPr,
  // permission dialogs waiting on the owner (web/ui/asks.jsx): [{ project, session, since, prompt }]
  asks: api.getAsks,
  reviews: api.getShots,
  review: api.getShotsRun,
  saveReview: api.postShotsVerdict,
  pendingSignIns: api.getLogins,
  startAccountLogin: api.startAccountLogin,
  async finishLogin(project, id, callback) {
    try { const r = await api.finishLogin(project, id, callback, await assertion('finish login')); return { ok:r.ok === true }; }
    finally { callback = ''; }
  },
  async finishAccountLogin(project, id, code) {
    try { const r = await api.finishAccountLogin(project, id, code, await assertion('finish login')); return { ok:r.ok === true }; }
    finally { code = ''; }
  },
  async automations() {
    const j = await api.getAutomations();
    automations = j.automations || [];
    return { ...j, automations: automations.map(a => ({ ...toShared(a), scope:'personal', mine:true, editable:true })), capabilities:{ scopes:['personal'], actions:Object.keys(ACTIONS), events:Object.keys(EVENTS), states:STATES } };
  },
  async saveAutomation(value) {
    const a = toPhone(value);
    return api.saveAutomation(a, needsPasskey(a) ? await assertion('save automation') : null);
  },
  deleteAutomation: api.deleteAutomation,
  async runAutomation(id) {
    const a = automations.find(a => a.id === id);
    return api.runAutomation(id, a && needsPasskey(a) ? await assertion('run automation') : null);
  },
  async automationAI(messages, draft) {
    const r = await api.automationDraft(messages, draft ? toPhone(draft) : null);
    return { ...r, automation:r.automation ? toShared(r.automation) : null };
  },
  automationsSeen: api.automationsSeen,
  // Ghosts (web/ui/ghosts.jsx). Making or removing one starts or stops a session on this machine, as
  // does the last answer of a ghost's introduction (setup, step role), and turning on Use this
  // computer hands a ghost the whole account, Use the screen the mouse and keyboard
  // (lib/ghosts.mjs needsPasskey), Use a browser a browser that signs in with the owner's sign-ins,
  // and reading a Mac's Messages every code texted to it (docs/ghosts/browser.md §9),
  // so those ask for the passkey first, inside the tap, before anything is awaited.
  uiMode: api.getUiMode,
  setUiMode: api.setUiMode,
  // Whose choice it is, for what this browser remembers of it: the machine this page talks to.
  uiModeFor: () => (api.mode() === 'server' ? api.baseUrl() : ''),
  ghosts: () => { tellLang(); return api.getGhosts(); },
  ghostSessions: api.getGhostSessions,
  saveLang: (l) => tellLang(l),
  // Claude on this machine (web/ui/claude-signin.jsx): its finish is finishAccountLogin above, so
  // the sheet's code meets the same fresh passkey every account sign-in does.
  claudeAccount: api.getClaudeAccount,
  openClaudeSignin: async ({ again = false, ...o } = {}) => api.openClaudeSignin(again ? { ...o, again, assertion: await assertion('signin ghost') } : o),
  // The Mac's setup sheet re-reads this machine's screen while the owner is in System Settings.
  ghostScreenHere: api.getGhostScreenHere,
  async ghostVerb(verb, body) {
    if (letsMore(verb, body))
      return deskWithNone() ? switchBare(verb, body) : api.ghostVerb(verb, body, await switchPasskey(`${verb} ghost`));
    // A key for the door texts come in by, made by this computer's own app: once a passkey is set up
    // the server takes one touched for 'sms-token' (fleet-serve gateWindow), the switches' way. A
    // session's request sends none (its sign-in was a passkey), so the phone's flow is as it was.
    if (verb === 'sms-token' && api.localTrusted())
      return deskWithNone() ? switchBare(verb, body) : api.ghostVerb(verb, body, await switchPasskey('sms-token'));
    const fresh = verb === 'new' || verb === 'remove' || (verb === 'setup' && body?.answer?.step === 'role');
    return api.ghostVerb(verb, body, fresh ? await assertion(`${verb} ghost`) : null);
  },
};
