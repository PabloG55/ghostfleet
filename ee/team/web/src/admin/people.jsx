// Administration → Users, in spaces mode (GFW_SPACES=1, server/people.mjs): the same page as
// users.jsx, for a company where every person has a space of their own and signs in with a
// passkey. A person is invited (a link that works once) or given a code (codes.jsx), never created
// with a password. On a hosted server there is the code alone. Leaving
// is Deactivate (signed out, space stopped and archived, data kept for the retention window) and,
// from there, Reactivate or Delete now.
//
// What the admin sees of a person is numbers: their space's state, tokens today and this month,
// the cap, when they were last active. Never what their ghosts are, said or hold: the server does
// not send it, and nothing here would have a place to draw it.
import { useState, useEffect } from 'preact/hooks';
import { api } from '../api.js';
import { Btn, Modal, Confirm, toast } from '../../../../../web/ui/ui.jsx';
import { Avatar } from '../avatar.jsx';
import { t, locale } from '../i18n.js';
import { words } from '../../../shared/i18n/index.js';
import { LICENSE_EVENT } from './license.jsx';
import { fmtTokens } from './usage.jsx';
import { NewCode, ShownCode, Codes } from './codes.jsx';
import './usage.css';

const ROLE = words(['admin', 'member'], 'role');
const DAY = 86400;
export const day = (sec) => new Date(sec * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
const when = (sec) => new Date(sec * 1000).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const PILL = { active: 'c-green', 'setting-up': 'c-yellow', stopped: 'c-grey', deactivated: 'c-grey', stuck: 'c-red' };

function Seg({ value, options, onPick, label }) {
  return (
    <div class="seg sm" role="radiogroup" aria-label={label}>
      {Object.entries(options).map(([k, v]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} class={value === k ? 'on' : ''} onClick={() => onPick(k)}>{v}</button>
      ))}
    </div>
  );
}

// The link, shown once: the server keeps only its hash, so a lost link is revoked and sent again.
function Link({ invite, link, onClose }) {
  return (
    <Modal sheet title={t('spaces.link.title', { name: invite.name })} onClose={onClose}>
      <div class="modal-body stack">
        <p>{t('spaces.link.why', { date: day(invite.expires) })}</p>
        <code class="temp-pw invite-link" aria-label={t('spaces.link.label')}>{link}</code>
      </div>
      <footer>
        <Btn onClick={async () => { try { await navigator.clipboard.writeText(link); toast(t('users.copied'), 'good'); } catch { toast(t('users.copyFailed'), 'bad'); } }}>{t('users.copy')}</Btn>
        <Btn kind="primary" onClick={onClose}>{t('common.done')}</Btn>
      </footer>
    </Modal>
  );
}

