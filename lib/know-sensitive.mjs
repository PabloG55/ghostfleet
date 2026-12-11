// lib/know-sensitive.mjs — whether one event of the memory says something sensitive about the
// owner, decided by what it says (docs/MEMORY.md, "Privacy").
//
// THE FAILURE THIS IS FOR. Privacy used to be a project's setting and nothing else, so one switch
// decided two things that are not the same: a plain fact recorded in a private project (that a
// step the owner kept being sent to do was already done) reached other leads behind a warning, and
// one of them sent him to do it again for days; while a line about his own affairs said in an
// `include` project reached every lead on the machine, a paired machine, and the inferred pass's
// vendor. So each event is read for what
// it says, here, and the readers in lib/know.mjs decide where it may go from that.
//
// DETERMINISTIC, AT READ TIME, NO MODEL. The per-prompt recall has one second for everything, and
// a classifier that asked a model would be a vendor reading exactly the text this exists to keep
// from one. A word list is cheap enough to run on every candidate of every read, and a list the
// owner extends is a list that changes every answer from the next read on, with no rewrite of the
// log: nothing is stored about an event's sensitivity except an explicit correction
// (`fleet-know mark`, lib/know.mjs MARK).
//
// SIX CATEGORIES, in English and Spanish: immigration and legal status; personal money; health;
// identity documents and ID numbers; the owner's job (employer, colleagues, work clients); keys and
// credentials. The repo ships only broad, generic words for each. Words that would say something
// about one particular person (a visa class, an employer's name, a bank) go in a local file
// outside the repo, which this machine's owner writes:
//   $GHOSTFLEET_SENSITIVE_FILE, else ~/.config/ghostfleet/sensitive.json
//   { "immigration": ["word", "two words", "prefix*"], "money": [...], ... }
// Unknown keys are ignored, and a file that does not parse is no file (the generic words still
// apply): a typo must not switch the classifier off.
//
// WHEN UNSURE, SENSITIVE. A false sensitive costs a lead elsewhere one row, with a line saying the
// row exists and whose lead to ask; a false plain puts the owner's private life in front of every
// lead. So a word that is usually sensitive is listed even when a developer sometimes means
// something else by it (`password`, `credentials`, `medical`), and only words that a coding fleet
// says all day for another reason are left out or narrowed to a phrase: a bare `token` is a count
// of model tokens, an `API key` is what a rate limit is counted per (a pasted one is already the
// `[redacted:…]` marker by the time it is written down), `fired` is a hook, `debt` is technical,
// `client` is an HTTP one, `secret` is the secret-shape table, `symptom` and `diagnose` are a bug's,
// and pricing a product is not the owner's money. Spanish has its own: a `migración` of a database
// (a person's crossing at a border is bare, "pasar migración", "el agente de migración"; a schema's
// has an article or a verb before it, "aplico la migración", "no hay migración", or an id after
// it), the `saldo` left on an API account, `deportes` (sport), `medición` (a measurement),
// `invertir` an order, `renunciar a` a feature and a session that `se despide` are none of them, so
// each is narrowed to the phrase that is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CATEGORIES = ['immigration', 'money', 'health', 'identity', 'job', 'keys'];

