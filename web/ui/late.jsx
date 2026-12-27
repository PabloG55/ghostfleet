// web/ui/late.jsx — THE COMPUTER HAS NOT ANSWERED, before there is an app to say it in: the gate's card (gate.jsx) with
// the sentence and a Try again (unread.jsx). Two reads can hold the app back, and neither has a time limit: is the sign-in
// this page holds still good (web/src/phone.jsx), and which app does the person use (mode.jsx). Nobody can tell a page
// left empty by one of them from an app that is broken, so past LATE_MS it is said. The read goes on under it.
import { Gate, LangToggle } from './gate.jsx';
import { Unread } from './unread.jsx';
import { t } from './i18n.js';

const LATE_MS = 5000;
export const later = (f) => setTimeout(f, LATE_MS);

// `ask` asks anew, beside the one still out. The button comes back after LATE_MS whatever becomes of it: this one may
// never be answered either.
export function LateGate({ name, sub, ask }) {
  return <Gate name={name} sub={sub} top={<LangToggle />}>
    <Unread say={t('phone.offlineNever')} retry={() => Promise.race([ask(), new Promise(later)])} /></Gate>;
}
