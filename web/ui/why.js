// WHY A READ FAILED, IN WORDS. What was thrown is "Failed to fetch", the browser's own, or an address and its status,
// which name neither the project nor what is wrong with it. An answer with no reason in it has one by its status, and no
// answer at all is a computer that is not there. A reason the server gave in words is kept: a write it refused carries its
// answer (`body`) and no status.
import { t } from './i18n.js';

const RAW = /HTTP \d{3}|^error \d{3}$/;
//   `gone` is what a 400 or a 404 says: of one project's read, that the project is not there.
export const whyRead = (e, gone = 'phone.whyGone') => e.status === 429 ? t('chat.slowDown') : !e.status && !e.body ? t('chat.offline')
  : !RAW.test(e.message) ? e.message : t(e.status === 400 || e.status === 404 ? gone : 'phone.whyFailed');
// WHAT COULD NOT BE READ, AND WHY, for a page to say (unread.jsx draws it). '' while nothing failed.
export const notRead = (what, e) => (e ? t(what, { why: whyRead(e, 'phone.whyFailed') }) : '');
export const notReadProject = (project, e) => (e ? t('project.readFailed', { project, why: whyRead(e) }) : '');
