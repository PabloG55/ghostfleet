// web/ui/ghost-waits.js — what waits on the owner across every ghost, from the roster's own answer
// (/api/ghosts, lib/ghosts.mjs view). Framework-free, so the suite asks it directly.
//
// ONE FUNCTION, because three places say it: the Ghosts page's own list, the count on the way in to
// that list, and the Queue. Each working it out for itself is how a list comes to say three beside
// a badge that says four.
//
// AN ITEM LEAVES WHEN THE GHOST STOPS WAITING ON THE OWNER, AND FOR NO OTHER REASON: a question is
// answered, a held call is answered, Claude's own question before a start is, the sign-in is done, the text
// arrived, or the ghost is gone.
// Nothing here reads a clock to drop one. `at` orders the list and says how long it has waited.
//   `waiting` and `waitingFor` on a ghost are the machine's memory running out, which is nobody's
// to answer, so they are not read here. Neither is `status`, except for a sign-in: it says one thing
// at a time, and a ghost can hold a question and a call at once.

// A ghost still being introduced has no session yet: it is asking its first questions.
export const introducing = (g) => !!g.setup && g.setup.step !== 'done';
// The line its introduction ends on. It says that it is on what it was asked only once it has been told that:
// `begins` is there until then (lib/ghosts.mjs setupOf), while its session starts, and for as long as Claude waits
// for its owner's answer or for a sign-in.
export const introEnd = (g) => {
  if (g.setup.begins && g.opening?.state === 'asking') return 'ghosts.intro.afterAnswer';
  if (g.setup.begins && g.signin) return 'ghosts.intro.afterSignin';
  return !g.setup.role ? 'ghosts.intro.done' : g.setup.begins ? 'ghosts.intro.got' : 'ghosts.intro.doneTask';
};
// Its address: the bare slug here, `<slug>@<key>` on a paired machine (ghosts.jsx, fleet-serve GHOSTS).
export const idOf = (g) => (g && g.host_key ? `${g.slug}@${g.host_key}` : g ? g.slug : '');
// The list's own address under #/ghosts. A slug starts with a letter (lib/ghosts-model.mjs SLUG_OK),
// so no ghost can ever be the one this opens.
export const WAITS = '_waiting';
const INTRO = ['name', 'color', 'role'];

// `anchor` is the row of the ghost's chat the item is (session.jsx data-k), or '' when that chat
// opens on it by itself: an introduction opens at the question it is on, Claude's own question comes
// up over it, a sign-in's button is in the page's own header or in the place of the chat, and a ghost
// waiting for a text is at work, at the end of what it has said.
export function ghostWaits(data) {
  const out = [];
  for (const g of data?.ghosts || []) {
    const ghost = idOf(g);
    const add = (kind, key, at, anchor, more = {}) => out.push({ key: `${ghost}/${key}`, kind, ghost, g, at: Number(at) || 0, anchor, ...more });
    if (introducing(g)) {
      const i = Math.max(0, INTRO.indexOf(g.setup.step)), at = g.setup.at || [];
      add('intro', 'intro', at[i] || at[at.length - 1] || g.created, '', { step: INTRO[i] });
    }
    for (const x of g.asks || []) if (!x.answered) add('ask', `ask-${x.id}`, x.at, `ask-${x.id}`, { ask: x });
    for (const h of g.holds || []) if (!h.state) add('hold', `hold-${h.id}`, h.at, `hold-${h.id}`, { hold: h });
    // Claude's own question, which stands before its first prompt (lib/ghosts.mjs opening). A No leaves `opening`
    // there with its state: that ghost is stopped, and waits on nobody.
    if (g.opening?.state === 'asking') add('opening', 'opening', g.opening.at, '');
    if (g.signin || g.status === 'signin') add('signin', 'signin', g.signin?.at, '');
    if (g.sms) add('sms', 'sms', g.sms.at, '');
  }
  // The longest wait first, as the leads' own items are listed. One with no time goes last.
  return out.sort((a, b) => (a.at || Infinity) - (b.at || Infinity) || (a.key < b.key ? -1 : 1));
}

// Where an item opens: its ghost's chat, at its own row when it has one (app.jsx SCREENS.ghosts).
export const waitRoute = (w) => `/ghosts/${encodeURIComponent(w.ghost)}${w.anchor ? `/at/${encodeURIComponent(w.anchor)}` : ''}`;

// The paired machines that did not answer: what waits there is not in any list, and is not nothing.
export const awayHosts = (data) => (data?.hosts || []).filter(h => !h.self && h.online === false);
