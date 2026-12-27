import test from 'node:test';
import assert from 'node:assert/strict';
import { SCREEN_PLACES, screenPlace } from '../../../web/ui/phone-places.js';
import { setLangSource, t } from '../../../web/ui/i18n.js';
import en from '../../../web/ui/words/en.js';
import es from '../../../web/ui/words/es.js';

test('every shared extra route has a translated place, including nested routes and queries', t => {
  t.after(() => setLangSource(() => 'en'));
  const routes = {
    '/status': ['Status', 'Estado'],
    '/ghosts': ['Ghosts', 'Ghosts'],
    '/automations': ['Automations', 'Automatizaciones'],
    '/reviews': ['Reviews', 'Revisiones'],
    '/stack-picker': ['Stacks', 'Grupos de sesiones'],
    '/stack': ['Stacks', 'Grupos de sesiones'],
    '/queue': ['Queue', 'Cola'],
    '/held': ['Held items', 'Pendientes retenidos'],
    '/search': ['Search', 'Buscar'],
    '/sign-ins': ['Pending sign-ins', 'Inicios de sesión pendientes'],
  };
  for (const [i, language] of ['en', 'es'].entries()) {
    setLangSource(() => language);
    assert.deepEqual(Object.keys(SCREEN_PLACES).sort(), Object.keys(routes).sort());
    for (const [route, words] of Object.entries(routes)) {
      assert.equal(SCREEN_PLACES[route], words[i]);
      assert.equal(screenPlace(`#${route}/detail?query=1`), words[i]);
    }
    assert.equal(screenPlace('/reviews-old'), null);
    assert.equal(screenPlace('/constructor'), null);
  }
});

test('every added count string handles zero, one and two in both languages', context => {
  context.after(() => setLangSource(() => 'en'));
  const cases = {
    'phone.steps': [['0 steps', '1 step', '2 steps'], ['0 pasos', '1 paso', '2 pasos']],
    'phone.earlier': [['0 earlier runs', '1 earlier run', '2 earlier runs'], ['0 ejecuciones anteriores', '1 ejecución anterior', '2 ejecuciones anteriores']],
    'phone.requests': [['Requests · 0', 'Request · 1', 'Requests · 2'], ['Solicitudes · 0', 'Solicitud · 1', 'Solicitudes · 2']],
    'phone.openStack': [['Open stack · 0', 'Open stack · 1', 'Open stack · 2'], ['Abrir grupo · 0', 'Abrir grupo · 1', 'Abrir grupo · 2']],
    'phone.stackCount': [['0 sessions · 0 selected', '1 session · 1 selected', '2 sessions · 2 selected'], ['0 sesiones · selección: 0', '1 sesión · selección: 1', '2 sesiones · selección: 2']],
    'phone.orgStopped': [['0 sessions are stopped', '1 session is stopped', '2 sessions are stopped'], ['0 sesiones están detenidas', '1 sesión está detenida', '2 sesiones están detenidas']],
    'phone.run.left': [['0 not reviewed', '1 not reviewed', '2 not reviewed'], ['0 sin revisar', '1 sin revisar', '2 sin revisar']],
    'phone.run.problem': [['0 problems', '1 problem', '2 problems'], ['0 problemas', '1 problema', '2 problemas']],
    'phone.run.flagged': [['0 flagged', '1 flagged', '2 flagged'], ['0 con alerta', '1 con alerta', '2 con alerta']],
    'phone.auto.every.days': [['0 days', '1 day', '2 days'], ['0 días', '1 día', '2 días']],
    'phone.auto.err.maxSteps': [['0 steps at most', '1 step at most', '2 steps at most'], ['como mucho 0 pasos', 'como mucho 1 paso', 'como mucho 2 pasos']],
  };
  const countKeys = Object.keys(en).filter(key => key.startsWith('phone.') && !key.endsWith('.one') && en[key].includes('{n}'));
  assert.deepEqual(countKeys.sort(), [...Object.keys(cases), 'phone.auto.notice.loop'].sort(), 'review every newly added count string');
  for (const [i, language] of ['en', 'es'].entries()) {
    setLangSource(() => language);
    for (const [key, expected] of Object.entries(cases)) for (const n of [0, 1, 2]) assert.equal(t(key, { n, selected: n }), expected[i][n]);
    for (const n of [0, 1, 2]) {
      const message = t('phone.auto.notice.loop', { n, name: 'Daily check' });
      assert.ok(message.includes(language === 'en' ? `${n} ${n === 1 ? 'time' : 'times'} in an hour` : `${n} ${n === 1 ? 'vez' : 'veces'} en una hora`));
    }
  }
  assert.deepEqual(Object.keys(en).filter(k => k.startsWith('phone.')).sort(), Object.keys(es).filter(k => k.startsWith('phone.')).sort());
});

