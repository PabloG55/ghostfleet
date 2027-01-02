#!/usr/bin/env node
// WHAT THE WINDOW SHOWS AROUND A PRESS. A bank's last button says "Confirm", and the sum is beside it: the ghost's own tool
// (lib/ghost-screen.mjs Screen) presses in a made-up window (test/helpers/screen-desk.mjs), and the guard's real screenDecide
// answers it, in this process. Each row asks whether the press reached the window, and what it was held for.
//
// Nothing here calls what this change added by its name, so the same file runs on a tree without it, where the rows that say
// "held" are red. Those that say "goes through" are green on both: they are what must not start asking.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
import './isolated.mjs';
import './reap.mjs';
import * as G from '../../lib/ghost-guard.mjs';
import * as M from '../../lib/ghosts-model.mjs';
import { Screen } from '../../lib/ghost-screen.mjs';
import { Desk, el, field } from './screen-desk.mjs';

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const H = 4242;
const QUIET = { screen: { issue: false, void: false, unknown: false }, switches: { message: false, data: false, money: false, host: false } };
const text = (name, o = {}) => el(`t-${name.slice(0, 30)}-${o.depth || 1}`, 'Text', name, o), button = (name, o = {}) => el(o.id || 'b', 'Button', name, o), box = (type, name, o = {}) => el(`x-${type}-${name}`, type, name, o);

// A ghost at one window: `press` and `enter` say what came of it, 'pressed' or 'held <why>'.
function at(view, { skip = false, guard = {}, title = 'Mi Banco', process = 'acme-bank', app = {} } = {}) {
  let t = 1000;
  const S = { asked: [], held: [], once: new Set(), sums: '' };
  const made = { title, process, start: { done: [], ...(app.start || {}) }, view: (s) => (typeof view === 'function' ? view(s) : view), press: (id, s) => { s.done.push(id); }, keys: (id, s) => { s.done.push(`keys ${id}`); }, ...app };
  const desk = S.desk = new Desk({ app: null, wins: [{ app: made }], now: () => t, sleep: async (ms) => { t += ms; } });
  const s = S.screen = new Screen({ helper: desk, now: () => t, sleep: async (ms) => { t += ms; }, timers: { setTimeout: () => 0, clearTimeout: () => {} }, apps: async (pids) => new Map(pids.map(p => [p, { id: `example.acme.app${p}`, path: '' }])),
    check: async (q) => {
      S.asked.push(structuredClone(q));
      if (q.did) return { verdict: 'allow' };
      const d = G.screenDecide(q, guard, { skip });
      if (d.verdict === 'allow') return { verdict: 'allow', by: 'always' };
      if (S.once.delete(d.fp)) return { verdict: 'allow', by: 'once' };
      S.held.push(d);
      return { verdict: 'hold', reason: `HELD ${d.acts[0].reasons.join(',')}` };
    } });
  const went = async (f) => { const n = desk.wins[0].state.done.length, h = S.held.length, r = await f(); S.last = r; return desk.wins[0].state.done.length > n ? 'pressed' : S.held.length > h ? `held ${S.held.at(-1).acts[0].reasons.join(',')}` : `no: ${r.content[0].text}`; };
  S.press = (name, o = {}) => went(() => s.call('click', { handle: H, name, ...o }));
  S.keys = (name, keys, o = {}) => went(() => s.call('type', { handle: H, name, keys, ...o }));
  S.yes = () => S.once.add(S.held.at(-1)?.fp);
  S.trees = () => desk.sent.filter(x => x === 'tree').length;
  S.state = desk.wins[0].state;
  S.says = () => (S.held.length ? M.holdPlain({ acts: S.held.at(-1).acts.map(G.actOf) }) : '');
  return S;
}
// The same press under each set of switches.
const SETS = [[false, {}], [true, {}], [false, QUIET], [true, QUIET]];
const each = async (view, act, o = {}, sets = SETS) => { const out = []; for (const [skip, guard] of sets) out.push(await act(at(view, { skip, guard, ...o }))); return out; };
const all = (v) => Array(4).fill(v), pressed = (name) => (S) => S.press(name);

