// web/ui/late.jsx — THE COMPUTER HAS NOT ANSWERED, before there is an app to say it in: the gate's card (gate.jsx) with
// the sentence and a Try again (unread.jsx). One read holds the app back, and it has no time limit: is the sign-in this
// page holds still good (web/src/phone.jsx). Until it is answered there is nothing to show, and nobody can tell a page left
// empty by it from an app that is broken, so past LATE_MS it is said. The read goes on under it. Which app the person uses
// (mode.jsx) is read after it and holds nothing back: past the same LATE_MS the app opens as it was seen last.
import { Gate, LangToggle } from './gate.jsx';
import { Unread } from './unread.jsx';
import { t } from './i18n.js';

const LATE_MS = 5000;
export const later = (f) => setTimeout(f, LATE_MS);

// `ask` asks anew, beside the one still out. The button comes back after LATE_MS whatever becomes of it: this one may
// never be answered either. The lock says it on its own card (web/src/lock.jsx): what else is on that one stays.
export function Late({ ask }) {
  return <Unread say={t('phone.offlineNever')} retry={() => Promise.race([ask(), new Promise(later)])} />;
}
export function LateGate({ name, sub, ask }) {
  return <Gate name={name} sub={sub} top={<LangToggle />}><Late ask={ask} /></Gate>;
}
