// web/ui/ghost-links.jsx — A SESSION AS A GHOST, on the screen (lib/ghost-links.mjs): the sheet that makes one
// out of a project's open session, its Edit, and what its chat says when that session is not open.
//
// It is the same session and the same conversation, so its row and its chat are ghosts.jsx's own. What is here is
// only what differs. Edit has a name, a colour and a line, since all the rest of a ghost's form is about a
// folder this one does not have: Ask me first, its rules, its browser, its routines. And NOTHING HERE PROMISES
// A QUESTION IT WOULD NOT ASK: the sheet and Edit both say that its permissions are the ones it had, and what
// is asked about whatever they are (lib/ghost-pays.mjs).
import { useState } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Ship } from './fleet.jsx';
import { Btn, Modal, usePoll, toast, ago, STATUS } from './ui.jsx';
import { Skeleton } from './skeleton.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { GHOST_COLORS, LIMITS, nextColor } from '../../lib/ghosts-model.mjs';

// SWITCHED TO ANOTHER AGENT SINCE. The question before a payment is Claude Code's dialog, so this one is not asked
// any more: said on its header and in its Edit, in place of the line that promises it. Not known while it is
// closed or could not be read, and then nothing is said.
export const notAsked = (g) => !!g.linked && !!g.card?.agent && g.card.agent !== 'claude';