test('one of a thing is said as one', context => {
  context.after(() => setLangSource(() => 'en'));
  const cases = {
    'asks.title': [['1 waiting for your OK', '2 waiting for your OK'], ['1 espera tu OK', '2 esperan tu OK']],
    'project.sessions': [['1 session', '2 sessions'], ['1 sesión', '2 sesiones']],
    'project.freeWts': [['1 free worktree', '2 free worktrees'], ['1 worktree libre', '2 worktrees libres']],
    'sess.actions': [['1 action', '2 actions'], ['1 acción', '2 acciones']],
    'since.waiting': [['1 waiting on you', '2 waiting on you'], ['1 espera por ti', '2 esperan por ti']],
    'since.blocked': [['1 blocked', '2 blocked'], ['1 bloqueado', '2 bloqueados']],
    'since.merged': [['1 merged', '2 merged'], ['1 integrado', '2 integrados']],
    'since.finished': [['1 finished', '2 finished'], ['1 terminado', '2 terminados']],
    'ghosts.mem.more': [['about 1 more', 'about 2 more'], ['1 más', 'unos 2 más']],
    'ghosts.mem.capSay': [['There is 1 ghost, and the most set for this machine is 9.', 'There are 2 ghosts, and the most set for this machine is 9.'], ['Hay 1 ghost, y lo máximo fijado para esta máquina es 9.', 'Hay 2 ghosts, y lo máximo fijado para esta máquina es 9.']],
    'state.weekTip': [['1 merged in the 7 days to 3 Jan', '2 merged in the 7 days to 3 Jan'], ['1 unido en los 7 días hasta el 3 Jan', '2 unidos en los 7 días hasta el 3 Jan']],
  };
  for (const [i, language] of ['en', 'es'].entries()) {
    setLangSource(() => language);
    for (const [key, expected] of Object.entries(cases)) for (const n of [1, 2]) assert.equal(t(key, { n, count: n, cap: 9, date: '3 Jan' }), expected[i][n - 1]);
  }
});
test('a count beside a plural has its singular, or is never one', () => {
  // Shown from two up, or a fixed number, or one has a text of its own ('ghosts.every.hour', 'details.flagContainer').
  const NEVER_ONE = ['details.flagContainers', 'details.flagSimulators', 'ghosts.crashedN', 'ghosts.crashedSay', 'ghosts.every.days', 'ghosts.every.hours', 'ghosts.every.min',
    'project.reopenAllDone', 'project.reopenAllTitle', 'sess.maxFiles', 'state.d'];
  // The word beside the number, or the one after it; 'min' is written the same for one, and 'más', 'en', 'sin' and 'con' count nothing.
  const plural = /\{(?:n|count)\} (?:(?!o |en |sin |con )\p{L}+ )?(?!min\b|más|en |sin |con )\p{L}+[sn](?!\p{L})/u;
  const alone = Object.keys(es).filter(k => !k.endsWith('.one') && !((k + '.one') in es && (k + '.one') in en) && (plural.test(es[k]) || /\{(?:n|count)\} (?:\w+ )?\w+s\b/.test(en[k])));
  assert.deepEqual(alone.sort(), NEVER_ONE.sort());
});
