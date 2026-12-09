// web/ui/pick-lang.js — which of our two languages a browser's language string means.
//
// Its own file because two pages ask it and only one of them wants the catalogs: the phone client
// (web/ui/i18n.js, which re-exports this) and the relay's bootstrap (web/relay/src/words.js), whose
// page is the phone's trust anchor and so stays small. One rule, said once: a second copy would
// disagree about some tag sooner or later, and the person would see a page in one language around
// a frame in the other.
//
// 'es', 'es-MX', 'es_AR' → es; anything else, including nothing, → en.
export const pickLang = (s) => (/^es(\b|[-_])/i.test(String(s || '').trim()) ? 'es' : 'en');