// The name and the colour, as Edit's Basics draws them, in both sheets here.
function NameColor({ name, setName, color, setColor }) {
  return (
    <>
      <div class="field">
        <label for="ghost-link-name"><span>{t('ghosts.form.name')}</span></label>
        <div class="ghost-name-row">
          <input id="ghost-link-name" value={name} maxLength={LIMITS.name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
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
    </>
  );
}

// A session's state as the roster words it: one that is up with nothing to do is ready.
const st = (status) => STATUS[status === 'idle' ? 'ready' : status] || STATUS.unknown;

// FROM A SESSION: which one, then its name and colour, in one sheet. The list is read when it opens, since
// reading it asks every project's fleet, and what it holds is the server's to say (openLeads).
export function FromSession({ team, onClose, onMade }) {
  const fleet = useFleet();
  const { data, error, reload } = usePoll(() => fleet.ghostSessions(), 0, []);
  const [pick, setPick] = useState(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(() => nextColor(team));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const choose = (s) => { setPick(s); setName(s.project_name.slice(0, LIMITS.name)); setErr(''); };
  const go = async (e) => {
    e.preventDefault();
    if (busy || !pick || !name.trim()) return;
    setBusy(true); setErr('');
    try {
      const r = await fleet.ghostVerb('link', { project: pick.project, name: name.trim(), color });
      onMade(r.ghost.slug);   // its chat opens, which is the answer
    } catch (x) { setErr(x.message || String(x)); setBusy(false); }
  };
  const rows = data?.sessions || [];
  return (
    <Modal sheet title={t('ghosts.link.from')} onClose={onClose}>
      <form class="ghost-form ghost-link" onSubmit={go} noValidate>
        {pick ? (
          <div class="ghost-form-body" key="look">
            <p class="ghost-link-say">{t('ghosts.link.of', { project: pick.project_name })}</p>
            <NameColor name={name} setName={setName} color={color} setColor={setColor} />
            <p class="ghost-link-say muted">{t('ghosts.link.keeps')}</p>
          </div>
        ) : (
          <div class="ghost-form-body" key="pick">
            <p class="ghost-link-say">{t('ghosts.link.pick')}</p>
            {error ? <p class="err" role="alert">{error.message} <button type="button" class="link-btn" onClick={reload}>{t('phone.retry')}</button></p>
              : !data ? <Skeleton shape="lines" n={3} />
              : rows.length ? (
                <ul class="ghost-routines ghost-link-list" aria-label={t('ghosts.link.list')}>
                  {rows.map(s => (
                    <li key={s.project}>
                      <button type="button" class="ghost-link-row" onClick={() => choose(s)}>
                        <span class="ghost-link-name">{s.project_name}</span>
                        <span class="ghost-link-st small"><span class={`ghost-st c-${st(s.status).color}`}>{st(s.status).label}</span>{s.age != null ? <span class="muted">{ago(s.age)}</span> : null}</span>
                        <Icon name="chevron" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <div class="ghost-link-none"><p>{t('ghosts.link.none')}</p><p class="muted small">{t('ghosts.link.noneHint')}</p></div>}
          </div>
        )}
        <footer>
          <p class="err grow" role="alert">{err}</p>
          {pick ? <Btn onClick={() => { setPick(null); setErr(''); }} disabled={busy}>{t('common.back')}</Btn> : <Btn onClick={onClose}>{t('common.cancel')}</Btn>}
          {pick ? <Btn kind="primary" type="submit" disabled={busy || !name.trim()} aria-busy={busy ? 'true' : undefined}>{busy ? t('ghosts.link.making') : t('ghosts.link.make')}</Btn> : null}
        </footer>
      </form>
    </Modal>
  );
}

// ITS EDIT: what is this link's own, and the way back. Turning it back is one tap and asks nothing, because
// nothing is lost: the session does not stop, and the same sheet makes it a ghost again.
export function LinkedSettings({ ghost, onClose, onDone, onGone }) {
  const fleet = useFleet();
  const [name, setName] = useState(ghost.name);
  const [color, setColor] = useState(ghost.color);
  const [about, setAbout] = useState(ghost.about || '');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const run = async (what, verb, body, then) => {
    if (busy) return;
    setBusy(what); setErr('');
    try { then(await fleet.ghostVerb(verb, { slug: ghost.slug, ...body })); }
    catch (x) { setErr(x.message || String(x)); setBusy(''); }
  };
  const save = (e) => { e.preventDefault(); if (name.trim()) run('save', 'link-edit', { patch: { name: name.trim(), color, about: about.trim() } }, () => onDone()); };
  const back = () => run('back', 'unlink', {}, () => { toast(t('ghosts.link.undone', { name: ghost.name }), 'good'); onGone(); });
  return (
    <Modal sheet title={t('ghosts.form.editTitle', { name: ghost.name })} onClose={onClose}>
      <form class="ghost-form ghost-link" onSubmit={save} noValidate>
        <div class="ghost-form-body">
          <NameColor name={name} setName={setName} color={color} setColor={setColor} />
          <label class="field">
            <span>{t('ghosts.form.role')}</span>
            <input class="ghost-about" value={about} maxLength={LIMITS.about} autoComplete="off" placeholder={t('ghosts.link.of', { project: ghost.project_name })} onInput={(e) => setAbout(e.currentTarget.value)} />
          </label>
          <p class={`ghost-link-say ${notAsked(ghost) ? 'is-off' : 'muted'}`}>{t(notAsked(ghost) ? 'ghosts.link.notAsked' : 'ghosts.link.keeps')}</p>
          <div class="ghost-danger ghost-link-back">
            <Btn onClick={back} disabled={!!busy} aria-busy={busy === 'back' ? 'true' : undefined}>{t('ghosts.link.back')}</Btn>
            <span class="muted small">{t('ghosts.link.backHint')}</span>
          </div>
        </div>
        <footer>
          <p class="err grow" role="alert">{err}</p>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={!!busy || !name.trim()} aria-busy={busy === 'save' ? 'true' : undefined}>{busy === 'save' ? t('ghosts.form.saving') : t('ghosts.form.save')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

// WHERE ITS CHAT WOULD BE, when its session is not open or its fleet did not answer. There is no Start: the
// session is its project's to open, and what is opened there under its name is what this row then shows. In
// Ghosts-only its button is the same address, and that one is answered with the way there (mode.jsx Elsewhere).
export function LinkedAway({ g }) {
  const fleet = useFleet();
  const closed = g.status === 'closed', at = `/p/${encodeURIComponent(g.project)}`, project = g.project_name;
  return (
    <div class="ghost-stopped" aria-live="polite">
      <Ship state="idle" size={64} hull={g.color} />
      <p>{t(closed ? 'ghosts.link.closedSay' : 'ghosts.link.unknownSay', { name: g.name })}</p>
      <p class="muted small">{t(closed ? 'ghosts.link.closedHint' : 'ghosts.link.unknownHint', { project })}</p>
      {closed ? <Btn kind="primary" onClick={() => fleet.go(at)}>{t('ghosts.link.open', { project })}</Btn> : null}
    </div>
  );
}