// Folded the way the text is (lower case, accents dropped), so `migración` is written `migracion`.
// A trailing `*` is a prefix; a space is any run of spaces, hyphens or underscores; a plain word
// also matches its plural. `re:` is a regular expression, for the few words that need a guard.
const GENERIC = {
  immigration: [
    'visa', 'immigration', 'immigrant*', 'asylum', 'refugee status', 're:deport(?:ed|ees?|ations?|ing|s)?', 'green card', 'permanent resident*',
    'residence permit', 'residency permit', 'work permit', 'work authorization', 'naturalization', 'naturalize*',
    'citizenship', 'uscis', 'legal status', 'immigration status', 'visa status', 'undocumented', 'overstay*',
    'consular appointment', 'embassy appointment', 'lawsuit', 'lawyer', 'attorney', 'court date', 'court hearing',
    'subpoena', 'criminal record',
    're:(?<!(?<![\\p{L}\\p{N}])(?:la|una|esta|esa|cada|nueva|hay|tiene|sin|hacer|aplic[a-z]*|apliqu[a-z]*|corr[a-z]*)[\\s_-]+)migracion(?![\\s_-]+(?:de[\\s_-]+)?(?:(?:la|las|los|el)[\\s_-]+)?(?:base|datos|db|bd|esquema|schema|tablas?|columnas?|codigo|sql|supabase|drizzle|prisma|postgres))(?![\\s_-]*[`\\d])',
    'migratori*', 'inmigra*', 'asilo', 'refugiad*', 'deporta*', 'residencia permanente',
    'permiso de residencia', 'permiso de trabajo', 'autorizacion de trabajo', 'naturaliza*', 'ciudadania',
    'estatus migratorio', 'situacion migratoria', 'estatus legal', 'cita consular', 'consulado', 'embajada',
    'abogad*', 'demanda judicial', 'antecedentes penales',
  ],
  money: [
    'salary', 'paycheck', 'payslip', 'pay stub', 'bank account', 'bank statement', 'bank balance', 'checking account',
    'savings account', 'my savings', 'credit card', 'debit card', 'credit score', 'credit limit', 'overdraft',
    're:(?<!tech |technical |design |code )debts?', 'loan', 'student loan', 'mortgage', 'tax return', 'income tax',
    'taxes', 'irs', '401k', 'roth', 'brokerage', 'net worth', 'investment*', 'stock portfolio', 'wire transfer',
    'venmo', 'zelle', 'my money', 'owe me', 'i owe', 'tuition', 'rent payment', 'pay my rent',
    'sueldo', 'salario', 'nomina', 'cuenta bancaria', 'cuentas bancarias', 'cuenta de ahorro*', 'cuenta corriente',
    'estado de cuenta', 'mi saldo', 'saldo bancario',
    're:saldo[\\s_-]+(?:de|en)[\\s_-]+(?:(?:la|mi|tu)[\\s_-]+)?(?:cuenta|tarjeta|banco)', 'tarjeta de credito', 'tarjeta de debito', 're:deudas?(?! tecnica)', 'prestamo',
    'hipoteca', 'impuesto*', 'declaracion de impuestos', 'transferencia bancaria', 'remesa', 'plata', 'mi dinero',
    'le debo', 'me debe', 'me deben', 'mandar dinero', 'pagar la renta', 'mi renta', 'colegiatura', 'matricula',
    'mesada', 'inversiones', 'mi inversion', 'invertir en', 'invertir dinero', 'invertir mi*',
  ],
  health: [
    'diagnosed with', 'medical diagnosis', 'prescription', 'medical', 'medicine', 'medication*', 'medicaid', 'medicare', 'therap*', 'psychiatr*', 'psycholog*', 'mental health', 'doctor appointment',
    'doctor\'s appointment', 'hospital*', 'surgery', 'surgeon', 'illness', 'sick leave', 'depression',
    'depressed', 'anxiety', 'panic attack', 'injury', 'injuries', 'injured', 'pregnan*', 'blood test', 'health insurance',
    'allerg*', 'dentist*', 'vaccin*', 'covid', 'fever', 'migraine', 'insomnia', 'chronic', 'disease',
    'diagnostico medico', 'me diagnosticaron', 'receta medica', 'medico', 'medica', 'medicina', 'medicamento*', 'terap*', 'psiquiatr*', 'psicolog*', 'salud mental', 'cita medica', 'cirugia',
    'enfermedad*', 'enferm*', 'depresion', 'ansiedad', 'lesion*', 'lesionad*', 'embaraz*',
    'examen de sangre', 'analisis de sangre', 'seguro medico', 'alergi*', 'dentista', 'vacuna*', 'fiebre', 'migrana',
    'dolor', 'clinica',
  ],
  identity: [
    'passport', 'social security', 'ssn', 'driver\'s license', 'drivers license', 'driving licence', 'national id',
    'id card', 'identity card', 'id number', 'identification number', 'birth certificate', 'date of birth', 'tax id',
    'itin', 'alien number', 'document number', 'license number',
    'pasaporte', 'cedula', 'licencia de conducir', 'numero de identificacion', 'documento de identidad',
    'partida de nacimiento', 'acta de nacimiento', 'fecha de nacimiento', 'dni',
    're:\\d{3}-\\d{2}-\\d{4}',
  ],
  job: [
    'employer*', 'my boss', 'my manager', 'coworker*', 'co worker*', 'colleague*', 'performance review', 'job offer',
    'my job', 'day job', 'resignation', 'quit my job', 'got fired', 'was fired', 'layoff*',
    'laid off', 'job interview', 'human resources', 'payroll', 'the office',
    'empleador*', 'mi jefe', 'mi jefa', 'jefe', 'jefa', 'companero de trabajo', 'companeros de trabajo',
    'companera de trabajo', 'colega*', 'evaluacion de desempeno', 'oferta de trabajo', 'oferta laboral', 'mi trabajo',
    'en mi trabajo', 'mi renuncia', 'carta de renuncia', 're:renunci[a-z]*[\\s_-]+al?[\\s_-]+(?:mi[\\s_-]+)?(?:trabajo|empleo|puesto)',
    'me despidieron', 'nos despidieron', 'lo despidieron', 'la despidieron', 'despido', 'entrevista de trabajo', 'recursos humanos', 'la oficina',
  ],
  keys: [
    'password*', 'passphrase*', 'passcode*', 'my api key', 'secret key', 'client secret',
    'private key', 'ssh key', 'access token', 'refresh token', 'bearer token', 'auth token', 'personal access token',
    'credential*', '2fa', 'mfa code', 'otp', 'one time code', 'verification code', 'recovery code', 'backup code',
    'seed phrase', 'security question',
    'contrasena*', 'clave de acceso', 'clave secreta', 'clave privada', 'credencial*', 'codigo de verificacion',
    'codigo de recuperacion', 'token de acceso',
    're:\\[redacted:[a-z0-9_-]+\\]',
  ],
};

