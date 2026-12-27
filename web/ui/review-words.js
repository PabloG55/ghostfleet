// Where a recorded run stands, in the reader's language, for the list of reviews here and in the phone app. The computer
// says it as a label in English (lib/shots.mjs runState): "approved", "2 unreviewed". The label is read, and no field was
// added for it, so that what a paired computer from before this says is in the reader's words too. One that is not known
// here is shown as it came.
import { t } from './i18n.js';
const ONE = { approved: 'phone.run.approved', rejected: 'phone.run.rejected', unreviewed: 'phone.run.unreviewed' };
const MANY = { unreviewed: 'phone.run.left', problem: 'phone.run.problem', flagged: 'phone.run.flagged' };
export function runWords(label) {
  const [, n, word] = /^(?:(\d+) )?([a-z]+)$/.exec(label || '') || [], says = n ? MANY : ONE;
  return Object.hasOwn(says, word) ? t(says[word], { n: Number(n) }) : label || '';
}
