// WHETHER WORDS ARE IN A SESSION ALREADY, asked before they are sent there a second time. A lost answer to a send is
// not a lost send: a request marked "did not arrive" and a message marked "not sent" may both be there, and trying
// again gave the session the same words twice. So they are looked for first, in what was said there and in what waits
// its turn, and sent only when they are in neither.
//   A LOOK THAT CANNOT TELL SENDS NOTHING. arrivedAt() throws when a read fails, and when the server shows less of the
// conversation than the look needs, and whoever asked says so (`look.failed`) and leaves the words where they are.
//   What it cannot see: words typed into a turn that was running, which some agents never write down as the person's,
// and a session whose conversation the server cannot find. That one reads as empty, as a new one does, and a first
// message a new session refused has to be able to go.
import { t } from './i18n.js';
import { whyRead } from './why.js';

const plain = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const LOOK = 200;          // messages a read; the session's own page asks for 20
export const SKEW_S = 30;  // this device's clock against the server's, for a `since` this device wrote down

// When these words arrived there, by the server's clock, or 0. `since` is the earliest they can have; `seen` and
// `seenQ` are what was there before them, as outbox.js keeps it, so that the same words said earlier are not taken for
// these. `bare` takes off what was put around them on the way. `skip` is how many of the same words since then are
// known to be other messages, and with `queue` false what still waits its turn is no answer.
export async function arrivedAt(fleet, project, session, words, { since, seen = [], seenQ = [], skip = 0, queue = true }, bare = (s) => s) {
  const want = plain(words);
  const is = (text, at, had) => at >= since && plain(bare(text)) === want && !had.includes(`${at}:${plain(text)}`);
  const tooFar = () => Object.assign(new Error(t('look.tooFar')), { status: 200 });
  for (let before = null; ;) {
    const page = await fleet.session(project, session, before, { limit: LOOK });
    const said = page.messages || [];
    // A page mark that is no longer in what the server reads is answered with the newest page, over and over.
    if (before != null && (!said.length || said[said.length - 1].ts > Number(before))) throw tooFar();
    const hits = said.filter(m => m.role === 'user' && is(m.text, Number(m.ts) || 0, seen));
    if (hits.length > skip) return Number(hits[skip].ts);
    // Those of a page's first second are on the page before it too, and counted there.
    skip -= hits.filter(m => m.ts !== said[0].ts).length;
    const queued = queue && before == null && (page.queued || page.queue || []).find(q => is(q.text, Number(q.at) || 0, seenQ));
    if (queued) return Number(queued.at);
    if (!said.length || said[0].ts < since) return 0;
    if (!page.next_before) {
      // The start of what the server reads of a long conversation, and not the start of the conversation.
      if (page.window_truncated) throw tooFar();
      return 0;
    }
    // From the first message of another second: a page ends at the first one of the second it is given, and would
    // leave out the ones that share it.
    const next = String((said.find(m => m.ts !== said[0].ts) || { ts: page.next_before }).ts);
    if (next === before) throw tooFar();
    before = next;
  }
}
// A SEND HAS NO TIME LIMIT, and nor has a read: one whose line died may never be answered, and whatever waits on it
// waits until the page is reloaded. Past three minutes, as long as a request is taken to be on its way (web/src/
// tasks.js STUCK_S, and the team server's), it is given up on as one whose answer was lost (`unconfirmed`). Nothing
// is sent again for that, and an answer that still comes is not listened to.
export const LIMIT_MS = 180e3;
export function inTime(call) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(t('chat.offline')), { unconfirmed: true })), LIMIT_MS); });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}
export const lookFailed = (e) => t('look.failed', { why: whyRead(e) });