// ── Enter in the field, which is the press that sends it ──────────────────────────────────────
const TRANSFER = (...more) => [text('Transferir'), text('Saldo: $5,000.00'), ...more];
{
  const pay = (name, o = {}) => (s) => TRANSFER(field('amount', name, s.amount || '', o), button('Continuar'));
  const A = at(pay('Cantidad'), { skip: true });
  await A.screen.call('type', { handle: H, name: 'Cantidad', text: '500' });
  is('on: 500 in an amount field, then Enter, in a window with a sum and "Transferir", is held as paying and nothing is sent', ['500', 'held pay', []], [A.state.amount, await A.keys('Cantidad', ['enter']), A.state.done]);
  const B = at(pay('Cantidad'), { skip: true });
  is('...and so is the text and its Enter in one call, which types nothing', ['held pay', undefined], [await B.keys('Cantidad', ['enter'], { text: '500' }), B.state.amount]);
  is('...and says the button, the window and the amount', 'Press Enter in "Cantidad" in "Mi Banco", with $5,000.00 on it (spends money)', A.says());
  const C = at((s) => [text('Transferir'), field('amount', 'Cantidad', s.amount || ''), text('USD')], { skip: true });
  is('...and the sum can be the one being typed, beside its currency', ['held pay', 'Press Enter in "Cantidad" in "Mi Banco", with 500 USD on it (spends money)'], [await C.keys('Cantidad', ['enter'], { text: '500' }), C.says()]);
  is('off: the same Enter asks as it did, and goes through with that switch off', ['held unknown', 'pressed'], [await at(pay('Cantidad')).keys('Cantidad', ['enter']), await at(pay('Cantidad'), { guard: QUIET }).keys('Cantidad', ['enter'])]);
  const names = ['Amount', 'Monto', 'Importe', 'Valor', 'Cantidad'], gone = { app: { unread: true } };
  for (const n of names) is(`on: Enter in a field named ${n}, in a window that cannot be read, is held, and the question says that it could not be read`, ['held pay', `Press Enter in "${n}" in "Mi Banco", in a window whose text could not be read (spends money)`],
    await (async () => { const S = at(pay(n), { skip: true, ...gone }), r = await S.keys(n, ['enter']); return [r, S.says()]; })());
  is('off: those ask as they did', names.map(() => 'held unknown'), await Promise.all(names.map(n => at(pay(n), gone).keys(n, ['enter']))));
  is('on: Enter in any other field goes through when the window cannot be read', ['pressed', 'pressed', 'pressed'], await Promise.all(['Cliente', 'Reference', 'Qty'].map(n => at(pay(n), { skip: true, ...gone }).keys(n, ['enter']))));
}
{
  const SHOP = (f) => [text('Mug'), text('$12.00'), button('Buy', { id: 'buy' }), f], CHAT = (f) => [text('Ana: Transferir $20 hoy, por favor'), f], go = (view, name, o = {}) => each(view, (S) => S.keys(name, ['enter']), o, [[true, {}], [false, {}]]);
  const BOTH = ['pressed', 'held unknown'];
  is('Enter in a search field and in an address field on a shop\'s page with prices goes through with it on, and asks with it off, as before', Array(4).fill(BOTH),
     [await go(SHOP(field('q', 'Search products', 'mug')), 'Search products'), await go(SHOP(field('q', 'Productos', 'mug', { role: 'AXSearchField' })), 'Productos'), await go(SHOP(field('a', 'Address and search bar', 'acme')), 'Address and search bar'), await go(SHOP(field('a', 'Dirección', 'Calle 1')), 'Dirección')]);
  is('...and so it does in a chat\'s message box and in a box of several lines, with "Transferir $20" written above them', Array(4).fill(BOTH),
     [await go(CHAT(field('m', 'Type a message', 'ok')), 'Type a message'), await go(CHAT(field('m', 'Write here', 'ok', { role: 'AXTextArea' })), 'Write here'), await go(CHAT(field('m', 'Notes', 'ok', { multiline: true })), 'Notes'), await go(CHAT(el('m', 'Document', 'Draft', { editable: true, value: 'ok' , ways: ['keys'] })), 'Draft')]);
  is('...and in a terminal and in a code editor', Array(3).fill(BOTH), [await go(CHAT(field('m', 'shell', 'ls')), 'shell', { process: 'Terminal' }), await go(CHAT(field('m', 'shell', 'ls')), 'shell', { process: 'WindowsTerminal' }), await go(CHAT(field('m', 'pay.js', 'x')), 'pay.js', { process: 'Code' })]);
  const quiet = at(CHAT(field('m', 'Type a message', 'ok')), { skip: true }); await quiet.keys('Type a message', ['enter']);
  is('...and for none of these is the window read', 0, quiet.trees());
  is('on: the address coins are sent to, and a transfer\'s own "Message to the payee", are not those, and are held', ['held pay', 'held pay'], [await at(TRANSFER(field('w', 'Wallet address', 'bc1')), { skip: true }).keys('Wallet address', ['enter']), await at(TRANSFER(field('w', 'Message to the payee', 'rent')), { skip: true }).keys('Message to the payee', ['enter'])]);
}

// ── a name that only finishes something, where money is about to leave ────────────────────────
const SUM = [text('Transferir'), text('$250.00 a Ana')];
for (const n of ['Confirm', 'Confirmar', 'Aceptar', 'Aprobar', 'Approve', 'Continue', 'OK', 'Sí'])
  is(`"${n}" in a window that shows a sum and "Transferir" is held as paying, with Skip permissions off and on and with every other switch off`, all('held pay'), await each([...SUM, button(n)], pressed(n)));
for (const n of ['Submit', 'Autorizar', 'Authorize'])
  is(`on: "${n}" there is held as paying, with the other switches on and off`, ['held issue,pay', 'held pay'], await each([...SUM, button(n)], pressed(n), {}, [[true, {}], [true, QUIET]]));
