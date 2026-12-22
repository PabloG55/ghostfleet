// Sessions stopped on Claude Code's "This session belongs to another organization" dialog
// (lib/org-dialog.mjs): the Queue's card, one per profile, and what the owner does on the dialog,
// which a session's own prompt card shows too.
//
// NO BUTTON ANSWERS IT. Nothing here presses a key on that dialog: Enter on the row it starts on and
// Esc both close the session, and the rows that go on share the conversation with the other
// organization. So the card says which row, in the dialog's own words, for the owner to pick at the
// computer.
import { STATUS, splitAddr } from './ui.jsx';
import { t } from './i18n.js';
import { CardStatePill, joinMeta } from './phone-screen.jsx';
import { orgGroups } from './queue-filter.js';

// The two accounts are what the dialog itself says (orgAsk), and a name that could not be read whole
// is an ellipsis. Which login the profile is on now is not said: a dialog can outlive the switch
// that drew it, and the row to look for is the one on the pane.
export function OrgSteps({ org }) {
  const { row = '', from = '', to = '' } = org || {};
  return <ol class="org-steps">{(row === 'keep' ? [t('org.keep', { from: from || '…', to: to || '…' }), t('org.keepNext')]
    : row === 'copy' ? [t('org.copy', { to: to || '…' })] : row === 'confirm' ? [t('org.confirm')] : [t('org.unread')])
    .map(s => <li key={s}>{s}</li>)}</ol>;
}
// A GROUP IS ITS SESSIONS, THEN WHAT TO DO IN THEM, with a line between groups and none inside one. The
// other way round, the last name of a group stood right above the next group's steps and read as their
// heading, and its owner would have picked a row for the wrong session.
export function OrgStoppedCard({ row, one = false }) {
  const n = row.sessions.length;
  return <article class={`card extra-card s-${STATUS['need-you'].color} org-stopped`} data-org={row.id}>
    <CardStatePill status="need-you" /><h3>{t(n === 1 ? 'phone.orgStopped.one' : 'phone.orgStopped', { n })}</h3>
    {one ? null : <p>{joinMeta(row.profile, row.host || t('phone.thisHost'))}</p>}
    <p>{t('org.say')}</p>
    {orgGroups(row.sessions).map(g => <section key={g.key} class="org-group">
      <ul class="org-list">{g.sessions.map(s => <li key={`${s.project}/${s.session}`}>
        <a href={`#/p/${encodeURIComponent(s.project)}/s/${encodeURIComponent(s.session)}`}><b>{s.session}</b> <span class="muted">{splitAddr(s.project)[0]}</span></a></li>)}</ul><OrgSteps org={g} /></section>)}
    <p class="muted">{row.sessions.some(s => s.row === 'keep') ? `${t('org.remembers')} ` : ''}{t('org.sharesEach')}</p>
  </article>;
}
