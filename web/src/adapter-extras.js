// The phone's additional shared-screen members. Spread into its main adapter.
// Existing api.js owns tokens, paired-host routing and request auditing; sign-in calls
// deliberately use its dedicated, unrecorded path instead of verb().
import * as api from '../api.js';
import * as passkey from '../passkey.js';
import { ACTIONS, EVENTS, STATES, needsPasskey } from '../../lib/automations-model.mjs';
async function assertion(purpose) {
  if (api.localTrusted()) return null;
  if (!passkey.available() || !passkey.registered()) {
    if (passkey.bypassAllowed()) return null;
    throw new Error('Register a passkey before continuing');
  }
  return passkey.fresh(purpose);
}
const toPhone = value => JSON.parse(JSON.stringify(value).replace(/\{proyecto\}/g, '{project}').replace(/\{sesion\}/g, '{session}').replace(/\{fecha\}/g, '{date}').replace(/\{hora\}/g, '{time}'));
const toShared = value => JSON.parse(JSON.stringify(value).replace(/\{project\}/g, '{proyecto}').replace(/\{session\}/g, '{sesion}').replace(/\{date\}/g, '{fecha}').replace(/\{time\}/g, '{hora}'));
let automations = [];
export const adapterExtras = {
  hasPeople: false,
  screenProjects: api.getProjects,
  waiting: api.getWaiting,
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
  ghosts: api.getGhosts,
  // Claude on this machine (web/ui/claude-signin.jsx): its finish is finishAccountLogin above, so
  // the sheet's code meets the same fresh passkey every account sign-in does.
  claudeAccount: api.getClaudeAccount,
  openClaudeSignin: api.openClaudeSignin,
  // The Mac's setup sheet re-reads this machine's screen while the owner is in System Settings.
  ghostScreenHere: api.getGhostScreenHere,
  async ghostVerb(verb, body) {
    const fresh = verb === 'new' || verb === 'remove' || (verb === 'setup' && body?.answer?.step === 'role') || ((verb === 'computer' || verb === 'screen' || verb === 'browser' || verb === 'sms-mac') && body?.on === true);
    return api.ghostVerb(verb, body, fresh ? await assertion(`${verb} ghost`) : null);
  },
};
