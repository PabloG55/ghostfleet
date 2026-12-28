// The only file that talks to the network.
import { t, lang } from './i18n.js';
import { saysMode } from '../../../../lib/ui-mode.mjs';

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'X-GFW': '1', 'X-GFW-Lang': lang(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let j = null;
  try { j = await res.json(); } catch {}
  if (!res.ok || (j && j.ok === false)) {
    const stuck = j?.state === 'stuck';   // the space is dead (server/spaces.mjs): main.jsx says so
    const e = new Error(stuck ? t('spaces.stuck.now') : (j && j.text) || `error ${res.status}`);
    e.status = res.status; e.body = j;
    if (stuck) dispatchEvent(new Event('gfw:stuck'));
    throw e;
  }
  return j;
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();

export const api = {
  health: () => call('GET', '/api/health'),
  login: (name, password, lang) => call('POST', '/api/login', { name, password, lang }),
  setLang: (lang) => call('POST', '/api/lang', { lang }),
  // Ghostfleet or Ghosts, kept on the account (server/index.mjs /api/ui-mode).
  // Null there is an account that has not chosen: `saysMode` gives it the default (lib/ui-mode.mjs).
  uiMode: () => call('GET', '/api/me').then(r => saysMode(r.user && r.user.uiMode)),
  setUiMode: (mode) => call('POST', '/api/ui-mode', { mode }),
  ghosts: () => call('GET', '/api/ghosts'),
  // What a ghost can be switched to (fleet-serve /api/models), read when its sheet opens.
  models: (project, session) => call('GET', `/api/models?${qs({ project, session })}`),
  ghostVerb: (verb, body) => call('POST', `/api/ghosts/${verb}`, body),
  // A ghost shared as a copy (server/share.mjs): the server holds the offer, never a space.
  sharePeople: () => call('GET', '/api/share/people'),
  shareOffers: () => call('GET', '/api/share/offers'),
  shareLook: (slug) => call('POST', '/api/share/look', { slug }),
  shareOffer: (slug, to) => call('POST', '/api/share/offer', { slug, to }),
  shareAccept: (id, name) => call('POST', '/api/share/accept', { id, name }),
  shareDecline: (id) => call('POST', '/api/share/decline', { id }),
  shareBack: (id, ids) => call('POST', '/api/share/back', { id, ids }),
  logout: () => call('POST', '/api/logout'),
  users: () => call('GET', '/api/users'),
  password: (old, nw) => call('POST', '/api/password', { old, new: nw }),
  projects: () => call('GET', '/api/projects'),
  grid: (project) => call('GET', `/api/grid?${qs({ project })}`),
  session: (project, session, before) => call('GET', `/api/session?${qs({ project, session, before })}`),
  pane: (project, session) => call('GET', `/api/pane?${qs({ project, session })}`),
  presence: (project, session, typing) => call('POST', '/api/presence', { project, session, typing }),
  assign: (project, session, owner) => call('POST', '/api/assign', { project, session, owner }),
  activity: () => call('GET', '/api/activity'),
  act: (tool, args, { confirm = false, owner } = {}) => call('POST', '/api/act', { tool, args, confirm, owner }),
  resetDemo: () => call('POST', '/api/demo/reset'),
  voice: () => call('GET', '/api/voice'),
  usage: () => call('GET', '/api/usage'),
  adminUsage: () => call('GET', '/api/admin/usage'),
  setTokenCap: (user, daily, monthly) => call('POST', '/api/admin/usage/cap', { user, daily, monthly }),
  lead: (project) => call('POST', '/api/lead', { project }),
  // A project's terminal or editor (server/TERMINAL.md): a 30-second ticket, then the socket.
  termOpen: (project, kind, size) => call('POST', '/api/term/open', { project, kind, ...(size || {}) }),
  termSocket: (ticket) => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/term/ws?${qs({ ticket })}`);
    ws.binaryType = 'arraybuffer';
    return ws;
  },
  // A long reply is planned whole at the first tap (web/ui/voice.js): `more` and `plan` say a chunk
  // continues the one before it, and a stop names the plan whose rest the server drops.
  speak: (text, voice, opts = {}) => call('POST', '/api/speak', { text, voice, ...opts }),
  speakStop: (plan) => call('POST', '/api/speak', { stop: true, plan }).catch(() => {}),
  // A 16 kHz WAV of what was said; the text whisper heard in it.
  hear: async (wav) => {
    const res = await fetch('/api/hear', { method: 'POST', headers: { 'X-GFW': '1', 'X-GFW-Lang': lang(), 'Content-Type': 'audio/wav' }, body: wav, credentials: 'same-origin' });
    let j = null; try { j = await res.json(); } catch {}
    if (!res.ok || !j?.ok) throw new Error(j?.text || `error ${res.status}`);
    return j;
  },
  route: (b) => call('POST', '/api/route', b),
  tasks: () => call('GET', '/api/tasks'),
  taskSent: (b) => call('POST', '/api/tasks/sent', b),
  taskPlace: (id, project) => call('POST', '/api/tasks/place', { id, project }),
  taskDone: (id) => call('POST', '/api/tasks/done', { id }),
  voices: () => call('GET', '/api/voices'),
  installVoice: (key) => call('POST', '/api/voices/install', { key }),
  deleteVoice: (key) => call('POST', '/api/voices/delete', { key }),
  // Spaces mode (GFW_SPACES=1, server/people.mjs): an invite used, a passkey, the person's space.
  joinLook: (token) => call('POST', '/api/join/look', { token }),
  joinOptions: (token, name) => call('POST', '/api/join/options', { token, name }),
  joinFinish: (token, name, credential) => call('POST', '/api/join/finish', { token, name, credential }),
  // A code to come in with (server/codes.mjs): it goes up once, and what goes on from it is a ticket.
  codeLook: (code) => call('POST', '/api/code/look', { code }),
  codeOptions: (ticket, name) => call('POST', '/api/code/options', { ticket, name }),
  codeFinish: (ticket, name, credential) => call('POST', '/api/code/finish', { ticket, name, credential }),
  passkeyOptions: () => call('POST', '/api/passkey/options'),
  passkeySignIn: (credential) => call('POST', '/api/passkey/signin', { credential }),
  // What the person's space is, by the Team server's account (and it starts a stopped one), and
  // whether it answers yet, by the relay (spaces.mjs): the setting-up screen asks the second.
  // A code for their own phone's app, and deleting their own account (leave.jsx).
  appCode: () => call('POST', '/api/me/app-code', {}),
  deleteOptions: () => call('POST', '/api/me/delete/options', {}),
  deleteMe: (credential) => call('POST', '/api/me/delete', { confirm: true, credential }),
  mySpace: () => call('GET', '/api/me/space'),
  spaceState: () => call('GET', '/api/space/state'),
  restartSpace: () => call('POST', '/api/me/restart', {}),
  // Connect Claude. The code goes up once, in a body, and is never kept on this side.
  claudeStart: () => call('POST', '/api/space/login/start'),
  claudeCode: (code) => call('POST', '/api/space/login/code', { code }),
  claudeStatus: () => call('GET', '/api/space/login/status'),
  // The first-run stepper's last step, handed over (first-run.jsx): refused while Claude is not connected.
  onboarded: () => call('POST', '/api/me/onboarded', {}),
  // Administration; the server answers all of it with 404 to anyone who is not an admin.
  admin: {
    people: () => call('GET', '/api/admin/people'),
    invite: (name, role) => call('POST', '/api/admin/invites', { name, role }),
    revokeInvite: (id) => call('POST', '/api/admin/invites/revoke', { id }),
    makeCode: (b) => call('POST', '/api/admin/codes', b),
    codeOff: (id) => call('POST', '/api/admin/codes/off', { id }),
    deactivate: (id) => call('POST', '/api/admin/people/deactivate', { id }),
    reactivate: (id) => call('POST', '/api/admin/people/reactivate', { id }),
    deletePerson: (id, name) => call('POST', '/api/admin/people/delete', { id, name }),
    companyKey: () => call('GET', '/api/admin/company-key'),
    companyKeyAct: (b) => call('POST', '/api/admin/company-key', b),
    users: () => call('GET', '/api/admin/users'),
    addUser: (b) => call('POST', '/api/admin/users', b),
    updateUser: (b) => call('POST', '/api/admin/users/update', b),
    resetPassword: (id) => call('POST', '/api/admin/users/reset', { id }),
    license: () => call('GET', '/api/admin/license'),
    licenseAct: (b) => call('POST', '/api/admin/license', b),
  },
  automations: () => call('GET', '/api/automations'),
  saveAutomation: (automation) => call('POST', '/api/automations', { automation }),
  deleteAutomation: (id) => call('POST', '/api/automations/delete', { id }),
  runAutomation: (id) => call('POST', '/api/automations/run', { id }),
  automationAI: (messages, draft) => call('POST', '/api/automations/ai', { messages, draft }),
  aiAccount: () => call('GET', '/api/admin/ai'),
  aiAct: (b) => call('POST', '/api/admin/ai', b),
  // The file's own bytes as the body (no base64), where it goes in the query.
  attach: async (project, session, file) => {
    if (file.size > ATTACH_MAX_BYTES) throw new Error(t('attach.tooBig', { name: file.name, mb: ATTACH_MAX_BYTES / 1048576 }));
    const res = await fetch(`/api/attach?${qs({ project, session, name: file.name })}`, {
      method: 'POST', headers: { 'X-GFW': '1', 'X-GFW-Lang': lang(), 'Content-Type': file.type || 'application/octet-stream' },
      body: file, credentials: 'same-origin',
    });
    let j = null; try { j = await res.json(); } catch {}
    if (!res.ok || !j?.ok) throw new Error(j?.text || `error ${res.status}`);
    return j;
  },
};
export const ATTACH_MAX_BYTES = 25 * 1024 * 1024;     // server/attach.mjs holds the same
export const ATTACH_PER_MESSAGE = 10;