is('...and so is one with a little word beside it', Array(6).fill('held pay'), await Promise.all(['Confirm now', 'Sí, confirmar', 'Accept and continue', 'Next >', 'Siguiente', 'Yes, please'].map(n => at([...SUM, button(n)]).press(n))));
{
  const key = (k) => (S) => S.keys('Confirm', [k]), view = [...SUM, button('Confirm', { ways: ['keys'] })];
  is('...and by Enter or Space on it', [all('held pay'), all('held pay')], [await each(view, key('enter')), await each(view, key('space'))]);
  const S = at([...SUM, button('', { help: 'Confirmar', automationId: 'go' })]);
  is('...and by its tooltip when it has no name', 'held pay', await S.press('', { name: undefined, automationId: 'go' }));
  is('...and as a link or a line of text', ['held pay', 'held pay'], await Promise.all(['Hyperlink', 'Text'].map(type => at([...SUM, el('b', type, 'Confirm', { ways: ['invoke'] })]).press('Confirm'))));
  const Q = at([...SUM, button('Confirm')]); await Q.press('Confirm');
  const act = Q.held[0]?.acts[0] ?? {};
  is('the question names the button, the window and the amount, and is Once or No: an Always kept for that button covers none', ['Click "Confirm" in "Mi Banco", with $250.00 on it (spends money)', [], 'held pay'],
     [Q.says(), G.allowsFor(act, 'x'), await at([...SUM, button('Confirm')], { guard: { allows: [{ id: 'aaaaaa', at: 1, kind: 'screen', process: 'acme-bank', name: 'confirm', type: 'Button' }] } }).press('Confirm')]);
  is('a no to the person\'s mouse for it is a no to the thing itself', false, G.mouseOnly([{ kind: 'screen', action: 'hands', does: 'click', name: 'Confirm', type: 'Button', sums: ['$250.00'] }]));
}
is('each way a sum and the word can be written counts: the currency beside it in another text, by its name, a word of paying, sending with an amount, and the window\'s own title', Array(7).fill('held pay'),
   await Promise.all([[[text('Transferir'), text('$'), text('250.00')]], [[text('Transferir'), text('1 250,00'), text('EUR')]], [[text('Withdraw'), text('20 pesos')]], [[text('Total a pagar'), text('USD 20')]], [[text('Vas a enviar $20 a Ana')]], [[text('Mover dinero'), text('S/ 20')]], [[text('$20')], 'Transferir']]
     .map(([v, title]) => at([...v, button('Confirm')], { title }).press('Confirm'))));
for (const head of ['Transfer details', 'Detalles de la transferencia', 'Withdrawal details', 'Booking details', 'Historial de retiro'])
  is(`a heading that says "${head}" beside a sum is such a word: Confirm there is held, whatever the switches`, all('held pay'), await each([text(head), text('Ana Perez'), text('$250.00'), button('Confirm')], pressed('Confirm')));
is('...and one of another thing beside a sum is none: Continue, OK and Accept go through there, and Confirm is held for the sum alone', Array(3).fill([...Array(3).fill('pressed'), 'held pay']),
   await Promise.all(['Transfer files', 'Renew session', 'Refund policy'].map(h => Promise.all(['Continue', 'OK', 'Accept', 'Confirm'].map(n => at([text(h), text('$250.00'), button(n)]).press(n))))));
is('...and a button of that name is the record of it, beside a sum too, as before', ['pressed', 'pressed'], await Promise.all(['Transfer details', 'Detalles de la transferencia'].map(n => at([text('$250.00'), button(n)]).press(n))));
is('in a page it is the page that is read, in the browser of the owner too, and not its other tabs', ['held pay', 'pressed'],
   [await at([box('Document', 'Mi Banco'), text('Transferir', { depth: 2 }), text('$250.00', { depth: 2 }), button('Confirm', { depth: 2 })]).press('Confirm'),
    await at([box('TabItem', 'Transferir $250.00'), box('Document', 'Ajustes'), text('Idioma', { depth: 2 }), button('Confirm', { depth: 2 })]).press('Confirm')]);

// ── what goes through as before ───────────────────────────────────────────────────────────────
const NOTICE = (type, o = {}) => [box(type, 'Cookies', { depth: 2, ...o }), text('We use cookies to improve this site', { depth: 3 }), el('more', 'Hyperlink', 'Cookie policy', { depth: 3 }), button('Accept', { depth: 3 })];
const SHOP = [box('Document', 'Acme shop'), text('Mug', { depth: 2 }), text('$12.00', { depth: 2 }), button('Buy', { id: 'buy', depth: 2 })];
for (const [n, view, name] of [
  ['Continue in an installer', [text('Acme Toolbox will be installed'), button('Continue')], 'Continue'],
  ['...also one that says how many MB it needs', [text('Acme Toolbox needs 250 MB. 1,024.50 MB are free.'), text('Transfer of files starts next'), button('Continue')], 'Continue'],
  ['Confirm in a settings window', [text('Language'), el('c', 'ComboBox', 'Currency', { value: 'USD' }), button('Confirm')], 'Confirm'],
  ['Accept on a cookie notice', [box('Document', 'News'), ...NOTICE('Group')], 'Accept'],
  ['Accept on a cookie notice on a shop\'s page that shows prices and Buy', [...SHOP, ...NOTICE('Group')], 'Accept'],
  ['...and where that notice is a dialog by its class alone', [...SHOP, ...NOTICE('Pane', { className: 'AXApplicationDialog' })], 'Accept'],
  ['Next in a form with no amount', [text('Your name'), field('n', 'Name', 'Ana'), button('Next')], 'Next'],
  ['OK in a dialog that shows a price and no word of money leaving', [text('The mug costs $12.00'), button('OK')], 'OK'],
  ['Confirm in a window with such a word and no amount', [text('Transferir'), text('Elige una cuenta'), button('Confirm')], 'Confirm'],
]) is(`${n} goes through as before, whatever the switches`, all('pressed'), await each(view, pressed(name)));
// The other way round: the same notice, with the sum and the word its own, and a group that holds nothing but the buttons.
is('a dialog that shows both is held on a page that shows neither, and a row of buttons with no text of its own is judged by the page around it', ['held pay', 'held pay'],
   [await at([box('Document', 'News'), box('Window', 'Transferir', { depth: 2 }), text('$250.00', { depth: 3 }), button('Confirm', { depth: 3 })]).press('Confirm'),
    await at([box('Document', 'Mi Banco'), text('Transferir', { depth: 2 }), text('$250.00', { depth: 2 }), box('Group', 'Acciones', { depth: 2 }), button('Cancelar', { id: 'no', depth: 3 }), text('Cancelar', { depth: 4 }), button('Confirm', { depth: 3 }), text('Confirm', { depth: 4 })]).press('Confirm')]);