// What in an event is read: what somebody said or meant. Never a branch, a path or a repo: a
// branch called `fix/visa-form` is about the form's code, and the turn on it says what it did.
export const SENSITIVE_FIELDS = ['text', 'said', 'words', 'why', 'task', 'understood', 'decisions', 'note', 'reason',
  'proof', 'quote', 'key', 'value', 'title', 'subject', 'answer', 'question', 'label', 'cmd'];

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
function fragment(w) {
  const s = String(w || '').trim();
  if (!s) return '';
  if (s.startsWith('re:')) return s.slice(3);
  const word = fold(s);
  const prefix = word.endsWith('*');
  const body = (prefix ? word.slice(0, -1) : word).split(/[\s_-]+/).filter(Boolean).map(escape).join('[\\s_-]+');
  if (!body) return '';
  return prefix ? `${body}[\\p{L}\\p{N}]*` : `${body}(?:e?s)?`;
}

export const localFile = (env = process.env) => env.GHOSTFLEET_SENSITIVE_FILE || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet', 'sensitive.json');
function readLocal(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!v || typeof v !== 'object') return {};
    const out = {};
    for (const c of CATEGORIES) if (Array.isArray(v[c])) out[c] = v[c].filter(x => typeof x === 'string');
    return out;
  } catch { return {}; }
}
// One regular expression for all six, with a named group each, so an event costs one pass however
// many words there are; compiled once per process and per version of the local file. The file is
// looked at once a second at most: a read classifies every row its words matched, and a stat per
// row was a fifth of find's time at 90k events. An edit applies to the next read a second later.
let cache = null;
export function compile(env = process.env) {
  const file = localFile(env), now = Date.now();
  if (cache && cache.file === file && now - cache.checked < 1000) return cache;
  let stamp = '';
  try { const s = fs.statSync(file); stamp = `${s.mtimeMs}:${s.size}`; } catch {}
  if (cache && cache.file === file && cache.stamp === stamp) { cache.checked = now; return cache; }
  const local = stamp ? readLocal(file) : {};
  const groups = [];
  for (const c of CATEGORIES) {
    const alts = [...GENERIC[c], ...(local[c] || [])].map(fragment).filter(Boolean);
    groups.push(`(?<${c}>${alts.join('|')})`);
  }
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${groups.join('|')})(?![\\p{L}\\p{N}])`, 'u');
  cache = { file, stamp, checked: now, re, local: Object.values(local).reduce((n, l) => n + l.length, 0) };
  return cache;
}

export function textOf(e) {
  const f = (e && e.f) || {};
  const parts = [];
  for (const k of SENSITIVE_FIELDS) if (typeof f[k] === 'string' && f[k]) parts.push(f[k]);
  return parts.join('\n');
}
// The category a text falls in, or ''. The first word found decides it; which one is only for
// counting, since every category is handled the same way.
export function categoryOfText(text, env = process.env) {
  if (!text) return '';
  const m = compile(env).re.exec(fold(text));
  if (!m) return '';
  for (const c of CATEGORIES) if (m.groups[c] !== undefined) return c;
  return 'keys';
}
export const category = (e, env = process.env) => categoryOfText(textOf(e), env);
