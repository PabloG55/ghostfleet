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
  const names = ['Amount', 'Monto', 'Importe', 'Valor'], gone = { app: { unread: true } };
  for (const n of names) is(`on: Enter in a field named ${n}, in a window that cannot be read, is held, and the question says that it could not be read`, ['held pay', `Press Enter in "${n}" in "Mi Banco", in a window whose text could not be read (spends money)`],
    await (async () => { const S = at(pay(n), { skip: true, ...gone }), r = await S.keys(n, ['enter']); return [r, S.says()]; })());
  is('off: those ask as they did', names.map(() => 'held unknown'), await Promise.all(names.map(n => at(pay(n), gone).keys(n, ['enter']))));
  is('on: Enter in any other field goes through when the window cannot be read', ['pressed', 'pressed', 'pressed'], await Promise.all(['Cliente', 'Reference', 'Cantidad'].map(n => at(pay(n), { skip: true, ...gone }).keys(n, ['enter']))));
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
is('...and one of another thing beside a sum is none: Transfer files, Renew session, Refund policy', Array(3).fill('pressed'), await Promise.all(['Transfer files', 'Renew session', 'Refund policy'].map(h => at([text(h), text('$250.00'), button('Confirm')]).press('Confirm'))));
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