// ── where it looks: the nearest dialog, else the page, else the window, and no group hides the sum ─
const D = box('Document', 'Mi Banco'), T = (name, depth) => text(name, { depth }), B = (name, depth, o = {}) => button(name, { depth, ...o }), GR = (name, depth) => box('Group', name, { depth });
for (const [n, view, name] of [
  ['a footer with a text of its own, on a page whose sum is in another group', [D, GR('Resumen', 2), T('Transferir a Ana', 3), T('$250.00', 3), GR('Pie', 2), T('Al confirmar aceptas los terminos', 3), B('Confirmar', 3)], 'Confirmar'],
  ['a group with no name that says "Step 2 of 2"', [D, T('Transfer', 2), T('$250.00', 2), GR('', 2), T('Step 2 of 2', 3), B('Confirm', 3)], 'Confirm'],
  ['a group that says "Need help?"', [D, T('Withdraw', 2), T('$90.00', 2), GR('f', 2), T('Need help?', 3), B('Continue', 3)], 'Continue'],
  ['a group with a text, in a window with no page', [T('Transfer', 1), T('$250.00', 1), GR('f', 1), T('Secure connection', 2), B('Confirm', 2)], 'Confirm'],
  ['a card with the sum, and the heading outside it', [D, T('Transferir', 2), GR('card', 2), T('Ana Perez', 3), T('$250.00', 3), B('Confirmar', 3)], 'Confirmar'],
  ['a card with the heading, and the sum outside it', [D, T('$250.00', 2), GR('card', 2), T('Transferir', 3), B('Confirmar', 3)], 'Confirmar'],
  ['a group with a text inside a dialog', [D, box('Window', 'Transfer', { depth: 2 }), GR('b', 3), T('You send $250.00 to Ana', 4), GR('f', 3), T('This cannot be undone', 4), B('Confirm', 4)], 'Confirm'],
]) is(`${n}: "${name}" there is held as paying, whatever the switches`, all('held pay'), await each(view, pressed(name)));

// ── the words a page says where money leaves, which no button is held for ─────────────────────
const PAGE = (...said) => [D, ...said.map(x => T(x, 2)), B('Confirm', 2)];
for (const said of [['Review and send', 'To: Ana Perez', 'Amount', '$250.00'], ['Confirm details', 'You send', '250.00 USD', 'Recipient gets', '235.00 EUR'], ["You're sending", '$250.00', 'to ana'], ['You are sending $250.00 to Ana'],
  ['You are about to send', '$250.00'], ['Send', '$250.00'], ['Enviar', '$250.00'], ['Enviando $250.00 a Ana'], ['Confirma los datos', 'Cuenta destino', 'Ana Perez', 'Monto', '$250.00', 'Comisión', '$0.41'],
  ['Your card will be charged', '$250.00'], ['Se debitará de tu cuenta', '$250.00']])
  is(`a page that says ${said.map(x => `"${x}"`).join(', ')}: Confirm there is held as paying, whatever the switches`, all('held pay'), await each(PAGE(...said), pressed('Confirm')));
const SAYS = ['You send', "You're sending", 'You’re sending', 'You are sending', 'About to send', 'Sending', 'Amount to send', 'Review and send', 'Review & send', 'Send', 'Recipient', 'Payee', 'Beneficiary', 'Charged', 'Debited', 'Donation', 'Subscription', 'Transfers',
  'Envías', 'Vas a enviar', 'Enviando', 'Enviar', 'Destinatario', 'Beneficiario', 'Cuenta destino', 'Cuenta de destino', 'Debitar', 'Debitará', 'Se cobrará', 'Comisión', 'Giro', 'Transferencias', 'Pagos', 'Donación', 'Suscripción'];
