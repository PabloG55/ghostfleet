// The first run, in spaces mode: ① the passkey, done by being here; ② the person's own Claude, the
// same flow Settings → Claude account runs (connect-claude.jsx ClaudeSteps); ③ their first ghost,
// which is the Ghosts screen's own conversation (web/ui/ghosts.jsx GhostIntro). This hands over to
// it and builds nothing of it.
//
// IT OPENS BY ITSELF for an account with no `onboarded` mark (server/people.mjs) whose space has no
// Claude connected, which includes everyone who signed up before it existed; and, with the company's
// API key, until ③ is handed over once. Opened by itself it is the whole screen, with no way past ②:
// no close and no skip, only Sign out, and Administration for an admin, who may need it to choose
// the company's key instead. Opened from New ghost without Claude, or by the server refusing a
// create or start for it (claude-not-connected), it is a sheet the person can close: what they
// pressed stays refused until ② is done, on the server as well as here.
//
// The store below is what New ghost reads (adapter.js `ghostGate`). Its `login` is the space's own,
// read when the app loads and again whenever the tab is shown again, and set by every sign-in here.
import { useState, useEffect } from 'preact/hooks';
import { api } from './api.js';
import { ClaudeSteps, StepDot, CLAUDE_EVENT } from './connect-claude.jsx';
import { Btn, Modal, Toasts } from '../../../../web/ui/ui.jsx';
import { Gate, LangToggle } from '../../../../web/ui/gate.jsx';
import { go } from '../../../../web/ui/history.js';
import { t } from './i18n.js';

// The code the server refuses a create or start with when the space has no Claude (people.mjs).
export const CLAUDE_FIRST = 'claude-not-connected';

// The steps, by whose Claude the space uses: with the company's key there is nothing to connect.
export function firstRunSteps(ai) {
  return ai === 'company-key' ? ['passkey', 'ghost'] : ['passkey', 'claude', 'ghost'];
}
// Whether a ghost still needs the person's Claude before it can be made or started.
export function needsClaude(s) {
  return s.ai !== 'company-key' && s.login?.state !== 'connected' && s.login?.signedIn !== true;
}
// Whether the stepper opens by itself: never once the account has its mark; before that, while
// Claude is not connected, and with the company's key until the last step is handed over.
export function opensItself(s) {
  return !s.onboarded && (s.ai === 'company-key' || needsClaude(s));
}