function Invite({ onDone, onClose }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState('member');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try { onDone(await api.admin.invite(name.trim(), role)); }
    catch (x) { toast(x.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <Modal sheet title={t('spaces.invite.title')} onClose={onClose}>
      <form class="modal-body stack" onSubmit={submit}>
        <label class="field"><span>{t('auth.name')}</span><input value={name} onInput={(e) => setName(e.currentTarget.value)} autoFocus placeholder={t('users.namePh')} maxLength={60} /></label>
        <div class="field"><span>{t('users.globalRole')}</span><Seg label={t('users.globalRole')} value={role} options={ROLE} onPick={setRole} /></div>
        <p class="muted small">{t('spaces.invite.how')}</p>
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || !name.trim()}>{busy ? t('common.creating') : t('spaces.invite.create')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

function Numbers({ u }) {
  if (u.state !== 'active') return <p class="muted small">{t('spaces.people.noNumbers')}</p>;
  return (
    <div class="uadm-sum people-nums">
      <div class="uadm-tile"><span>{t('spaces.people.today')}</span><b>{fmtTokens(u.tokensToday)}</b></div>
      <div class="uadm-tile"><span>{t('spaces.people.month')}</span><b>{fmtTokens(u.tokensMonth)}</b>
        <small>{u.cap ? `${t('spaces.people.cap')}: ${fmtTokens(u.cap)}` : t('spaces.people.noCap')}</small></div>
      <div class="uadm-tile"><span>{t('spaces.people.last')}</span><b class="people-last">{u.lastActive ? when(u.lastActive) : t('spaces.people.notYet')}</b></div>
    </div>
  );
}

function Editor({ ctx, u, retentionDays, onSaved, onCode }) {
  const [confirm, setConfirm] = useState(null);
  const self = u.id === ctx.me.id;
  const off = u.state === 'deactivated';
  const run = async (fn, ok) => {
    try { await fn(); toast(ok, 'good'); } catch (x) { toast(x.message, 'bad'); }
    onSaved();   // after a refusal too: an account can be closed although its space would not stop
  };
  const keepUntil = Math.floor(Date.now() / 1000) + retentionDays * DAY;
  return (
    <section class="panel admin-editor" aria-label={t('users.account', { name: u.name })}>
      {/* Not wrap: the state and joined date are longer than users.jsx's line, and a wrapped row put
          the avatar on a line of its own at phone width. The text shrinks beside it instead. */}
      <div class="row">
        <Avatar user={u} size={34} />
        <div class="grow"><h2>{u.name}{self ? <span class="muted"> · {t('settings.you')}</span> : null}</h2>
          <small class="muted">{t(`spaces.state.${u.state}`)}{u.created ? ` · ${t('spaces.people.joined', { date: day(u.created) })}` : ''}</small></div>
      </div>
      {/* Said of a closed account too: its space is still up, and the server cannot put it away until then. */}
      {u.stuck ? <div class="stack">
        <p>{t('spaces.stuck.admin')}</p>
        <code class="temp-pw invite-link">sh /opt/ghostfleet/current/ee/ghosts-team/host/gvisor.sh end gfc-{u.id}</code>
        <p class="muted small">{t('spaces.stuck.then')}</p>
      </div> : <Numbers u={u} />}
      {off ? <p class="muted">{t('spaces.people.until', { date: day(u.until) })}</p> : (
        <div class="field"><span>{t('users.globalRole')}</span>
          <Seg label={t('users.globalRole')} value={u.role} options={ROLE}
               onPick={(r) => r !== u.role && run(() => api.admin.updateUser({ id: u.id, role: r }), t('users.nowIs', { name: u.name, role: ROLE[r].toLowerCase() }))} /></div>
      )}
      <div class="row wrap admin-danger">
        {off ? <>
          <Btn onClick={() => run(() => api.admin.reactivate(u.id), t('spaces.people.reactivated', { name: u.name }))}>{t('spaces.people.reactivate')}</Btn>
          <Btn kind="danger" onClick={() => setConfirm('delete')}>{t('spaces.people.delete')}</Btn>
          <small class="muted">{t('spaces.del.hint', { name: u.name })}</small>
        </> : <>
          {/* For whoever lost their phone and their passkey: it lets in this one person, to the space they have. */}
          <Btn onClick={async () => { try { onCode(await api.admin.makeCode({ person: u.id, days: 7 })); } catch (x) { toast(x.message, 'bad'); } }}>{t('code.person')}</Btn>
          <Btn kind="danger" disabled={self} title={self ? t('err.disableSelf') : ''} onClick={() => setConfirm('deactivate')}>{t('spaces.people.deactivate')}</Btn>
          {self ? null : <small class="muted">{t('spaces.deact.hint', { days: retentionDays })}</small>}
        </>}
      </div>
      {confirm === 'deactivate' ? <Confirm sheet danger title={t('spaces.deact.title', { name: u.name })} action={t('spaces.people.deactivate')}
        body={<p>{t('spaces.deact.body', { name: u.name, date: day(keepUntil) })}</p>}
        onYes={() => run(() => api.admin.deactivate(u.id), t('spaces.deact.done', { name: u.name }))} onClose={() => setConfirm(null)} /> : null}
      {confirm === 'delete' ? <Confirm sheet danger typed={u.name} title={t('spaces.del.title', { name: u.name })} action={t('spaces.people.delete')}
        body={<p>{t('spaces.del.body')}</p>}
        onYes={() => run(() => api.admin.deletePerson(u.id, u.name), t('spaces.del.done', { name: u.name }))} onClose={() => setConfirm(null)} /> : null}
    </section>
  );
}

function Invites({ list, onChanged }) {
  const [revoke, setRevoke] = useState(null);
  if (!list.length) return null;
  return (
    <section class="panel">
      <h2>{t('spaces.invites.title')} <span class="muted">{list.length}</span></h2>
      <div class="rows">
        {list.map(i => (
          <div class="row-item static" key={i.id}>
            <span class="grow"><b>{i.name}</b> <small class="muted">· {ROLE[i.role] || i.role} · {t('spaces.invites.until', { date: day(i.expires) })}</small></span>
            <Btn kind="ghost" onClick={() => setRevoke(i)}>{t('spaces.invites.revoke')}</Btn>
          </div>
        ))}
      </div>
      {revoke ? <Confirm sheet danger title={t('spaces.invites.revokeTitle', { name: revoke.name })} action={t('spaces.invites.revoke')}
        body={<p>{t('spaces.invites.revokeBody')}</p>}
        onYes={async () => { try { await api.admin.revokeInvite(revoke.id); toast(t('spaces.invites.revoked', { name: revoke.name }), 'good'); onChanged(); } catch (x) { toast(x.message, 'bad'); } }}
        onClose={() => setRevoke(null)} /> : null}
    </section>
  );
}

export function People({ ctx }) {
  const [data, setData] = useState(null);
  const [pick, setPick] = useState(null);
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState(null);
  const [coding, setCoding] = useState(false);
  const [code, setCode] = useState(null);
  // Every reload follows a change to who is in, and the count against the license moved with it.
  const load = () => api.admin.people().then(setData).then(() => window.dispatchEvent(new Event(LICENSE_EVENT))).catch(x => toast(x.message, 'bad'));
  useEffect(() => { load(); }, []);
  if (!data) return <p class="muted pad">{t('common.loading')}</p>;
  const sel = data.people.find(u => u.id === pick) || null;
  const summary = (u) => (u.state === 'deactivated' ? t('spaces.people.until', { date: day(u.until) })
    : u.state === 'active' && u.tokensMonth != null ? `${fmtTokens(u.tokensMonth)} ${t('spaces.people.month.short')}` : t(`spaces.state.${u.state}`));
  return (
    <div class="admin-users">
      <div class="row wrap"><h2 class="grow">{t('users.people')} <span class="muted">{data.people.length}</span></h2>
        {ctx.hosted ? <Btn kind="primary" icon="plus" onClick={() => setCoding(true)}>{t('code.new')}</Btn> : <>
          <Btn onClick={() => setCoding(true)}>{t('code.new')}</Btn>
          <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>{t('spaces.people.invite')}</Btn></>}</div>
      <div class="admin-split">
        <div class="rows" role="list">
          {data.people.map(u => (
            <button key={u.id} role="listitem" class={`row-item${u.id === pick ? ' on' : ''}${u.state === 'deactivated' ? ' off' : ''}`} onClick={() => setPick(u.id)}>
              <Avatar user={u} />
              <span class="grow"><b>{u.name}</b><small class="muted admin-sum">{summary(u)}</small></span>
              {u.state === 'active' ? <span class={`pill sm ${u.role === 'admin' ? 'c-cyan' : 'c-grey'}`}>{ROLE[u.role]}</span>
                : <span class={`pill sm ${PILL[u.state] || 'c-grey'}`}>{t(`spaces.state.${u.state}`)}</span>}
            </button>
          ))}
        </div>
        {sel ? <Editor ctx={ctx} u={sel} retentionDays={data.retentionDays || 30} onSaved={load} onCode={(r) => { setCode(r); load(); }} />
             : <p class="muted admin-empty">{t('spaces.people.pick')}</p>}
      </div>
      <Codes list={data.codes || []} room={data.room} onChanged={load} />
      <Invites list={data.invites || []} onChanged={load} />
      {adding ? <Invite onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); setShown(r); load(); }} /> : null}
      {coding ? <NewCode onClose={() => setCoding(false)} onDone={(r) => { setCoding(false); setCode(r); load(); }} /> : null}
      {code ? <ShownCode {...code} onClose={() => setCode(null)} /> : null}
      {shown ? <Link invite={shown.invite} link={shown.link} onClose={() => setShown(null)} /> : null}
    </div>
  );
}