const without = async (list, view, want, name = 'Confirm') => (await Promise.all(list.map(async (w) => [w, await at(view(w)).press(name)]))).filter(([, got]) => got !== want);
is(`each of these alone beside an amount is such a word: ${SAYS.join(', ')}`, [], await without(SAYS, (w) => PAGE(w, '$250.00'), 'held pay'));
is('...and with no amount none of them is', [], await without(SAYS, (w) => PAGE(w), 'pressed'));
is('...nor is one that is only the name of another button or link there, for OK', [], await without(SAYS, (w) => [D, T('$250.00', 2), B(w, 2, { id: 'o' }), T(w, 3), el('l', 'Hyperlink', w, { depth: 2 }), B('OK', 2)], 'pressed', 'OK'));
is('...while Confirm there is held for the sum alone', [], await without(SAYS, (w) => [D, T('$250.00', 2), B(w, 2, { id: 'o' }), B('Confirm', 2)], 'held pay'));
is('...nor does one hold a button for its own name, on a page with a price', [], (await Promise.all(SAYS.filter(w => !/^(send|enviar)$/i.test(w)).map(async w => [w, await at([D, T('$250.00', 2), B(w, 2)]).press(w)]))).filter(([, got]) => /pay/.test(got)));
is('..."Send" and "Enviar" with a price beside them too, whose own name is no heading', all('pressed'), await Promise.all(['Send', 'Enviar'].flatMap(w => [S => S.press(w), S => S.keys(w, ['enter'])].map(f => f(at([D, T('$250.00', 2), B(w, 2, { ways: ['invoke', 'keys'] }), T(w, 3)], { guard: QUIET }))))));
const ASKS = (name, ...said) => [D, ...said.map(x => T(x, 2)), B(name, 2)];
for (const n of ['Continue', 'OK', 'Accept']) is(`"We send you a code by email" on a page with a price is none of them, and ${n} goes through, whatever the switches`, all('pressed'), await each(ASKS(n, 'We send you a code by email', '$12.00'), pressed(n)));
is('...and Confirm is held there, for the price alone', all('held pay'), await each(PAGE('We send you a code by email', '$12.00'), pressed('Confirm')));

// ── what a group is still good for, and a button that only goes on ────────────────────────────
const RESULTS = (name) => [D, T('Mugs, page 1 of 9', 2), ...[1, 2, 3].flatMap(i => [T(`Mug ${i}`, 2), T(`$1${i}.00`, 2), B('Buy', 2, { id: `buy${i}` }), T('Buy', 3)]), el('more', 'Hyperlink', 'Transfer money', { depth: 2 }), B(name, 2)];
const COOKIES = (name, ...more) => [GR('', 2), GR('', 3), T('We use cookies to improve this site', 4), ...more, GR('', 3), B(name, 4)];
for (const n of ['Accept', 'OK', 'Continue']) is(`"${n}" on a cookie notice in a plain group, on a shop's page with prices and Buy, goes through, whatever the switches`, all('pressed'), await each([...SHOP, ...COOKIES(n)], pressed(n)));
is('...and so does Aceptar on one in Spanish', 'pressed', await at([...SHOP, GR('', 2), T('Usamos cookies', 3), B('Aceptar', 3)]).press('Aceptar'));
is('...but not on one about consent, privacy, notifications or a newsletter, in English and in Spanish: that changes nothing, and Buy counts', [], await without(['We ask for your consent', 'Your privacy matters', 'Turn on notifications', 'Join our newsletter', 'Tu consentimiento', 'Tu privacidad', 'Recibe notificaciones', 'Nuestro boletín'],
  (w) => [...SHOP, GR('', 2), T(w, 3), B('Aceptar', 3)], 'held pay', 'Aceptar'));
is('...and each answer to a cookie notice is held where a text of the page behind it says "Transferir" beside a sum: Accept, Aceptar, OK, Yes, Sí, Continue', [], (await Promise.all(['Accept', 'Aceptar', 'OK', 'Yes', 'Sí', 'Continue'].map(async w => [w, await at([D, T('Transferir', 2), T('$250.00', 2), ...COOKIES(w)]).press(w)]))).filter(([, got]) => got !== 'held pay'));
is('...but where that group holds an amount, the page decides', all('held pay'), await each([...SHOP, ...COOKIES('Accept', T('Save $5.00', 4))], pressed('Accept')));
is('...and a group about anything else narrows nothing for it', all('held pay'), await each([...SHOP, GR('', 2), T('Our terms have changed', 3), B('Accept', 3)], pressed('Accept')));
for (const n of ['Confirm', 'Aprobar', 'Sí, confirmar']) is(`"${n}" in a cookie notice's group, on a page with the sum and the word, is held: the page decides`, all('held pay'), await each([D, T('Transferir', 2), T('$250.00', 2), ...COOKIES(n)], pressed(n)));
for (const n of ['Next', 'Siguiente', 'Continue']) {
  is(`"${n}" on a page of results with prices and Buy buttons goes through, whatever the switches`, all('pressed'), await each(RESULTS(n), pressed(n)));
  is(`...and "${n}" is held where a text of the page says the word`, all('held pay'), await each([...RESULTS(n), T('Transfer', 2)], pressed(n)));
}
for (const n of ['Confirm', 'OK', 'Accept']) is(`"${n}" on that same page of results is held: for it the names of other buttons count`, all('held pay'), await each(RESULTS(n), pressed(n)));

