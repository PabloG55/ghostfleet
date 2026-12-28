// Administration: one page with a tab per section, only for global admins. A section is a file
// beside this one (admin/<section>.jsx) and one row in SECTIONS; the route is #/admin/<id>.
// The server answers /api/admin/* with 404 to anyone else, so hiding the link is courtesy,
// not the control.
import { Users } from './users.jsx';
import { AiAccount } from './ai.jsx';
import { UsageAdmin } from './usage.jsx';
import { License } from './license.jsx';
import { People } from './people.jsx';
import { AiSpaces } from './ai-spaces.jsx';
import { t } from '../i18n.js';
import { worded } from '../../../shared/i18n/index.js';

export const SECTIONS = Object.values(worded({
  users: { id: 'users', View: Users },
  ai: { id: 'ai', View: AiAccount },
  usage: { id: 'usage', View: UsageAdmin },
  license: { id: 'license', View: License },
}, 'admin'));

// Spaces mode (GFW_SPACES=1): the same tabs over a company where each person has a space. Users
// invites and deactivates (people.jsx), AI account holds the company key and the monthly caps
// (ai-spaces.jsx). Usage is not a tab: its numbers are the shared fleet's, which spaces mode does
// not have, and a person's own are on their row in Users.
export const SPACES_SECTIONS = Object.values(worded({
  users: { id: 'users', View: People },
  ai: { id: 'ai', View: AiSpaces },
  license: { id: 'license', View: License },
}, 'admin'));

export function Admin({ ctx, section }) {
  if (ctx.me.role !== 'admin') return <div class="page narrow"><h1>{t('admin.noPage')}</h1></div>;
  // A hosted server has no key that pays for everybody, so no page for it (server/people.mjs).
  const list = !ctx.spaces ? SECTIONS : ctx.hosted ? SPACES_SECTIONS.filter(s => s.id !== 'ai') : SPACES_SECTIONS;
  const cur = list.find(s => s.id === section) || list[0];
  return (
    <div class="page admin">
      <header class="page-head"><div><h1>{t('nav.admin')}</h1><p class="muted">{t(ctx.spaces ? 'spaces.admin.sub' : 'admin.sub')}</p></div></header>
      <div class="tabs admin-tabs" role="tablist">
        {list.map(s => <a key={s.id} role="tab" aria-selected={s === cur} class={s === cur ? 'on' : ''} href={`#/admin/${s.id}`}>{s.label}</a>)}
      </div>
      <cur.View ctx={ctx} />
    </div>
  );
}
