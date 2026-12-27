// WHY A READ FAILED, IN WORDS. What was thrown is "Failed to fetch", the browser's own, or an address and its status,
// which name neither the project nor what is wrong with it. An answer with no reason in it has one by its status, and no
// answer at all is a computer that is not there. A reason the server gave in words is kept.
import { t } from './i18n.js';

const RAW = /HTTP \d{3}|^error \d{3}$/;
export const whyRead = e => e.status === 429 ? t('chat.slowDown') : !e.status ? t('chat.offline')
  : !RAW.test(e.message) ? e.message : t(e.status === 400 || e.status === 404 ? 'phone.whyGone' : 'phone.whyFailed');