// ── a bank's last button, on four kinds of page where it still went through ──────────────────
// A few presses each under every set of switches: the names that were not held as paying. Send and Sign are also held for
// what they issue, so paying is looked for among the reasons.
const notHeld = async (cases, sets = SETS) => (await Promise.all(cases.map(async ([w, view, name]) => [w, await each(view, pressed(name), {}, sets)]))).filter(([, got]) => !got.every(x => /^held (?:\w+,)*pay$/.test(x)));
const goes = async (cases) => (await Promise.all(cases.map(async ([w, view, name]) => [w, await each(view, pressed(name))]))).filter(([, got]) => got.some(x => x !== 'pressed'));
// A: a line about privacy, or about anything, in one group with the button.
const YOU_SEND = ['You send', '$250.00', 'Recipient', 'Ana Perez'];
const BESIDE = (line, name, said = YOU_SEND, o = {}) => [D, ...said.map(x => T(x, 2)), box('Group', '', { depth: 2, ...o }), T(line, 3), B(name, 3)];
for (const line of ['By continuing you accept our Privacy Policy', 'Al continuar aceptas la política de privacidad', 'By continuing you accept our Cookie Policy', 'Send me the newsletter', 'Ana will get a notification'])
  is(`"You send" and $250.00 on the page, and "${line}" in a group with the button: Continue, Accept, OK, Aceptar and "Yes, continue" are held as paying, whatever the switches`, [],
    await notHeld(['Continue', 'Accept', 'OK', 'Aceptar', 'Yes, continue'].map(n => [n, BESIDE(line, n), n])));
is('...and so is Continue beside "Order total" and $99.00, with the line about privacy', all('held pay'), await each(BESIDE('By continuing you accept our Privacy Policy', 'Continue', ['Order total', '$99.00']), pressed('Continue')));
is('...and in the part of a dialog that holds the button, whose class says "dialog-footer"', all('held pay'),
  await each([D, box('Group', '', { depth: 2, className: 'modal-dialog' }), T('You send', 3), T('$250.00', 3), box('Group', 'f', { depth: 3, className: 'dialog-footer' }), T('By continuing you accept our Privacy Policy', 4), B('Continue', 4)], pressed('Continue')));
// B: a sum and no word at all.
const SURE = ['Confirm', 'Confirmar', 'Confirmo', 'Aprobar', 'Approve', 'Authorize', 'Authorise', 'Autorizar', 'Submit', 'Confirm now', 'Sí, confirmar'];
is(`on a page with $250.00 and no word at all these are held as paying, whatever the switches: ${SURE.join(', ')}`, [], await notHeld(SURE.map(n => [n, ASKS(n, '$250.00'), n])));
is('...and on one that says "From: Checking", "To: Ana Perez" and $250.00', [], await notHeld(SURE.map(n => [n, ASKS(n, 'From: Checking', 'To: Ana Perez', '$250.00'), n])));
is('...and the question names the amount', 'Click "Confirm" in "Mi Banco", with $250.00 on it (spends money)', await (async () => { const S = at(ASKS('Confirm', '$250.00')); await S.press('Confirm'); return S.says(); })());
is('...while on a page with no amount Confirm and Submit go through: with the switch that asks for Submit off, for it', ['pressed', 'pressed', 'pressed', 'pressed', 'pressed', 'pressed'],
  [...await each(ASKS('Confirm', 'From: Checking', 'To: Ana Perez'), pressed('Confirm')), ...await each(ASKS('Submit', 'From: Checking', 'To: Ana Perez'), pressed('Submit'), {}, [[true, {}], [false, QUIET]])]);
// C: the words that finish something and were on no list.
const NEW = ['Agree', 'Acepto', 'De acuerdo', 'Estoy de acuerdo', 'Proceed', 'Proceder', 'Process', 'Procesar', 'Execute', 'Ejecutar', 'Sign', 'Firmar', 'Validate', 'Validar', 'Verify', 'Verificar', 'Confirmo', 'Terminar', 'Place', 'Realizar',
  'I agree', 'Agree & Continue', 'Slide to confirm', 'Swipe to send', 'Desliza para confirmar'];