// open: null, or { reason, full, then }. reason is what ③ says: 'first' (no ghost yet), 'new'
// (New ghost was pressed) or 'start' (a ghost that exists was asked to start). full: the whole
// screen, opened by itself. then: what ③ hands over to, else the Ghosts page.
const S = { loaded: false, ai: null, login: null, onboarded: null, open: null, later: false };
const subs = new Set();
const set = (o) => { Object.assign(S, o); for (const f of subs) f(); };
export const firstRun = {
  get: () => S,
  subscribe(f) { subs.add(f); return () => { subs.delete(f); }; },
  // fresh: a sign-in, so nothing of whoever was signed in before in this tab is kept.
  async load({ fresh = false } = {}) {
    if (fresh) Object.assign(S, { loaded: false, ai: null, login: null, onboarded: null, open: null, later: false });
    const [me, login] = await Promise.all([api.mySpace().catch(() => null), api.claudeStatus().catch(() => null)]);
    const next = { loaded: true, ai: me?.ai || 'own', onboarded: me?.onboarded ?? S.onboarded, login: login || S.login || { state: 'idle' } };
    if (!S.open && !S.later && opensItself(next)) next.open = { reason: 'first', full: true, then: null };
    set(next);
  },
  async refresh() {
    if (!S.loaded) return;
    const login = await api.claudeStatus().catch(() => null);
    if (login && login.state !== S.login?.state) set({ login });
  },
  open(reason, then = null) { set({ open: { reason, full: false, then } }); },
  // Closed, or left for Administration: not opened by itself again until the next visit.
  close() { set({ open: null, later: true }); },
  // The server refused a create or start for Claude: the space's login is not what this side
  // thought, and the stepper opens at ② unless it is already open.
  refused(reason) { set({ login: { state: 'idle' } }); if (!S.open) firstRun.open(reason); },
  // ③ handed over: the mark (refused while Claude is not connected, as a ghost is), then the ghost.
  async handOver() {
    const then = S.open?.then;
    try { const r = await api.onboarded(); set({ onboarded: r.onboarded || S.onboarded }); }
    catch (e) { if (e?.body?.code === CLAUDE_FIRST) { set({ login: { state: 'idle' } }); return false; } }
    set({ open: null, later: true });
    if (then) then(); else go('/ghosts');
    return true;
  },
};
if (typeof window !== 'undefined') {
  addEventListener(CLAUDE_EVENT, (e) => set({ login: { state: 'connected', account: e.detail?.account || null } }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') firstRun.refresh(); });
}

// What New ghost reads (web/ui/ghosts.jsx useGhostGate). blocked: it needs Claude first. held: the
// page makes no ghost by itself yet, because the stepper is open or has not been read.
export const ghostGate = {
  get: () => ({ blocked: S.loaded && needsClaude(S), held: !S.loaded || !!S.open }),
  subscribe: firstRun.subscribe,
  open: (reason, then) => firstRun.open(reason, then),
  label: () => t('spaces.claudeFirst'),
  hint: () => t('spaces.claudeFirstHint'),
};

export function useFirstRun() {
  const [, bump] = useState(0);
  useEffect(() => firstRun.subscribe(() => bump(n => n + 1)), []);
  return { ...S };
}

const TITLES = { passkey: 'spaces.first.s1', claude: 'spaces.first.s2' };
const ghostTitle = (reason) => (reason === 'new' ? 'spaces.first.s3new' : reason === 'start' ? 'spaces.first.s3back' : 'spaces.first.s3');

// The numbered steps, and the one the person is on under them. ② stays current until Continue,
// so "Connected as …" is seen before ③ takes its place.
function Steps({ s, H = 'h1' }) {
  const steps = firstRunSteps(s.ai);
  const reason = s.open?.reason || 'first';
  const [at, setAt] = useState(() => (steps.includes('claude') && needsClaude(s) ? 'claude' : 'ghost'));
  const [busy, setBusy] = useState(false);
  const i = steps.indexOf(at);
  const title = (k) => t(k === 'ghost' ? ghostTitle(reason) : TITLES[k]);
  const mark = (j) => (j < i ? 'done' : j === i ? 'now' : 'todo');
  const meet = async () => {
    setBusy(true);
    const ok = await firstRun.handOver();
    setBusy(false);
    if (!ok) setAt('claude');
  };
  return (
    <div class="fr">
      <ol class="fr-steps" style={{ '--n': steps.length }} aria-label={t('spaces.first.title')}>
        {steps.map((k, j) => (
          <li key={k} class={mark(j)} aria-current={mark(j) === 'now' ? 'step' : undefined}>
            <StepDot n={j + 1} mark={mark(j)} cls="fr-dot" />
            <span class="fr-label">{title(k)}{mark(j) === 'done' ? <span class="sr"> · {t('spaces.first.done')}</span> : null}</span>
          </li>
        ))}
      </ol>
      <div class="fr-body">
        <H>{title(at)}</H>
        {at === 'claude' ? <>
          <p class="muted">{t('spaces.first.s2lead')}</p>
          <ClaudeSteps done={{ label: t('spaces.first.continue'), onClick: () => setAt('ghost') }} />
        </> : <>
          {reason === 'start' ? <p class="muted">{t('spaces.first.s3backLead')}</p> : <p class="muted">{t('spaces.first.s3lead')}</p>}
          {s.ai === 'company-key' ? <p class="muted">{t('spaces.first.s3company')}</p> : null}
          <footer>
            <Btn kind="primary" onClick={meet} disabled={busy} aria-busy={busy ? 'true' : undefined}>
              {reason === 'start' ? t('spaces.first.toGhosts') : t('spaces.first.meet')}
            </Btn>
          </footer>
        </>}
      </div>
    </div>
  );
}

// Opened by itself: the whole screen, on the card the sign-up and the setting-up wait used.
export function FirstRunScreen({ admin, onLogout }) {
  const s = useFirstRun();
  return (
    <>
      <Gate name="Ghosts" sub={t('ghosts.tagline')} top={<LangToggle onPick={(l) => { api.setLang(l).catch(() => {}); }} />}>
        <Steps s={s} />
        <div class="row wrap fr-foot">
          {admin ? <button type="button" class="link-btn" onClick={() => { firstRun.close(); go('/admin/users'); }}>{t('spaces.up.admin')}</button> : null}
          <span class="grow" />
          <button type="button" class="link-btn" onClick={onLogout}>{t('nav.logout')}</button>
        </div>
      </Gate>
      <Toasts />
    </>
  );
}

// Opened by the person, or by a refusal: a sheet over the page they were on.
export function FirstRunSheet() {
  const s = useFirstRun();
  if (!s.open || s.open.full) return null;
  return (
    <Modal sheet title={t('spaces.claudeFirst')} onClose={() => firstRun.close()}>
      <div class="modal-body"><Steps s={s} H="h2" /></div>
    </Modal>
  );
}
