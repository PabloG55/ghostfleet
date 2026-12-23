// Mounted at #/sign-ins (app.jsx's route table), in both apps. PendingSignIns also mounts above the Queue's
// list, on its own screen and in a project's Queue tab (queue.jsx).
import { useState, useRef, useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { usePoll, Btn, STATUS } from './ui.jsx';
import { t } from './i18n.js';
import { PhoneScreen, CardStatePill, joinMeta } from './phone-screen.jsx';
import { stoppedIn } from './queue-filter.js';
import { OrgStoppedCard } from './org-stopped.jsx';
import { DiskLowCard } from './disk-low.jsx';
import { SigninSteps } from './claude-signin.jsx';
// `one`: this machine has one Claude account and no other machine paired (fleet-serve /api/logins),
// so the card leaves out the profile (".claude") and "This host": there is nothing to tell apart.
export function SignInCard({ row, one = false, onChanged = () => {} }) {
  const fleet = useFleet(), input = useRef();
  const [busy, setBusy] = useState(false), [result, setResult] = useState(''), [done, setDone] = useState(false), [now, setNow] = useState(Date.now());
  const [opened, setOpened] = useState(false), [typed, setTyped] = useState(false);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => { clearInterval(timer); if (input.current) input.current.value = ''; }; }, []);
  const left = Math.max(0, Math.ceil(((Number(row.expires) || 0) - now) / 1000));
  const pending = row.status === 'pending' && left > 0 && !done;
  const account = row.kind === 'account';
  const expired = row.kind !== 'connector' && (row.status === 'expired' || (row.status === 'pending' && !left));
  const state = done || row.status === 'done' ? 'ready' : expired ? 'expired'
    : pending || row.status === 'needs-login' || (row.kind === 'connector' && row.status === 'pending') ? 'need-you' : 'failed';
  const status = ['expired', 'failed'].includes(state) ? 'interrupted' : state;
  const stateLabel = state === 'expired' ? t('phone.expired') : state === 'failed' ? t('phone.signInFailed') : null;
  const start = async () => {
    setBusy(true);
    try { const r = await fleet.startAccountLogin(row.project, row.session, row.sock); setResult(r.ok ? t('phone.loginStarted') : t('phone.loginStartFailed')); if (r.ok) onChanged(); }
    catch { setResult(t('phone.loginStartFailed')); } finally { setBusy(false); }
  };
  const finish = async () => {
    // The DOM alone owns a pasted secret. Clear it BEFORE the first await. No hook,
    // history entry, error message, toast or generic action path may ever receive it.
    let secret = input.current?.value || '';
    if (input.current) input.current.value = '';
    setBusy(true);
    try {
      const r = account ? await fleet.finishAccountLogin(row.project, row.id, secret) : await fleet.finishLogin(row.project, row.id, secret);
      secret = '';
      setResult(t(r.ok ? 'phone.loginDone' : 'phone.loginFailed'));
      if (r.ok) { setDone(true); onChanged(); }
    } catch { setResult(t('phone.loginFailed')); }
    finally { secret = ''; if (input.current) input.current.value = ''; setTyped(false); setBusy(false); }
  };
  const authorize = /^https?:\/\//.test(row.authorize || '') ? row.authorize : null;
  const clock = <small class="muted">{t('phone.expires', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}</small>;
  // AN ACCOUNT SIGN-IN IS THREE STEPS, in the words of what to do (claude-signin.jsx draws the same):
  // open Claude's page, which leaves the app; copy the code it shows; paste it here.
  const steps = pending && account ? <SigninSteps H="h4" at={opened || typed ? 2 : 0} items={[
    { title: t('claudeSignin.step1'), body: <>
      <p class="muted small">{t('claudeSignin.step1Say')}</p>
      {authorize ? <div class="cs-act"><a class="btn" href={authorize} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
                                          onClick={() => setOpened(true)} onAuxClick={() => setOpened(true)}>{opened ? t('claudeSignin.openAgain') : t('claudeSignin.open')}</a></div> : null}
    </> },
    { title: t('claudeSignin.step2'), body: <p class="muted small">{t('claudeSignin.step2Say')}</p> },
    { title: t('claudeSignin.step3'), body: <>
      <div class="cs-act cs-paste">
        <input ref={input} type="password" aria-label={t('phone.code')} placeholder={t('claudeSignin.code')} autoComplete="off" autoCapitalize="off" spellcheck={false}
               onInput={(e) => setTyped(!!e.currentTarget.value)} />
        <Btn disabled={busy || !left} onClick={finish}>{t('phone.finishLogin')}</Btn>
      </div>
      {clock}
    </> },
  ]} /> : null;
  return <article class={`card extra-card s-${STATUS[status].color} login-card`} data-login={row.id}>
    <CardStatePill status={status} label={stateLabel} /><h3>{row.provider}</h3><p>{joinMeta(row.server, row.session, one ? null : row.host || t('phone.thisHost'), row.project)}</p>
    {account && !one ? <p class="login-profile">{row.profile}</p> : null}{row.first_site ? <p class="err">{t('phone.firstSite')}</p> : null}
    {row.kind === 'connector' ? <p>{joinMeta('claude.ai', row.connector)}</p> : null}
    {account && row.status === 'needs-login' ? <Btn disabled={busy} onClick={start}>{t('phone.signIn')}</Btn> : null}
    {steps}
    {(pending && !account || row.kind === 'connector') && authorize ? <a class="btn" href={row.authorize} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{t(row.kind === 'connector' ? 'phone.openConnector' : 'phone.open')}</a> : null}
    {pending && row.kind === 'loopback' ? <><label class="field"><span>{t('phone.callback')}</span><input ref={input} type="text" autoComplete="off" autoCapitalize="off" spellcheck={false} /></label><Btn disabled={busy || !left} onClick={finish}>{t('phone.finishLogin')}</Btn>{clock}</> : null}
    {!pending && row.kind !== 'connector' && row.status === 'pending' && !done ? <p>{t('phone.expired')}</p> : null}<p role="status">{result || (done ? t('phone.loginDone') : '')}</p>
  </article>;
}
// `empty` says so when there is none. Its own page asks for that; above Queue's items it stays
// silent, since Queue has its own empty line and two would say the same thing twice.
// `only` narrows it to the sign-ins the Queue is showing (one project's); null is all of them.
// `stopped` is the cards of sessions stopped on the other-organization dialog, already narrowed the
// same way (stoppedIn: a card keeps only that project's sessions); null is every one read.
// `read` is the poll below, made by whoever draws this: the Queue counts the sign-ins too, and a
// project's tab has to count them while its list is not on the screen. Kept for the next screen (`key`)
// as the Queue's other reads are: a project's count waits for all of them, so without it every visit to a
// project's page took the number off its tab, and the cards off its list, until this one came back.
export const useSignIns = (live = true) => {
  const fleet = useFleet();
  return usePoll(() => (live ? fleet.pendingSignIns() : Promise.resolve(null)), live ? 5000 : 0, [live], live ? { key: 'sign-ins' } : undefined);
};
// `disk` is the cards of machines whose disk is filling up, which are the Queue's alone: they come with
// the same read, and stand in the same grid as the rest of it.
export function PendingSignIns({ read, empty = false, only = null, stopped = null, disk = [] }) {
  const { data, error, reload } = read;
  const items = (data?.items || []).filter(r => !only || only(r)), cards = stopped || stoppedIn(data?.stopped);
  const one = data?.accounts === 1 && data?.hosts === 1;
  return <>{error ? <p class="err" role="alert">{t('phone.loginReadFailed')}</p> : null}<div class="extra-grid">{disk.map(r => <DiskLowCard key={`${r.host_key || ''}/${r.id}`} row={r} one={data?.hosts === 1} />)}{cards.map(r => <OrgStoppedCard key={`${r.host_key || ''}/${r.id}`} row={r} one={one} />)}{items.map(r => <SignInCard key={r.id} row={r} one={one} onChanged={reload} />)}</div>{empty && data && !items.length && !cards.length ? <p class="empty">{t('phone.noSignIns')}</p> : null}</>;
}
export function SignIns() {
  const read = useSignIns();
  return <PhoneScreen title={t('phone.signIns')}><PendingSignIns read={read} empty /></PhoneScreen>;
}