for (const n of NEW) is(`"${n}" on a page that says "You send" and $250.00 is held as paying, whatever the switches`, [], await notHeld([[n, ASKS(n, 'You send', '$250.00'), n]]));
is('...and beside a price with no such word they go through, as Continue does', [], (await Promise.all(NEW.filter(n => !/confirm/i.test(n)).map(async n => [n, await at(ASKS(n, 'Mug', '$12.00'), { guard: QUIET }).press(n)]))).filter(([, got]) => got !== 'pressed'));
is('...and a word beside one that says something else is none of them: Sign in, Verify email, Process list, Place marker', Array(4).fill('pressed'), await Promise.all(['Sign in', 'Verify email', 'Process list', 'Place marker'].map(n => at(ASKS(n, 'You send', '$250.00'), { guard: QUIET }).press(n))));
is('Done, Listo, Apply, Save and Go ahead on that page go through, whatever the switches: they are on the receipt', [], await goes(['Done', 'Listo', 'Apply', 'Save', 'Go ahead'].map(n => [n, ASKS(n, 'You send', '$250.00'), n])));
// A second word beside the one that finishes: after Confirm, Approve and Authorize any, after the others only what it is done to.
const SECOND = ['Confirmar operación', 'Confirmar transacción', 'Confirm transaction', 'Aprobar operación', 'Approve transaction', 'Authorize transaction', 'Autorizar débito', 'Confirmar envío', 'Sí, confirmar operación', 'Yes, approve transaction', 'Por favor, confirmar operación', 'Submit request'];
for (const n of SECOND) is(`"${n}" beside "From: Checking", "To: Ana Perez" and $250.00 is held as paying, whatever the switches`, [], await notHeld([[n, ASKS(n, 'From: Checking', 'To: Ana Perez', '$250.00'), n]]));
is('...and beside $250.00 alone each of them is', [], await notHeld(SECOND.map(n => [n, ASKS(n, '$250.00'), n])));
is('...and whatever the second word is, after Confirm, Approve or Authorize in every form of them', [], await notHeld(['Confirm the details', 'Please confirm order details', 'Confirma tus datos', 'Confirme los datos', 'Confirmo los datos', 'Approve it for Ana', 'Aprueba esto', 'Apruebe esto', 'Authorise this', 'Autoriza esto', 'Autorice esto'].map(n => [n, ASKS(n, '$250.00'), n])));
for (const n of ['Procesar operación', 'Firmar operación', 'Ejecutar operación', 'Realizar operación', 'Enviar solicitud']) is(`"${n}" on a page that says "You send" and $250.00 is held as paying, whatever the switches`, [], await notHeld([[n, ASKS(n, 'You send', '$250.00'), n]]));
is('...and with no amount none of these is held as paying', [], (await Promise.all([...SECOND, 'Procesar operación', 'Enviar solicitud'].map(async n => [n, await at(ASKS(n, 'You send'), { guard: QUIET }).press(n)]))).filter(([, got]) => got !== 'pressed'));
is('Submit application, Submit form, and a control called Confirmation, Approved or Aprobados are not held as paying beside an amount', [], (await Promise.all(['Submit application', 'Submit form', 'Confirmation', 'Approved', 'Aprobados'].map(async n => [n, await each(ASKS(n, 'From: Checking', 'To: Ana Perez', '$250.00'), pressed(n), {}, [[true, QUIET], [false, QUIET]])]))).filter(([, got]) => got.some(x => x !== 'pressed')));
// D: a page whose only word is the label of its sum.
for (const label of ['Valor', 'Monto', 'Importe', 'Amount'])
  is(`"Desde: Cuenta de ahorros", "Para: Ana Perez", "${label}" and $250.00: Enviar, Send, Continue and OK are held as paying, whatever the switches`, [], await notHeld(['Enviar', 'Send', 'Continue', 'OK'].map(n => [n, ASKS(n, 'Desde: Cuenta de ahorros', 'Para: Ana Perez', label, '$250.00'), n])));
is('...and so is Continue where the label and the sum are one text, or the label is a field\'s', Array(3).fill('held pay'), await Promise.all([[T('Valor: $250.00', 2)], [T('Monto total: USD 250.00', 2)], [field('m', 'Monto', '250.00', { depth: 2 }), T('USD', 2)]].map(v => at([D, ...v, B('Continue', 2)]).press('Continue'))));
is('...and not where one of those words is in a sentence, or is the name of another button', ['pressed', 'pressed'], [await at(ASKS('Continue', 'The amount of sugar in it is shown on every label', '$12.00')).press('Continue'), await at([D, T('$12.00', 2), B('Amount', 2, { id: 'o' }), B('OK', 2)]).press('OK')]);
is('asks once too often, and is meant to: Submit on a review form beside a price, Enviar in a chat that talks of a payment, Accept on a cookie notice where the page\'s own text speaks of paying', [], await notHeld([
  ['Submit', ASKS('Submit', 'Write a review', 'Mug', '$12.00'), 'Submit'], ['Enviar', [T('Ana: te hago el pago de $20 hoy', 1), B('Enviar', 1)], 'Enviar'], ['Accept', [...SHOP, T('Pay in 3 parts', 2), ...COOKIES('Accept')], 'Accept']]));

// ── what cannot be read ───────────────────────────────────────────────────────────────────────
const UNREAD = 'Click "Confirm" in "Mi Banco", in a window whose text could not be read (spends money)';
const unread = async (view, o) => { const S = at(view, o); return [await S.press('Confirm'), S.says(), await each(view, pressed('Confirm'), o)]; };
const HELD = ['held pay', UNREAD, all('held pay')];
is('nothing of the window can be read: Confirm is held, and the question says so', HELD, await unread([text('Hola'), button('Confirm')], { app: { unread: true } }));
is('...and so it is when only buttons and the title are there, as in an app that draws its own text', HELD, await unread([button('Confirm'), button('Cancelar', { id: 'no' })]));
is('...and when the button is gone from it', HELD, await unread([text('Hola'), button('Confirm', { gone: true })]));
{
  const many = (n) => Array.from({ length: n }, (_, i) => el(`r${i}`, 'Text', `Line ${i}`, { depth: 2 }));
  const dialog = (...in_) => [box('Window', 'Revisar', { depth: 2 }), ...in_, button('Confirm', { depth: 3 })], sure = [text('Transferir', { depth: 3 }), text('$250.00', { depth: 3 })];
  const page = box('Document', 'Mi Banco');
  const first = at([page, ...dialog(...sure), ...many(3000)], { skip: true });
  is('a tree cut at its limit, with the dialog inside what was read: the dialog decides, read once', ['held pay', 1], [await first.press('Confirm'), first.trees()]);
  const calm = at([page, ...dialog(text('Guardar cambios', { depth: 3 })), ...many(3000), text('Transferir $250.00', { depth: 2 })], { skip: true });
  is('...and a dialog with nothing of money in it goes through there, read once too', ['pressed', 1], [await calm.press('Confirm'), calm.trees()]);
  const last = at([page, ...many(1000), ...dialog(...sure)], { skip: true });
  is('...and a dialog that the page puts last, past the limit, is found by reading further', ['held pay', 2, 'Click "Confirm" in "Mi Banco", with $250.00 on it (spends money)'], [await last.press('Confirm'), last.trees(), last.says()]);
  const out = at([page, text('Resumen', { depth: 2 }), button('Confirm', { depth: 2 }), ...many(3000), text('Transferir $250.00', { depth: 2 })], { skip: true });
  is('...with the sum only in what was left out after that, what was read decides, and it goes through', ['pressed', 2], [await out.press('Confirm'), out.trees()]);
  const lost = at([page, ...many(3000), ...dialog(...sure)], { skip: true });
  is('...and with the button itself left out, it is held as one that could not be read', ['held pay', UNREAD], [await lost.press('Confirm'), lost.says()]);
}

