// lib/ghost-forms.mjs — A LONG FORM, FROM ITS FIRST FIELD TO ITS LAST, in a ghost's browser
// (lib/ghost-browser.mjs, docs/ghosts/browser.md §2 and §4).
//
// A ghost was filling a long application. Its pages ended their session several times while it waited for
// its owner to answer, each time everything it had typed was gone, and nothing it was told said why: an
// ended page read as one more page, a page that came back empty as a page it had not filled yet, and a
// 403 for an old token as a site that had turned the browser away. Three things are here, and no page is
// touched by any of them:
//   what a page says about its session (sessionSaid): that it is about to end, that it has, that a form
//     was too old when it was sent. Words of the page, read as data: what comes out is one of three
//     kinds, and what the ghost is told is written here, never the page's own words;
//   whether what goes into a field is private (privateOf): a card, an identity number, a password. One
//     that cannot be told is private too;
//   what the ghost put into each form (Filled), for `refill` to put back.
//
// WHAT IS REMEMBERED, AND FOR HOW LONG. In this process's memory and nowhere else: never a file, a log or
// a request. By the exact origin (scheme, host and port) of the frame it was typed in, and only for that
// one. From the browser's start until `done`, until it closes by itself, or until the session ends: the
// life of the values a sign-in filled (lib/ghost-browser.mjs forget). Of a private field only its name is
// kept, so the ghost can be told that it has to be typed again; never what it held, nor how long it was.
//   NOTHING IS TICKED OR PRESSED AGAIN. A radio, a checkbox and a choice from a list the page draws are
// named, for the ghost to press as it would any other, asked of the guard each time. Which checkbox is an
// answer and which accepts terms cannot be told from its words in every language, so none is.

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const wordsOf = (s) => fold(String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2')).split(/[^a-z0-9]+/).filter(Boolean);

// ── what a page says of its session ──────────────────────────────────────────────────────────
// Read in the page, in the browser's own world of it: its status, its title, its first headings, what it
// says as an alert, and each button that offers to stay, with the words of the box around it.
export const SESSION_FN = `function (stay) {
  const seen = (el) => { try { return el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }); } catch { return el.getClientRects().length > 0; } };
  const roots = [document];
  for (let i = 0; i < roots.length && i < 100; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (css) => roots.flatMap((r) => [...r.querySelectorAll(css)]).filter(seen);
  const words = (el, n) => String(el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, n);
  const re = new RegExp(stay, 'i'), asks = [];
  for (const b of all('button, a[href], [role="button"], input[type="button"], input[type="submit"]')) {
    const name = words(b, 80);
    if (!re.test(name.normalize('NFD').replace(/[\\u0300-\\u036f]/g, ''))) continue;
    let box = b;
    for (let up = 0; up < 6 && box.parentElement && box.parentElement !== document.body && words(box.parentElement, 700).length < 600; up++) box = box.parentElement;
    asks.push({ name, text: words(box, 600) });
    if (asks.length === 4) break;
  }
  const body = document.body ? String(document.body.innerText || '') : '';
  globalThis.__gfDoc = globalThis.__gfDoc || String(Math.random()).slice(2);
  return { doc: globalThis.__gfDoc, status: performance.getEntriesByType('navigation')[0]?.responseStatus || 0, title: String(document.title || '').slice(0, 200),
    heads: all('h1, [role="heading"][aria-level="1"]').slice(0, 4).map((el) => words(el, 200)),
    alerts: all('[role="alert"], [role="alertdialog"], [role="dialog"], dialog[open]').slice(0, 6).map((el) => words(el, 400)),
    text: body.length <= 1500 ? body.replace(/\\s+/g, ' ').trim() : '', asks };
}`;
// A button that keeps a session open, in English and Spanish, as fold leaves it.
export const STAY = '\\b(stay (signed|logged) ?(in|on)|stay connected|keep me (signed|logged) ?in|(continue|extend|keep|renew|resume) (my |the |your )?session|i.?m still here|yes,? i.?m here|still here'
  + '|(continuar|extender|mantener|renovar|seguir en) (la |mi |tu |su )?sesion|seguir conectad[oa]|permanecer conectad[oa]|sigo aqui)\\b';
// Words that say a session is on its way out, looked for only around such a button.
const ENDING = /\b(session|sesion)\b.{0,80}\b(expir|end|time|clos|cadu|cerr|termin|finaliz)|\b(sign|log)(ged|ed|ging|ing)? you (out|off)|\b(signed|logged) (out|off)\b|inactiv|still there|sigues? ahi|sigue ahi/;
// Words that say it has ended. A statement about this page, in the past: a help page that says when a
// session ends, or asks what to do if one did, says none of these.
const THING = '(session|page|form|token|log ?-?in|sign ?-?in)', COSA = '(sesion|pagina|formulario|solicitud|token)';
const ENDED = [
  new RegExp(`\\b${THING} (has |have |had |is |was )?(been )?(now |already |just )?(expired|ended|timed ?-?out|closed (due to|because of|after|for) )`),
  new RegExp(`\\bexpired ${THING}\\b`), /\bsession (expired|time ?-?out)\b/, /\bwe('ve| have)? (ended|closed) your session\b/,
  /\b(you('ve| have| were| are)|we('ve| have)?) (been )?(now )?(automatically )?(signed|logged) (you )?(out|off)\b/,
  new RegExp(`\\b${COSA} (ya )?(se )?(ha |esta |fue )?(sido )?(expirad[oa]|expiro|caducad[oa]|caduco|finalizad[oa]|finalizo|terminad[oa]|termino|cerrad[oa] por)\\b`),
  /\b(se )?(ha |hemos )?(cerrado|cerro|cerramos) (tu|su|la) sesion\b/,
];
const UNSURE = /\b(if|when|whenever|before|after|once|unless|until|what|how|why|si|cuando|antes|despues|hasta)\b/;
export const saysEnded = (s) => fold(s).split(/(?<=[.!?])\s+/).some((line) => {
  if (line.endsWith('?')) return false;
  for (const re of ENDED) { const m = re.exec(line); if (m && !UNSURE.test(line.slice(0, m.index))) return true; }
  return false;
});
// Words that say a form was refused for its own token and not for who sent it.
const TOKEN = /\b(csrf|xsrf|(security |form('s)? |request |verification )?token|session|sesion)\b.{0,60}\b(missing|incorrect|invalid|mismatch|expired|not (valid|match)|could not be verified|failed|falta|no valid|invalid|incorrect|expir|caduc)|\b(missing|invalid|incorrect|expired|bad)\b.{0,30}\b(csrf|xsrf|token|session)\b/;
// What a page says of its session, from SESSION_FN: 'ending' with the `button` that offers to stay, 'ended',
// 'token' (what was sent was refused because the page it came from was old), or null. A 403 is a token's
// only when its few words say so and none says access was denied: any other is a site that said no, which
// lib/ghost-browser.mjs wall answers.
export function sessionSaid(p) {
  if (!p || typeof p !== 'object') return null;
  const ask = (p.asks || []).find((a) => ENDING.test(fold(a.text)));
  if (ask) return { kind: 'ending', button: ask.name };
  const said = [p.title, ...(p.heads || []), p.text];
  if (p.status >= 400 && p.status !== 429 && !/\baccess (is |was )?denied\b|\bblocked\b/.test(fold(said.join(' | '))) && said.some((s) => TOKEN.test(fold(s)))) return { kind: 'token' };
  if (p.status === 419 || p.status === 440) return { kind: 'token' };
  return [p.title, ...(p.heads || []), ...(p.alerts || [])].some(saysEnded) ? { kind: 'ended' } : null;
}

// ── what is private ──────────────────────────────────────────────────────────────────────────
const CARD = new Set(['card', 'tarjeta', 'cc', 'ccnum', 'cardnumber', 'cvv', 'cvv2', 'cvc', 'csc', 'pan']);
const IDENTITY = new Set(['ssn', 'itin', 'ein', 'tin', 'sin', 'nin', 'passport', 'pasaporte', 'cedula', 'dni', 'nif', 'nie', 'ruc', 'rut', 'curp', 'rfc', 'cpf', 'cnpj',
  'licence', 'license', 'licencia', 'identity', 'identidad', 'identification', 'identificacion', 'uscis', 'alien', 'visa', 'medicare', 'medicaid']);
const ACCOUNT = new Set(['iban', 'routing', 'swift', 'account', 'cuenta', 'clabe']);
const SECRET = new Set(['password', 'passwd', 'pwd', 'contrasena', 'clave', 'pin', 'passcode', 'passphrase', 'secret', 'secreto', 'secreta', 'token', 'seed', 'otp', 'maiden', 'apikey']);
const PHRASES = [[/\b(social security|seguro social|national insurance|security number)\b/, 'an identity number'],
  [/\b(tax(payer)?|national|government|gov|state|student|employee|member|patient|voter|document|documento|personal) ?(id|identifier|number|no|numero|num)\b/, 'an identity number'],
  [/\b(id|document|documento) (number|numero|num|no|card)\b|\b(numero|num|no) de (identidad|identificacion|documento|cedula|seguro)\b/, 'an identity number'],
  [/\b(security (code|question|answer|word)|pregunta de seguridad|palabra secreta|api key)\b/, 'a secret']];
// Whether what a field is called says it is private: what it is, in words, or ''. `label` is what a person
// reads (its label, its hint); `attrs`, what the page calls it. An `id` in a label is an identity, and one
// that starts a page's own name for a field ("id_email") is how some sites write every name they have.
export function privateName({ label = '', attrs = [], autocomplete = '' } = {}) {
  if (/\bcc-/i.test(autocomplete)) return 'a card number';
  if (/\b(one-time-code|current-password|new-password)\b/i.test(autocomplete)) return 'a secret';
  for (const [i, s] of [label, ...attrs].entries()) {
    const ws = wordsOf(s), line = ws.join(' ');
    if (ws.some((w) => CARD.has(w))) return 'a card number';
    if (ws.some((w) => IDENTITY.has(w))) return 'an identity number';
    if (ws.some((w) => ACCOUNT.has(w))) return 'an account number';
    if (ws.some((w) => SECRET.has(w))) return 'a secret';
    for (const [re, what] of PHRASES) if (re.test(line)) return what;
    if (ws.some((w, n) => w === 'id' && (i === 0 || n > 0))) return 'an identity number';
  }
  return '';
}
const luhn = (d) => { let n = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9; } n += x; } return n % 10 === 0; };
const DATE = /^(\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-](\d{4}|\d{2}))$/;
// What is written in a field, by its shape: `sure` is a card's or an identity number's own shape, and the
// other is any long number, or letters and digits together, that nothing says is something else.
export function privateText(text, { phone = false, amount = false } = {}) {
  const s = String(text ?? '').trim(), runs = s.replace(/(?<=\d)[ .\u2010-\u2015/-](?=\d)/g, '').match(/\d{7,}/g) || [];
  if (runs.some((d) => d.length >= 13 && d.length <= 19 && luhn(d))) return { what: 'a card number', sure: true };
  if (/(^|[^\d-])\d{3}[ -]\d{2}[ -]\d{4}(?![\d-])/.test(s)) return { what: 'an identity number', sure: true };
  if (DATE.test(s) || /^[^\s@]+@[^\s@]+$/.test(s) || /^\D{0,3}\d{1,9}\.\d{2}$/.test(s)) return null;
  if (phone && /^[+()\d .x-]{5,24}$/i.test(s)) return null;
  if (amount && /^\D{0,3}[\d,.' ]{1,15}\D{0,4}$/.test(s)) return null;
  if (runs.length || s.split(/\s+/).some((w) => /^[A-Za-z0-9-]{8,}$/.test(w) && /[A-Za-z]/.test(w) && (w.match(/\d/g) || []).length >= 4)) return { what: 'a number that could be private', sure: false };
  return null;
}
const PHONE = new Set(['phone', 'telephone', 'tel', 'mobile', 'cell', 'cellphone', 'fax', 'whatsapp', 'telefono', 'movil', 'celular']);
const AMOUNT = new Set(['income', 'salary', 'amount', 'price', 'total', 'cost', 'budget', 'rent', 'wage', 'wages', 'ingreso', 'ingresos', 'salario', 'sueldo', 'monto', 'valor', 'precio', 'renta']);
// Whether what goes into a field is private: { what, sure } or null. `sure` is by what the field is called
// or a shape nothing else has: that text goes to no log either. The other is one nobody could tell, a field
// with no name at all included, which is not remembered.
//   A FIELD THAT ASKS FOR A PHONE BY ITS TYPE ALONE IS NOT ONE: `type=tel` is how a page gets the number
// pad for a card or an identity number.
export function privateOf(field, text) {
  const { label = '', attrs = [], autocomplete = '' } = field || {};
  const named = privateName({ label, attrs, autocomplete });
  if (named) return { what: named, sure: named !== 'an account number' };
  const ws = [label, ...attrs].flatMap(wordsOf);
  const shape = privateText(text, { phone: /\btel\b/i.test(autocomplete) || ws.some((w) => PHONE.has(w)), amount: ws.some((w) => AMOUNT.has(w)) });
  if (shape) return shape;
  return ws.length ? null : { what: 'a field with no name', sure: false };
}
// A tick that accepts something, by its words: the ghost is told it is the owner's to say again.
export const accepts = (name) => /\b(accept|agree|consent|authori[sz]e|certify|attest|declare|terms|conditions|sign|signature|acepto|aceptar|acuerdo|autorizo|consiento|certifico|declaro|terminos|condiciones|firma|firmo)\b/.test(fold(name));

// ── a field, as it can be found again ────────────────────────────────────────────────────────
export const DOC_FN = `function () { return (globalThis.__gfDoc = globalThis.__gfDoc || String(Math.random()).slice(2)); }`;
// Every field of a frame that holds an answer, through its open shadow roots; then what each is, in the
// same order. `nth` counts those that are the same in everything else. `doc` is a mark this tool's own
// world of the document keeps, which no script of the page can see: another document has another.
export const ANSWERS_FN = `function () {
  const NOT = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden', 'password'];
  const out = [];
  const visit = (root) => { for (const el of root.querySelectorAll('*')) {
    if ((el instanceof HTMLInputElement && !NOT.includes(String(el.type).toLowerCase())) || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      || (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable))) out.push(el);
    if (el.shadowRoot) visit(el.shadowRoot); } };
  visit(document);
  return out;
}`;
export const IDENTS_FN = `function (only) {
  const attr = (el, n) => String(Element.prototype.getAttribute.call(el, n) || '').slice(0, 200);
  const text = (el) => { const c = el.cloneNode(true); for (const x of c.querySelectorAll('input, select, textarea, button, script, style')) x.remove(); return c.textContent; };
  const label = (el) => { const by = attr(el, 'aria-labelledby').split(/\\s+/).filter(Boolean).map((id) => el.getRootNode().getElementById?.(id)).filter(Boolean);
    return ((by.length ? by.map(text).join(' ') : '') || attr(el, 'aria-label') || [...(el.labels || [])].map(text).join(' ') || attr(el, 'placeholder') || attr(el, 'title')).replace(/\\s+/g, ' ').trim().slice(0, 200); };
  const val = (el) => { if (el instanceof HTMLSelectElement) return el.selectedIndex >= 0 && el.value !== '' ? el.options[el.selectedIndex].text.replace(/\\s+/g, ' ').trim() : '';
    const p = el instanceof HTMLInputElement ? HTMLInputElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : null;
    return p ? String(Object.getOwnPropertyDescriptor(p, 'value').get.call(el) ?? '') : String(el.innerText ?? ''); };
  globalThis.__gfDoc = globalThis.__gfDoc || String(Math.random()).slice(2);
  const seen = new Map();
  return { doc: globalThis.__gfDoc, origin: location.origin, path: location.pathname, fields: this.map((el) => {
    const f = { label: label(el), name: attr(el, 'name'), id: attr(el, 'id'), tag: el.localName, type: attr(el, 'type').toLowerCase(), autocomplete: attr(el, 'autocomplete'), hint: attr(el, 'placeholder'),
      get: !!el.form && el.form.method === 'get' && el.form.hasAttribute('action'), search: attr(el, 'type').toLowerCase() === 'search' || attr(el, 'role') === 'searchbox' };
    const k = JSON.stringify([f.label, f.name, f.tag, f.type]);
    f.nth = seen.get(k) || 0; seen.set(k, f.nth + 1);
    return only && only !== el ? null : { ...f, value: val(el) };
  }) };
}`;

// A path with the parts that are only this session's taken out (an application's own number), so the same
// page is the same page after the site starts a new one. A step's number stays.
export const pathKey = (p) => String(p || '/').replace(/;[^/]*/g, '').split('/').map((s) => (/^(?=.*\d)[\w.~%-]{6,}$/.test(s) ? '*' : s)).join('/') || '/';
const LIMIT = { entries: 300, text: 20000 };
// The one field of `list` that `e` is: the same in everything, or, when the page now calls it otherwise,
// the only one with its label, or the only one with its name.
function sameAs(e, list) {
  const exact = list.find((f) => f.label === e.label && f.name === e.name && f.tag === e.tag && f.type === e.type && f.nth === e.nth);
  if (exact) return exact;
  for (const k of ['label', 'name']) { const hits = e[k] ? list.filter((f) => f[k] === e[k] && f.tag === e.tag && f.type === e.type) : []; if (hits.length === 1 && e.nth === 0) return hits[0]; }
  return null;
}
export class Filled {
  constructor() { this.clear(); }
  clear() { this.of = new Map(); this.n = 0; }
  get size() { return this.n; }
  // origin → its entries, oldest first. An entry is { kind, path, doc, said, …the field }, where `kind` is:
  //   text     `text` was typed into it (a select's choice too), and `blank` is what it showed when empty
  //   private  `what` it was, and nothing of what went in
  //   pick     `text` is to be picked again from the list of the field `said`
  //   press    a radio or a checkbox (`role`), and whether it was left `on`
  put(origin, e) {
    if (!/^https?:\/\//.test(String(origin))) return;
    const list = this.of.get(origin) || [], path = pathKey(e.path);
    const key = (x) => JSON.stringify([x.path, x.kind === 'press', x.role === 'radio' && x.name ? 'radio' : x.label, x.name, x.tag, x.type, x.nth || 0]);
    const next = { ...e, path }, at = list.findIndex((x) => key(x) === key(next));
    if (at >= 0) { next.blank = next.blank ?? list[at].blank; list[at] = next; } else if (this.n < LIMIT.entries) { list.push(next); this.n++; }
    this.of.set(origin, list);
  }
  drop(origin, e) { const list = this.of.get(origin) || [], path = pathKey(e.path), i = list.findIndex((x) => x.kind !== 'press' && x.path === path && sameAs(x, [e])); if (i >= 0) { list.splice(i, 1); this.n--; } }
  on(origin, path) { const p = pathKey(path); return (this.of.get(origin) || []).filter((e) => e.path === p); }
  any(origin) { return (this.of.get(origin) || []).length > 0; }
  // What a text typed into a field is kept as: itself, or only that it was private.
  typed(origin, { path, doc, said }, field, text, blank = '') {
    const at = { path, doc, said: said || field.label || field.name, label: field.label, name: field.name, tag: field.tag, type: field.type, nth: field.nth, search: field.search || field.get };
    if (!text) return this.drop(origin, { ...at });
    const no = String(text).length > LIMIT.text ? { what: 'too long to keep' } : privateOf({ label: `${field.label} ${field.hint || ''}`, attrs: [field.name, field.id], autocomplete: field.autocomplete }, text);
    this.put(origin, no ? { ...at, kind: 'private', what: no.what } : { ...at, kind: 'text', text: String(text), blank: String(blank || '').length <= 40 ? blank : '' });
  }
  // The entries of this page beside the fields it has now: [{ e, i }], `i` the field's place or -1.
  beside(origin, page) { return this.on(origin, page.path).filter((e) => e.kind !== 'press' && e.kind !== 'pick').map((e) => { const f = sameAs(e, page.fields); return { e, i: f ? page.fields.indexOf(f) : -1 }; }); }
}
// What the ghost is told of a session (sessionSaid's kinds, and 'blank': a page it had filled that came back
// with nothing in it). `kept`: whether anything it typed on this site is remembered; `times`: how often a
// session of this site has ended on it; `again`: it was told of this very page before. Of the page's own words
// only names, quoted and cut: that of the one button, and of the fields it had filled.
const nth = (n) => ({ 2: 'second', 3: 'third' }[n] || `${n}th`);
export function sessionWords({ kind, button = '', kept = false, times = 1, names = [], again = false }) {
  const stay = JSON.stringify(String(button).slice(0, 80));
  if (again && kind === 'ending') return `The page is still asking whether someone is there: ${stay} is the owner's to press, never yours.`;
  if (again) return 'As you were told, the session of this page had ended.';
  const back = kept ? 'Then read it with tree and call `refill`: it puts back what you had typed there, and says what it could not.' : 'Then fill it in from what you know: nothing you typed on this site is remembered.';
  const rest = `Do not ask the owner again for what they already told you. A yes they gave for the page before does not count for this one: what sends, pays, signs or accepts is asked again.${times > 1
    ? ` It is the ${nth(times)} time on this site: before you fill it again, ask the owner in one question for all that is still missing, and to be there for the presses that need their yes. Fill it once they answer.` : ''}`;
  if (kind === 'ending') return `This page is about to end its session, and asks whether someone is still there. ${stay} is the owner's to press, never yours, and nor is the page to be loaded again to keep it: it says how long a session with their data stays open.${kept ? ' What you typed on this site is remembered: if the session ends, open the form again and call `refill`.' : ''}`;
  if (kind === 'token') return `The site did not take what was sent, because the page it came from was too old (its form's token). It did not turn this browser away. Open the form's page again, once. ${back} ${rest}`;
  if (kind === 'blank') return `This page was loaded again since you filled it, and these are empty: ${names.slice(0, 6).map((n) => JSON.stringify(n)).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}. Its session may have ended with no word of it. If it is the same form, call \`refill\`: it puts back what you had typed there, and says what it could not. ${rest}`;
  return `The session of this page has ended, and what was open in it is gone. Open the form again, unless a new one is on this page already (sign in as you always do, if it asks). ${back} ${rest}`;
}
export const isBlank = (e, value) => !String(value ?? '').trim() || (!!e.blank && value === e.blank);