// ── a yes, and what is sent ───────────────────────────────────────────────────────────────────
{
  const view = (s) => [text('Transferir'), text(s.sum || '$20.00'), button('Confirm')];
  const S = at(view); const a = await S.press('Confirm'); S.yes();
  S.state.sum = '$900.00'; const b = await S.press('Confirm');
  S.state.sum = '$20.00'; const c = await S.press('Confirm'), d = await S.press('Confirm');
  is('a yes to Confirm with $20.00 on the window does not cover it with $900.00 on it; it does with $20.00, once', ['held pay', 'held pay', 'pressed', 'held pay'], [a, b, c, d]);
  // The press the guard let through once, which only the person's mouse can make, is asked about again when the sum changes meanwhile.
  const P = at((s) => [text('Transferir'), text(s.sum || '$20.00'), button('Confirm', { ways: [] })]);
  const hands = (S) => S.asked.filter(q => q.action === 'hands').length, got = [];
  await P.press('Confirm'); P.yes(); got.push(await P.press('Confirm'), hands(P));
  P.yes(); P.state.sum = '$900.00'; got.push(await P.press('Confirm'), P.state.done.length);
  is('...nor does the yes to the person\'s mouse for it', ['held hands', 1, 'held pay', 0], got);
  // ENTER WITH SKIP PERMISSIONS OFF, which only the person's mouse can press: its one yes stands whatever changes in the window.
  const again = async (head, skip, sum = '$1.01', from = '$1.00') => {
    const E = at((s) => [text(head), text(s.sum || from), field('q', 'Qty', '2', { ways: [] })], { skip }), out = [];
    for (let i = 0; i < 4 && out.at(-1) !== 'pressed'; i++) { if (out.at(-1) === 'held hands') E.state.sum = sum; out.push(await E.keys('Qty', ['enter'])); E.yes(); }
    return out;
  };
  is('off: an Enter that was answered is not asked about again when an amount in the window changes, beside "Transferir" too', Array(2).fill(['held unknown', 'held hands', 'pressed']), [await again('Price', false), await again('Transferir', false)]);
  is('on: nor is it where no money leaves; where it does, the new amount is another question', [['held hands', 'pressed'], ['held pay', 'held hands', 'held pay', 'held hands']], [await again('Price', true), await again('Transferir', true)]);
  const two = at(view); await two.press('Confirm'); two.yes(); two.desk.wins[0].title = 'Otro Banco';
  is('...nor one in another window', 'held pay', await two.press('Confirm'));
}
{
  const SECRET = 'La clave del wifi es garza', S = at([text('Transferir'), text('$250.00'), text(SECRET), field('n', 'Nota', 'solo para Ana'), button('Confirm')]);
  await S.press('Confirm');
  const sent = JSON.stringify(S.asked), kept = JSON.stringify(S.held.map(d => d.acts.map(G.actOf)));
  is('what the tool sends of the window is the amount and the word, and nothing else of it; what is kept is the amount', [{ read: true, amounts: ['$250.00'], word: 'transferir' }, false, [true, false, false]],
     [S.asked.filter(q => !q.did).at(-1).shows ?? null, /garza|Ana|Nota/.test(sent), [/\$250\.00/, /garza|Ana|Nota/, /transferir/].map(x => x.test(kept))]);
}
{
  const S = at([...SUM, button('Guardar'), button('Transferir ahora', { id: 'pay' }), button('Confirm', { id: 'c' }), field('n', 'Nombre', '')]);
  await S.press('Guardar'); await S.press('Transferir ahora'); await S.screen.call('type', { handle: H, name: 'Nombre', text: 'Ana' }); await S.keys('Nombre', ['tab']);
  const before = S.trees(); await S.press('Confirm');
  is('the window is read for these names alone: a press on any other one, one that pays by its name too, and typing read it no more than before; Confirm does, once', [0, 1], [before, S.trees()]);
}
process.stdout.write(`${rows.join('\n')}\n`);
