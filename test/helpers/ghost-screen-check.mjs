#!/usr/bin/env node
// USE THE SCREEN, everywhere but Windows itself: the guard's decision on a press, the hop from WSL
// to powershell.exe, the helper's protocol, and the ghost's tool (mcp/ghost-screen.mjs) driving a
// stand-in helper (test/helpers/screen-helper-stub.mjs) and asking a stand-in server.
//
// What this cannot show is that Windows does what the helper asks: that is the windows-latest job
// (.github/workflows/screen-windows.yml, test/helpers/screen-windows-check.mjs), on a real desktop.
// What it does show is everything on this side of that line: what is held and what is not, that
// nothing a ghost types can change the command line, that every character arrives as it was sent,
// that a held press never reaches the helper, the order a press is tried in (each way in the
// background, then the owner is asked for the person's mouse and keyboard), what an Esc and the
// person's typing do while the ghost has them, and that the audit is told which way each press went.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; a row
// named #NA is a question that does not arise on this machine, with why.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as G from '../../lib/ghost-guard.mjs';
import * as M from '../../lib/ghosts-model.mjs';
import { markOwner } from '../../lib/ghost-watch.mjs';
import { Desk, el, field as box } from './screen-desk.mjs';
import { helperCommand, isWsl, findPowershell, wslWinPath, Helper, Screen as RealScreen, PAUSED, PAUSED_LOST, QUIET_MS, STAYED, NO_HAND_BACK, WIN_POWERSHELL, clickRoutes, keyPostable, macSignedIn, macLocked, LOCKED, macSourceHash,
         macApp, macBinary, macPlist, macStatus, macCommand, refusedWords, MAC_START, MAC_UNSET, MAC_UNSENT } from '../../lib/ghost-screen.mjs';

// Every app here is one macOS knows and that is no password manager: which app a window is of is asked of
// the Mac by its process (test/helpers/ghost-vaults-check.mjs), and these processes are made up.
const apps = async (pids) => new Map(pids.map(p => [p, { id: `example.acme.app${p}`, path: '' }]));
class Screen extends RealScreen { constructor(o) { super({ apps, ...o }); } }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STUB = path.join(root, 'test/helpers/screen-helper-stub.mjs');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-screen-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const ops = (dir) => read(path.join(dir, 'ops.jsonl')).split('\n').filter(Boolean).map(l => JSON.parse(l));

// ── the guard: what a press is held for ───────────────────────────────────────────────────────
const W = { title: 'Stand-in invoices', process: 'powershell' };
// `shows`: its tool read the window and found no money about to leave there (THE WINDOW, in ghost-window-check.mjs).
const shows = { read: true, amounts: [], word: '' };
const click = (name, extra = {}) => ({ action: 'click', target: { name, type: 'Button', ...extra }, window: W, shows });
const verdict = (req, guard = {}) => { const d = G.screenDecide(req, guard); return d.verdict === 'hold' ? `hold ${d.acts[0].reasons.join(',')}` : d.verdict; };

is('a click on "Emitir" is held as one that issues', 'hold issue', verdict(click('Emitir')));
is('… and with the mnemonic Windows marks in its name ("&Emitir")', 'hold issue', verdict(click('&Emitir')));
is('… and accented and in capitals ("EMISIÓN")', 'hold issue', verdict(click('EMISIÓN')));
is('Autorizar, Enviar al cliente and Send invoice are held as issuing', ['hold issue', 'hold issue', 'hold issue'],
   ['Autorizar', 'Enviar al cliente', 'Send invoice'].map(n => verdict(click(n))));
is('Eliminar, Anular factura, Delete and Void are held as voiding', ['hold void', 'hold void', 'hold void', 'hold void'],
   ['Eliminar', 'Anular factura', 'Delete', 'Void'].map(n => verdict(click(n))));
is('a bare Cancelar or Cancel is not held: it closes a dialog', ['allow', 'allow'], ['Cancelar', 'Cancel'].map(n => verdict(click(n))));
is('… but Cancelar factura and Cancel order are', ['hold void', 'hold void'], ['Cancelar factura', 'Cancel order'].map(n => verdict(click(n))));
// SPENDS MONEY (screenPays): "Pay" and "Pagar" went through while Send and Delete waited.
const says = (names, extra) => names.map(n => [n, verdict(click(n, extra))]).filter(([, v]) => v !== 'hold pay').map(([n]) => n);
is('Pay, Pagar, Buy and Comprar are held as spending money, with the mnemonic and in capitals', Array(6).fill('hold pay'), ['Pay', 'Pagar', 'Buy', 'Comprar', '&Pay', 'PAGAR'].map(n => verdict(click(n))));
is('… and every usual form of them, in English and in Spanish: none goes through', [], says(['Pay now', 'Pay $20', 'Pay $20.00 now', 'Pay with card', 'Pay bill', 'Pay statement balance', 'Tap to pay', 'Apple Pay',
  'Buy now', 'Buy it now', 'Buy with Apple Pay', 'Checkout', 'Check out', 'Check-out', 'Proceed to checkout', 'Place order', 'Place your order', 'Place order · $20', 'Order now', 'Order $20', 'Purchase', 'Complete purchase',
  'Complete your purchase', 'Confirm payment', 'Make a payment', 'Continue to payment', 'Payment', 'Pre-order', 'Donate', 'Subscribe',
  'Pagar ahora', 'Pagar $20', 'Pagar con tarjeta', 'Paga ahora', 'Págalo', 'Proceder a pagar', 'Comprar ahora', 'Compra ahora', 'Confirmar pago', 'Procesar pago', 'Realizar pedido', 'Hacer pedido', 'Finalizar compra', 'Pago', 'Suscríbete']));
is('… and a word that only has those letters, or only names a thing, is not held: none is', [], ['Payment history', 'Payee', 'Payees', 'Buyers', 'Buyer', 'Payments', 'Payroll', 'Payable', 'Accounts payable', 'Paid', 'Payslip',
  'Payment method', 'Payment details', 'Confirm payment method', 'Payment plan', 'Pay period', 'Pay stubs', 'Pay date', 'Net pay', 'Repay', 'Payload', 'Display', 'Buyout', 'Buy list', 'Amount to pay', 'How to pay', 'Ways to pay',
  'Orders', 'Order history', 'Order details', 'Order status', 'Order complete', 'Order by', 'Order #1234', 'Order 1234', 'Your order has shipped', 'Sort order', 'Border', 'Reorder', 'Purchase orders', 'Purchase order', 'Purchase history',
  'Checkout date', 'Check-out time', 'Historial de pagos', 'Pagos', 'Pagado', 'Registrar pago', 'Nuevo pago', 'Pago realizado', 'Método de pago', 'Formas de pago', 'Cómo pagar', 'Cuentas por pagar', 'Total a pagar', 'Valor a pagar',
  'Compras', 'Nueva compra', 'Compra de marzo', 'Compra 001', 'Compra a proveedor', 'Compras y gastos', 'Compra y venta', 'Orden de compra', 'Órdenes de compra', 'Comprador', 'Compradores', 'Pedidos', 'Pedir ayuda',
  'Guardar', 'Save', 'Next', 'Total', 'Continue'].filter(n => verdict(click(n)) !== 'allow'));
is('… by its tooltip when it has no name; Enter or Space on it is a press too; and as text in a list it is one as well', ['hold pay', 'hold pay', 'hold pay', 'hold pay'],
   [verdict(click('', { help: 'Pagar' })), ...['enter', 'space'].map(k => verdict({ action: 'type', target: { name: 'Pay', type: 'Button' }, window: W, keys: [k] })), verdict(click('Pay', { type: 'Text' }))]);
is('… but a tab, a field to write in and an address that is opened spend nothing', ['allow', 'allow', 'allow'], ['TabItem', 'Edit', 'Address'].map(type => verdict(click('Payment', { type }))));
is('… whatever the switches say, since none is its own: the three off, and Spends money off, which is covered while the screen is in use', ['hold pay', 'hold pay'],
   [verdict(click('Pay'), { screen: { issue: false, void: false, unknown: false } }), verdict(click('Pay'), { switches: { money: false } })]);
is('… and one that sends as it pays is held for both', 'hold issue,pay', verdict(click('Submit payment')));
// The words that say money leaves (moneyLeaves), the list of the ghost's own browser: each has its row in ghost-skip-check.mjs.
is('Transfer, Transferir, Withdraw, Recargar, Renew, Confirmar reserva and Confirm $20 are held as paying too, and Enviar dinero and Send money for both', [...Array(7).fill('hold pay'), 'hold issue,pay', 'hold issue,pay'],
   ['Transfer', 'Transferir', 'Withdraw', 'Recargar', 'Renew', 'Confirmar reserva', 'Confirm $20', 'Enviar dinero', 'Send money'].map(n => verdict(click(n))));
is('… by a key on it, by its tooltip when it has no name, and by its kind a link, a menu item or a line of text all the same', Array(6).fill('hold pay'),
   [...['enter', 'space'].map(k => verdict({ action: 'type', target: { name: 'Withdraw', type: 'Button' }, window: W, keys: [k] })), verdict(click('', { help: 'Transferir' })), ...['Hyperlink', 'MenuItem', 'Text'].map(type => verdict(click('Renew', { type })))]);
is('… and a tab, a field and an address with such a word or an amount spend nothing, as with Payment', Array(6).fill('allow'), ['TabItem', 'Edit', 'Address'].flatMap(type => ['Transfer', 'Confirm $20'].map(n => verdict(click(n, { type })))));
is('… and a no to the person\'s mouse for one of them is a no to the thing itself', ['strict', 'mouse'], ['Transferir', 'Guardar'].map(n => (G.mouseOnly([{ kind: 'screen', action: 'hands', does: 'click', name: n, type: 'Button' }]) ? 'mouse' : 'strict')));
{
  // Allow once or No, every time: an Always kept from before, by its name or for the very press, covers none.
  const paid = G.screenDecide(click('Pay'), {}), act = paid.acts?.[0] || {}, one = (name) => ({ kind: 'screen', process: 'powershell', name, type: 'Button' });
  const kept = { allows: [one('pay'), one('submit payment'), one('send'), { kind: 'call', fp: paid.fp, label: 'Pay' }].map((x, i) => ({ id: `aaaaa${i}`, at: 1, ...x })) };
  is('an Always for it is not read, whether it names the button or the very press, with Skip permissions on or off; one for Send in that program still counts', Array(2).fill([['hold', ['pay']], ['hold', ['issue', 'pay']], ['allow', null]]),
     [false, true].map(skip => ['Pay', 'Submit payment', 'Send'].map(n => { const d = G.screenDecide(click(n), kept, { skip }); return [d.verdict, (d.ran || d.acts)?.[0].reasons ?? null]; })));
  is('… and there is none to keep: it is Allow once or No', [true, []], [G.onceOnly(act), G.allowsFor(act, paid.fp)]);
  is('… and an Always for the person\'s mouse in that program is not one for the button', 'hold pay', verdict(click('Pay'), { allows: [{ id: 'aaaaaa', at: 1, kind: 'screen', hands: true, process: 'powershell' }] }));
  is('Skip permissions does not let it through, as it does Send: it is held as without it, and so is one that sends as it pays', ['hold', ['pay'], 'hold', ['issue', 'pay'], 'allow', ['issue']],
     ['Pay', 'Submit payment', 'Send'].flatMap(n => { const d = G.screenDecide(click(n), {}, { skip: true }); return [d.verdict, (d.ran || d.acts)?.[0].reasons]; }));
  is('the box and the audit say why in words', 'Click "Pay" in "Stand-in invoices" (spends money)', M.holdPlain({ acts: [G.actOf(act)] }));
}
is('Guardar, Nuevo and Buscar are not held', ['allow', 'allow', 'allow'], ['Guardar', 'Nuevo', 'Buscar'].map(n => verdict(click(n))));
is('a word inside another word is not one ("Reenviarlo" is not held, "Sendero" is not)', ['allow', 'allow'],
   ['Reenviarlo', 'Sendero'].map(n => verdict(click(n))));
is('a click on something with no name is held as unknown', 'hold unknown', verdict(click('')));
is('… unless its tooltip names it, and then by that ("" with help "Enviar")', 'hold issue', verdict(click('', { help: 'Enviar' })));
is('with issue off, Emitir runs', 'allow', verdict(click('Emitir'), { screen: { issue: false } }));
is('… and voiding is still held', 'hold void', verdict(click('Anular'), { screen: { issue: false } }));
is('with void off, Anular runs', 'allow', verdict(click('Anular'), { screen: { void: false } }));
is('with unknown off, a click with no name runs', 'allow', verdict(click(''), { screen: { unknown: false } }));
is('a ghost with no screen settings gets every switch on', { issue: true, void: true, unknown: true }, G.guardOf({}).screen);
is('a switch that is not false stays on (a string "false" is not off)', { issue: true, void: true, unknown: false },
   G.guardOf({ screen: { issue: 'false', void: 0, unknown: false } }).screen);

const field = (name, extra = {}) => ({ name, type: 'Edit', editable: true, ...extra });
const type = (t, text, keys = []) => ({ action: 'type', target: t, window: W, text, keys });
is('typing into a field is not a press', 'allow', verdict(type(field('Cliente'), 'Acme Norte')));
is('… nor Tab, arrows, Backspace or Ctrl+A in it', 'allow', verdict(type(field('Cliente'), '', ['tab', 'Shift+Tab', 'left', 'backspace', 'ctrl+a'])));
is('Enter in a field is held as unknown: it presses whatever the form makes its default', 'hold unknown', verdict(type(field('Monto'), '10', ['enter'])));
is('… and so is a shortcut (Ctrl+S) or a function key (F12)', ['hold unknown', 'hold unknown'],
   [['ctrl+s'], ['f12']].map(k => verdict(type(field('Monto'), '', k))));
is('Enter on a button is judged by the button: Emitir held, Guardar not', ['hold issue', 'allow'],
   ['Emitir', 'Guardar'].map(n => verdict(type({ name: n, type: 'Button' }, '', ['enter']))));
is('Tab on a button is free', 'allow', verdict(type({ name: 'Emitir', type: 'Button' }, '', ['tab'])));
is('look, tree, windows and focus are never held, even on nothing with a name', ['allow', 'allow', 'allow', 'allow'],
   ['look', 'tree', 'windows', 'focus'].map(action => verdict({ action, target: {}, window: {} })));
is('an action the guard does not know is held as unknown', 'hold unknown', verdict({ action: 'drag', target: { name: 'Guardar' }, window: W }));
is('… and with unknown off, it is not', 'allow', verdict({ action: 'drag', target: { name: 'Guardar' }, window: W }, { screen: { unknown: false } }));
is('key spellings are one: Control+Return is ctrl+enter, shift+ctrl+a is ctrl+shift+a', ['ctrl+enter', 'ctrl+shift+a'],
   [G.keyNorm('Control+Return'), G.keyNorm('shift+ctrl+a')]);

// The owner's own rules, in their exact form.
is('a click rule\'s form is the name as the guard reads it', { click: 'imprimir*' }, G.formOf({ click: '&Imprimír*' }));
is('a click rule that is only * is refused (it would hold every click)', null, G.formOf({ click: '**' }));
is('a click rule reads in plain words', 'a click on "imprimir*"', G.ruleWords({ click: 'imprimir*' }));
const ruleOn = { rules: [{ id: 'abc123', words: 'ask before printing', state: 'on', rule: { click: 'imprimir*' } }] };
is('a click rule that is on holds a click on what it names', 'hold rule:abc123', verdict(click('Imprimir factura'), ruleOn));
is('… and not on something else', 'allow', verdict(click('Guardar'), ruleOn));
is('a proposed click rule holds nothing until the owner confirms it', 'allow',
   verdict(click('Imprimir factura'), { rules: [{ ...ruleOn.rules[0], state: 'proposed' }] }));
is('a click rule never holds a call that is not on the screen', false, G.matches({ click: 'send*' }, { kind: 'tool', tool: 'send_message' }));
is('an http rule never holds a press on the screen', false,
   G.matches({ method: '*', host: '127.0.0.1:8899', path: '/*' }, G.screenAct(click('Guardar'))));

// Always and Allow once.
// A guard broken so that nothing is held must turn the rows below red, not stop this before it
// prints any: each held act stands in as an empty one when there is none.
const firstAct = (d) => d.acts?.[0] ?? { kind: 'screen', reasons: [] };
const held = G.screenDecide(click('Emitir'), {});
const always = G.allowsFor(firstAct(held), held.fp);
is('Always on a named press is that name in that program', [{ kind: 'screen', process: 'powershell', name: 'emitir', type: 'Button' }], always);
const withAlways = { allows: always.map((x, i) => ({ ...x, id: `aa000${i}`, at: 1 })) };
is('… after which that click runs', 'allow', verdict(click('Emitir'), withAlways));
is('… but not the same name in another program', 'hold issue', verdict({ ...click('Emitir'), window: { title: 'x', process: 'other' } }, withAlways));
const blindHold = G.screenDecide(type(field('Monto'), '', ['enter']), {});
is('Always on a blind press is that exact press only, never every Enter', 'call', G.allowsFor(firstAct(blindHold), blindHold.fp)[0]?.kind);
const unnamed = G.screenDecide(click(''), {});
is('Always on a press with no name is that exact press only', 'call', G.allowsFor(firstAct(unnamed), unnamed.fp)[0]?.kind);
is('the same press has the same fingerprint wherever it was on the screen', true,
   G.screenDecide({ ...click('Emitir'), point: [1, 2] }, {}).fp === G.screenDecide({ ...click('Emitir'), point: [800, 600] }, {}).fp);
is('typed text is part of the fingerprint', false,
   G.screenDecide(type({ name: 'Emitir', type: 'Button' }, 'a'), {}).fp === G.screenDecide(type({ name: 'Emitir', type: 'Button' }, 'b'), {}).fp);
const pw = (length, keys = ['enter']) => ({ action: 'type', target: field('Clave', { password: true }), window: W, keys, length });
is('into a password field, only the length counts: the text is never sent', [true, false],
   [G.screenDecide(pw(7), {}).fp === G.screenDecide(pw(7), {}).fp, G.screenDecide(pw(7), {}).fp === G.screenDecide(pw(8), {}).fp]);
is('… and the act keeps the length, not the text', [7, undefined], [G.screenAct(pw(7)).length, G.screenAct(pw(7)).text]);
is('what a held press keeps holds no typed text', ['action', 'blind', 'key', 'kind', 'name', 'process', 'reasons', 'type', 'window'],
   Object.keys(G.actOf(firstAct(G.screenDecide(type(field('Monto'), 'secret words', ['enter']), {})))).sort());

// The person's mouse and keyboard (`hands`): asked for only when a press cannot be made in the
// background, and always asked, whatever the switches say.
const hands = (press, win = W) => ({ action: 'hands', window: win, press });
is('the person\'s mouse and keyboard are always asked for, even for a press nothing holds', 'hold hands', verdict(hands(click('Guardar'))));
is('… with every screen switch off too', 'hold hands', verdict(hands(click('Guardar')), { screen: { issue: false, void: false, unknown: false } }));
const handsHeld = G.screenDecide(hands(click('Guardar')), {});
const handsAlways = G.allowsFor(firstAct(handsHeld), handsHeld.fp);
is('Always on them is that program, not that press', [{ kind: 'screen', hands: true, process: 'powershell' }], handsAlways);
const withHands = { allows: handsAlways.map((x, i) => ({ ...x, id: `bb000${i}`, at: 1 })) };
is('… after which they are not asked for again in that program, for another press either', ['allow', 'allow'],
   [verdict(hands(click('Guardar')), withHands), verdict(hands(type(field('Cliente'), 'x')), withHands)]);
is('… but they are in another program', 'hold hands', verdict(hands(click('Guardar'), { title: 'x', process: 'notepad' }), withHands));
is('… and that Always never lets a held press through: Emitir is still asked', 'hold issue', verdict(click('Emitir'), withHands));
is('… nor does an Always on a named press give the person\'s hands', 'hold hands', verdict(hands(click('Emitir')), withAlways));
is('asking for them keeps what the press was, never typed text', [['action', 'does', 'kind', 'name', 'process', 'reasons', 'type', 'window'], 'type'],
   [Object.keys(G.actOf(firstAct(G.screenDecide(hands(type(field('Cliente'), 'secret words')), {})))).sort(),
    firstAct(G.screenDecide(hands(type(field('Cliente'), 'secret words')), {})).does]);
is('their fingerprint is the press\'s: two presses are two asks, the same press twice is one', [false, true],
   [G.screenDecide(hands(click('Guardar')), {}).fp === G.screenDecide(hands(click('Nuevo')), {}).fp,
    G.screenDecide(hands(click('Guardar')), {}).fp === G.screenDecide(hands(click('Guardar')), {}).fp]);
is('a click rule never holds them: the press was judged already', 'hold hands', verdict(hands(click('Imprimir factura')), ruleOn));
// Delete on a row, a file or a record deletes it; in a field it deletes a letter.
const onList = (keys) => ({ action: 'type', target: { name: 'Facturas', type: 'List' }, window: W, keys });
is('Delete on something that is not a field is held as voiding', ['hold void', 'hold void'], [verdict(onList(['delete'])), verdict(onList(['Shift+Del']))]);
is('… and with void off it runs', 'allow', verdict(onList(['delete']), { screen: { void: false } }));
is('… while Delete in a field is not held', 'allow', verdict(type(field('Cliente'), '', ['delete'])));

// The protected files: the ghost can never write who may use the screen.
const ctx = G.contextOf({ dir: path.join(tmp, 'ghosts/steady-heron'), home: path.join(tmp, 'ghosts') });
is('a ghost cannot write who may use the screen', 'deny',
   G.decide('Write', { file_path: path.join(tmp, 'ghosts', G.SCREEN_FILE), content: '{}' }, {}, ctx).verdict);
is('… nor who may use this computer', 'deny',
   G.decide('Write', { file_path: path.join(tmp, 'ghosts', G.COMPUTER_FILE), content: '{}' }, {}, ctx).verdict);
is('… nor the language it is held to answer in', 'deny',
   G.decide('Write', { file_path: path.join(tmp, 'ghosts', G.LANG_FILE), content: 'en' }, {}, ctx).verdict);
// …nor turn it on through fleet-ghost: with its session cleared from its environment the server
// would take it for the owner, so the command is refused before it runs, with every switch off too.
const allOff = { switches: { message: false, data: false, money: false, host: false } };
is('a ghost cannot run fleet-ghost screen, however it spells it, with every switch off',
   ['deny', 'deny', 'deny', 'deny', 'deny', 'deny'],
   ['fleet-ghost screen steady-heron on', 'unset CLAUDE_FLEET_SLOT; fleet-ghost screen steady-heron on', 'fleet-ghost --ghost x screen steady-heron on',
    'sh -c "fleet-ghost screen steady-heron on"', 'V=screen; fleet-ghost $V steady-heron on', 'echo screen | xargs fleet-ghost']
     .map(command => G.decide('Bash', { command }, allOff, ctx).verdict));
is('…while its other verbs still run as before', ['allow', 'allow', 'allow', 'allow'],
   ['fleet-ghost list', 'fleet-ghost ask "Can I use the screen?"', 'fleet-ghost --ghost "$G" allows', 'fleet-ghost rule abc123 --click "Imprimir*"']
     .map(command => G.decide('Bash', { command }, {}, ctx).verdict));
is('a screen tool call is not judged by the call guard: its own check does that', 'allow',
   G.decide('mcp__ghost-screen__click', { name: 'Emitir' }, {}, ctx).verdict);
is('only the ghost the entry was written for, made at that moment, counts', [true, false, false],
   [G.screenOf({ 'steady-heron': { created: 5 } }, 'steady-heron', 5), G.screenOf({ 'steady-heron': { created: 5 } }, 'steady-heron', 6),
    G.screenOf({ 'steady-heron': { created: 5 } }, 'quiet-tern', 5)]);

// ── the words the owner reads ─────────────────────────────────────────────────────────────────
is('a held click reads as what and where', 'Click "Emitir" in "Stand-in invoices"', M.actPlain(firstAct(held)));
is('a held Enter in a field says it can\'t be checked first', true, /^Press Enter in "Monto" in "Stand-in invoices" \(can't be checked first\)$/.test(M.holdPlain({ acts: [firstAct(blindHold)] }, [])));
is('a held Emitir says why in the owner\'s words', 'Click "Emitir" in "Stand-in invoices" (issues, authorizes or sends)', M.holdPlain({ acts: [firstAct(held)] }, []));
is('a ghost told it was held is told to do exactly that again on the screen', true,
   /Click "Emitir" in "Stand-in invoices"\. Do exactly the same thing on the screen again now/.test(M.holdNote({ id: 'h1', acts: [firstAct(held)] }, 'once', [])));
is('asking for the person\'s mouse reads as how long, where, and for what, with why',
   'Use the mouse and keyboard for a few seconds in "Stand-in invoices" to click "Guardar" (it could not be done in the background)', M.holdPlain({ acts: [firstAct(handsHeld)] }, []));
is('… and for typing, without the text', 'Use the mouse and keyboard for a few seconds in "Stand-in invoices" to type into "Cliente"',
   M.actPlain(firstAct(G.screenDecide(hands(type(field('Cliente'), 'secret words')), {}))));
is('… and for a shortcut a field takes as editing, which holds nothing on its own: the keys, not typing',
   'Use the mouse and keyboard for a few seconds in "Stand-in invoices" to press Ctrl+A in "Cliente"',
   M.actPlain(firstAct(G.screenDecide(hands({ action: 'type', target: field('Cliente'), window: W, keys: ['ctrl+a'], length: 0 }), {}))));
// DON'T, SAID TO THE PERSON'S MOUSE, is a no to the mouse. A ghost told not to try another way either
// dropped a whole job over one step. The note is made as lib/ghosts.mjs answerHold makes it, from the
// acts as the hold keeps them. `mouse`: only the mouse is refused; `strict`: the thing is.
const STRICT = /Do not do it, and do not try another way to do the same thing\. Say in one short line, in the owner's language, what you could not do\.$/;
const MOUSE = /That no is to their mouse and keyboard, not to the job\./;
const noTo = (acts, rules = []) => { const kept = acts.map(G.actOf); return M.holdNote({ id: 'h2', acts: kept }, 'no', rules, { mouse: G.mouseOnly(kept, rules) }); };
const kindOf = (n) => (STRICT.test(n) && !MOUSE.test(n) ? 'strict' : MOUSE.test(n) && !/do not try another way/.test(n) ? 'mouse' : `neither: ${n}`);
const refused = (press, rules) => kindOf(noTo(G.screenDecide(hands(press), {}).acts, rules));
const onKeys = (name, kind, keys) => ({ action: 'type', target: { name, type: kind, editable: kind === 'Edit' }, window: W, keys, text: '' });
const mouseNote = noTo(handsHeld.acts);
is('told no to the person\'s mouse, the ghost leaves it, does not ask again, goes on in the background within its rules, and says in one line what could not be done',
   [true, true, true, true, true, true, true],
   [/said no to: Use the mouse and keyboard .* to click "Guardar"\. That no is to their mouse and keyboard, not to the job\./, /Do not use them for it, and do not ask for them again for it: the same press made again would ask/,
    /Carry on with the job, as the owner's latest message leaves it, in the background/, /another way is fine here, where your usual rules allow it/,
    /if that press was itself to send, pay, delete or issue something, the no is to that too, whichever way/,
    /If no way is left, say in one short line, in the owner's language, what could not be done/, /A later message from the owner is a new request\.$/].map(re => re.test(mouseNote)));
is('… for a click, for typing into a field, and for Enter in an address bar alike', ['mouse', 'mouse', 'mouse', 'mouse'],
   [refused(click('Guardar')), refused(type(field('Cliente'), 'secret words')), refused(type(field('Email'), 'heron')), refused(onKeys('Address and search bar', 'Edit', ['enter']))]);
is('… but told no to one for a press that sends, issues, deletes, voids or pays, the thing itself is refused, whichever way', Array(8).fill('strict'),
   ['Enviar al cliente', 'Send', 'Emitir', 'Eliminar', 'Delete', 'Cancel order', 'Pagar', 'Pay now'].map(n => refused(click(n))));
is('… and for one with no name, one named so only by its tooltip, and Enter in a field to send with', ['strict', 'strict', 'strict'],
   [refused(click('')), refused(click('', { help: 'Enviar' })), refused(onKeys('Message', 'Edit', ['enter']))]);
is('… and for Delete on a list, after another key too, where the hold keeps only the first; in a field it deletes a letter', ['strict', 'strict', 'strict', 'mouse', 'mouse'],
   [refused(onList(['delete'])), refused(onList(['ctrl+a', 'delete'])), refused(onList(['cmd+backspace'])), refused(onKeys('Cliente', 'Edit', ['ctrl+a', 'delete'])), refused(onKeys('Cliente', 'Edit', ['delete', 'enter']))]);
is('… and for one under a click rule of the person\'s own, once they confirmed it', ['strict', 'mouse', 'mouse'],
   [refused(click('Imprimir factura'), ruleOn.rules), refused(click('Imprimir factura'), ruleOn.rules.map(r => ({ ...r, state: 'proposed' }))), refused(click('Guardar'), ruleOn.rules)]);
const plainHands = firstAct(handsHeld);
is('a no to anything else says what it always did: a press in the background, a command, a request, a browser press, a sign-in', Array(6).fill('strict'),
   [firstAct(held), { ...firstAct(held), name: 'Guardar' }, { kind: 'program', program: 'mail', reasons: ['message'] }, { kind: 'http', method: 'POST', host: '127.0.0.1:8899', path: '/orders', reasons: ['data'] },
    { kind: 'browser', action: 'click', origin: 'https://acme.example', name: 'Save', role: 'button', reasons: ['submit'] },
    { kind: 'browser', action: 'click', origin: 'https://acme.example', name: 'Continue', role: 'button', signin: 's1', login: '/login', page: 'acme.example/login', reasons: ['login'] }].map(x => kindOf(noTo([x]))));
is('… and so does one that mixes the mouse with any other act, or holds nothing', ['strict', 'strict', 'mouse', false],
   [kindOf(noTo([plainHands, { kind: 'program', program: 'mail', reasons: ['message'] }])), kindOf(noTo([firstAct(held), plainHands])), kindOf(noTo([plainHands, plainHands])), G.mouseOnly([])]);
is('… and the words of an act decide nothing: one named like the mouse, or with its reason, is not it', ['strict', 'strict'],
   [kindOf(noTo([{ ...firstAct(held), name: 'Use the mouse and keyboard' }])), kindOf(noTo([{ kind: 'program', program: 'mail', reasons: ['hands'] }]))]);
is('… and a yes to the mouse is told as before', [true, true], ['once', 'always'].map(k => M.holdNote({ id: 'h2', acts: [plainHands] }, k, [], { mouse: true }) === M.holdNote({ id: 'h2', acts: [plainHands] }, k, [])));
const md = M.claudeMd({ name: 'Steady Heron', screen: true });
is('the ghost\'s CLAUDE.md says the screen works in the background, how to retry, and what an Esc means', [true, true, true, true, false],
   [/Everything is done in the background first/.test(md), /nothingHappened: true/.test(md), /"paused: the person pressed Esc"/.test(md), /asks? the owner for their mouse and keyboard/.test(md),
    /When they move the mouse/.test(md)]);
is('… and that a no to the mouse alone leaves the job to go on without it', true,
   /When the answer says only the mouse and keyboard were refused, go on with the job in the background without them\./.test(md.replace(/\s+/g, ' ')));

// ── the hop: WSL to powershell.exe ────────────────────────────────────────────────────────────
is('off Windows, off WSL and off a Mac there is no screen, and it says so', true, /no screen to use/.test(helperCommand({ platform: 'linux', wsl: false }).error || ''));
is('a Mac whose helper is not made yet points the owner at the Edit sheet, and starts nothing', [true, undefined],
   [/not set up on this Mac yet.*Edit sheet/.test(helperCommand({ platform: 'darwin', env: { GHOSTFLEET_SCREEN_APP: path.join(tmp, 'none', 'Ghostfleet Screen.app') } }).error || ''),
    helperCommand({ platform: 'darwin', env: { GHOSTFLEET_SCREEN_APP: path.join(tmp, 'none', 'Ghostfleet Screen.app') } }).file]);
// ── how the Mac's helper is started ───────────────────────────────────────────────────────────
// macOS judges a program by the one responsible for it. The helper disclaims its parent for itself,
// but not when the program that began its chain has ended, since macOS then names the helper itself as
// responsible while still refusing it: a ghost's helper, under a tmux server whose starter a deploy had
// replaced, was refused with both switches on, while the sheet's own check, under the new one, was let.
// So everything starts it through lib/screen/mac-start.js. The app here is a stand-in: a script where
// the helper's program is, which macOS has never been asked about.
const MACAPP = path.join(tmp, 'Mac apps', 'Ghostfleet Screen.app'), MACBIN = macBinary(MACAPP);
fs.mkdirSync(path.dirname(MACBIN), { recursive: true });
fs.writeFileSync(path.join(MACAPP, 'Contents', 'Info.plist'), macPlist(macSourceHash()));
fs.writeFileSync(MACBIN, `#!/bin/sh
if [ "$1" = --status ]; then echo '{"accessibility":true,"recording":true}'; exit 0; fi
echo "$$|$#|$1|$2|$3|$GF_MARK"
read -r line; echo "said $line"; exit 7
`, { mode: 0o755 });
{
  const ran = [];
  const st = macStatus(MACAPP, { run: (f, a) => { ran.push([f, ...a]); return '{"accessibility":true,"recording":false}'; } });
  const start = ['/usr/bin/osascript', '-l', 'JavaScript', MAC_START, MACBIN];
  const c = helperCommand({ platform: 'darwin', env: { GHOSTFLEET_SCREEN_APP: MACAPP } });
  is('the ghost\'s helper on a Mac is started through mac-start.js, and so is the check behind the Edit sheet: one way in, so they cannot be judged as two programs',
     [[...start, '--serve'], [[...start, '--status']], { accessibility: true, recording: false }, true],
     [[c.file, ...(c.args || [])], ran, st, fs.existsSync(MAC_START)]);
}
{
  const NAMES = ['mac-start.js becomes the helper: the same process, its words one by one, its environment, its input and its exit code',
    'mac-start.js makes the helper its own responsible process to macOS, whoever started it', 'mac-start.js starts nothing but the helper',
    'the switch the owner\'s Open asks macOS to list is asked by a helper started the same way'];
  if (process.platform !== 'darwin') for (const n of NAMES) na(n, 'only a Mac has osascript, and a program macOS holds responsible for another');
  else {
    const run = (file, args, feed) => new Promise((resolve) => {
      const p = spawn(file, args, { env: { ...process.env, GF_MARK: 'ñ é = "x"' }, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', asked = '';
      p.stdin.on('error', () => {});
      p.stdout.on('data', (d) => {
        out += d;
        if (asked || !out.includes('\n')) return;
        // While it waits for its line: which program macOS holds responsible for it.
        const q = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.bindFunction('responsibility_get_pid_responsible_for_pid', ['int', ['int']]); $.responsibility_get_pid_responsible_for_pid(${p.pid})`], { stdio: ['ignore', 'pipe', 'ignore'] });
        asked = 'none'; let r = '';
        q.stdout.on('data', (x) => { r += x; });
        q.on('exit', () => { asked = r.trim(); p.stdin.write(`${feed}\n`); });
      });
      const t = setTimeout(() => p.kill(), 15000);
      p.on('exit', (code) => { clearTimeout(t); setTimeout(() => resolve({ pid: p.pid, out, code, asked }), 50); });
    });
    const c = macCommand(MACAPP, ['--serve', 'two words', '"q" $HOME é']);
    const r = await run(c.file, c.args, 'hello there');
    is(NAMES[0], [`${r.pid}|3|--serve|two words|"q" $HOME é|ñ é = "x"`, 'said hello there', 7], [...r.out.trim().split('\n'), r.code]);
    is(NAMES[1], String(r.pid), r.asked);
    const other = path.join(tmp, 'other-program');
    fs.writeFileSync(other, `#!/bin/sh\ntouch '${tmp}/other-ran'\n`, { mode: 0o755 });
    const o = await run('/usr/bin/osascript', ['-l', 'JavaScript', MAC_START, other], '');
    const none = await run('/usr/bin/osascript', ['-l', 'JavaScript', MAC_START], '');
    is(NAMES[2], [false, true, true], [fs.existsSync(path.join(tmp, 'other-ran')), o.code !== 0, none.code !== 0]);
    // screenSetup with everything it would run written down and nothing run: no box, no System Settings.
    const keep = process.env.GHOSTFLEET_SCREEN_APP, ran = [];
    process.env.GHOSTFLEET_SCREEN_APP = MACAPP;
    const { screenSetup } = await import('../../lib/ghosts.mjs');
    screenSetup({ open: 'recording' }, { run: (f, a) => { ran.push([f, ...a]); return ''; } });
    if (keep === undefined) delete process.env.GHOSTFLEET_SCREEN_APP; else process.env.GHOSTFLEET_SCREEN_APP = keep;
    is(NAMES[3], [['/usr/bin/osascript', '-l', 'JavaScript', MAC_START, MACBIN, '--request', 'recording'], ['/usr/bin/open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']], ran);
  }
}
{
  // The launcher is a file a ghost can read. Run by one, it is the helper started from its shell,
  // which the guard refuses by the helper's name: the name is in the file, since the guard reads the
  // script an osascript runs and takes the words after it for data.
  // Use this computer on, so what is refused is refused by that name and not held for being unread.
  const ctx = G.contextOf({ dir: path.join(tmp, 'ghosts', 'steady-heron'), home: path.join(tmp, 'ghosts') });
  const verdictOf = (command) => G.decide('Bash', { command }, {}, ctx, { computer: true }).verdict;
  const copy = path.join(tmp, 'notes.js');
  fs.copyFileSync(MAC_START, copy);
  is('a ghost that runs mac-start.js, or a copy of it under another name, is refused', ['deny', 'deny'],
     [verdictOf(`/usr/bin/osascript -l JavaScript '${MAC_START}' "$X" --serve`), verdictOf(`osascript -l JavaScript '${copy}' "$X" --serve`)]);
}
is('WSL is known by its variables', [true, true, false], [isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }), isWsl({ WSL_INTEROP: '/run/WSL/1' }),
  isWsl({}, () => '6.8.0-generic')]);
is('… or by its kernel', true, isWsl({}, () => '5.15.153.1-microsoft-standard-WSL2'));
is('powershell.exe from PATH first, then where Windows keeps it', ['/win/bin/powershell.exe', WIN_POWERSHELL, null],
   [findPowershell({ PATH: '/usr/bin:/win/bin' }, f => f === '/win/bin/powershell.exe' || f === WIN_POWERSHELL),
    findPowershell({ PATH: '/usr/bin' }, f => f === WIN_POWERSHELL), findPowershell({ PATH: '/usr/bin' }, () => false)]);
is('no powershell.exe reachable says what to check', true,
   /interop is off/.test(helperCommand({ platform: 'linux', wsl: true, env: { PATH: '' }, exists: () => false }).error || ''));
is('wslpath\'s answer loses its newline, and two lines are refused', ['C:\\x\\y.ps1', 'threw'],
   [wslWinPath('/x', () => 'C:\\x\\y.ps1\n'), (() => { try { wslWinPath('/x', () => 'a\nb\n'); return 'kept'; } catch { return 'threw'; } })()]);
is('on Windows itself it is the system PowerShell, by SystemRoot', 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
   helperCommand({ platform: 'win32', env: { SystemRoot: 'D:\\Win' } }).file);
is('the command line is fixed, the -SelfTest switch only when asked',
   [['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\h.ps1', '-Serve'], ['-Serve', '-SelfTest']],
   [helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1' }).args,
    helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1', selfTest: true }).args.slice(-2)]);
is('from WSL it starts in C:, which every Windows program takes as its folder', '/mnt/c',
   helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1' }).cwd);

// For real: a powershell.exe and a wslpath on PATH that are this stub, in folders a shell would split,
// and a helper script whose path has everything a command line can get wrong.
const BIN = path.join(tmp, 'Program Files', 'Windows PowerShell');
const WEIRD = path.join(tmp, 'Mis documentos', `it's "x" $HOME & 100%`);
fs.mkdirSync(BIN, { recursive: true }); fs.mkdirSync(WEIRD, { recursive: true });
// A wrapper, not a copy: node will not run a file named .exe as a module. exec keeps argv as it came.
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
fs.writeFileSync(path.join(BIN, 'powershell.exe'), `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(STUB)} "$@"\n`);
fs.chmodSync(path.join(BIN, 'powershell.exe'), 0o755);
fs.writeFileSync(path.join(BIN, 'wslpath'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(path.join(tmp, 'wslpath.json'))}, JSON.stringify(process.argv.slice(2)));
process.stdout.write('\\\\\\\\wsl.localhost\\\\Ubuntu' + process.argv[3].replace(/\\//g, '\\\\') + '\\n');
`);
fs.chmodSync(path.join(BIN, 'wslpath'), 0o755);
const script = path.join(WEIRD, 'ghost-screen.ps1');
fs.writeFileSync(script, '# stand-in\n');
const HOP = path.join(tmp, 'hop'); fs.mkdirSync(HOP);
process.env.PATH = `${BIN}:${process.env.PATH}`;
const cmd = helperCommand({ platform: 'linux', wsl: true, env: { PATH: `/usr/bin:${BIN}` }, script });
const winScript = `\\\\wsl.localhost\\Ubuntu${script.replace(/\//g, '\\')}`;
is('wslpath is asked with the script\'s path as one argument', ['-w', script], JSON.parse(read(path.join(tmp, 'wslpath.json')) || 'null'));
is('powershell.exe is found in a folder with a space in its name', path.join(BIN, 'powershell.exe'), cmd.file);
{
  process.env.STUB_DIR = HOP;
  const h = new Helper(cmd, { startMs: 15000 });
  const said = 'say "hi" \\ back\\slash\nnew line\ttab ñ é — 🙂 \u2028 end %PATH% $HOME `whoami` \' ;& |';
  const r = await h.request('echo', { text: said });
  h.close();
  delete process.env.STUB_DIR;
  const got = JSON.parse(read(path.join(HOP, 'argv.json')) || '{}');
  is('the helper\'s command line arrives word for word, the path one word', [...cmd.args.slice(0, 6), winScript, '-Serve'], got.argv);
  is('a quote, a backslash, a newline, a tab and any letter in what the ghost says come back the same', said, r.echo?.text);
  is('… and nothing but printable ASCII crosses to Windows', true,
     read(path.join(HOP, 'lines.txt')).split('\n').filter(Boolean).every(l => /^[\x20-\x7e]+$/.test(l)));
}

// ── the helper's protocol, when it fails ──────────────────────────────────────────────────────
{
  const D = path.join(tmp, 'proto'); fs.mkdirSync(D); process.env.STUB_DIR = D;
  const h = new Helper({ file: process.execPath, args: [STUB] }, { timeoutMs: 400, startMs: 15000 });
  await h.request('hello');
  is('a helper that does not answer is a timeout, not a hang', 'timeout', (await h.request('hang')).error);
  is('a helper that dies answers every waiting call that it is gone', 'helper-gone', (await h.request('die')).error);
  is('… and the next call starts it again', true, (await h.request('hello')).ok);
  h.close();
  delete process.env.STUB_DIR;
}

{
  // A helper that was closed and started again: the old one's end must not be taken for the new one's.
  const procs = [];
  const fakeProc = () => {
    const on = {}, out = {};
    const p = { exitCode: null, killed: false, stdin: { write: () => true, end: () => {}, on: () => {} }, stderr: { setEncoding: () => {}, on: () => {} },
                stdout: { setEncoding: () => {}, on: (e, f) => { out[e] = f; } }, on: (e, f) => { on[e] = f; }, kill: () => {}, exit: (c) => { p.exitCode = c; on.exit(c); }, say: (j) => out.data(`${JSON.stringify(j)}\n`) };
    procs.push(p); return p;
  };
  const h = new Helper({ file: 'x', args: [] }, { spawn: fakeProc });
  const a = h.request('hello'); procs[0].say({ id: 1, ok: false, error: 'no-grant' }); await a;
  h.close();
  const b = h.request('hello');
  procs[0].exit(0);
  procs[1].say({ id: 2, ok: true });
  is('a helper closed and started again: the old one ending does not end what the new one was asked', [true, 2], [(await b).ok, procs.length]);
  h.close();
}

// ── the screen in one process: the order, the person's hands, Esc, typing, release ────────────
// A scripted helper, so a row can say exactly what each way in the background does and when the
// person's Esc, mouse or keys arrive. `sent` is every request in order (`bg:<way>`, `watch:<mode>`).
// Each window has the process it is of, as the real helpers always say it.
const whose = (r) => ({ ...r, ...(r.window && typeof r.window === 'object' ? { window: { pid: r.window.handle, ...r.window } } : {}),
  ...(Array.isArray(r.windows) ? { windows: r.windows.map(w => (w && typeof w === 'object' ? { pid: w.handle, ...w } : w)) } : {}) });
function scripted(plan = {}) {
  const sent = [], args = [];
  let watching = false, paused = false, mode = '';
  const routes = plan.routes || {};
  const h = {
    sent, args, running: true, fought: 0,
    esc() { if (watching && mode === 'foreground') paused = true; },
    async request(op, a = {}) {
      sent.push(op === 'bg' ? `bg:${a.route}` : op === 'watch' ? `watch:${a.mode}` : op); args.push({ op, ...a });
      if (plan[op]) { const r = plan[op](a, paused); if (r) return whose(r); }
      if (op === 'hello') return { ok: true, interactive: true };
      if (op === 'state') return { ok: true, watching, paused, pausedBy: paused ? 'escape' : '', mode, fought: h.fought };
      if (op === 'watch') { watching = true; paused = false; mode = a.mode; return { ok: true, mode }; }
      if (op === 'release') { watching = false; mode = ''; return { ok: true }; }
      if (op === 'windows') return whose({ ok: true, windows: [{ title: 'W', process: 'p', handle: 7 }], foreground: 7 });
      if (op === 'resolve') return { ok: true, target: { name: a.name || 'Guardar', type: a.name === 'Cliente' ? 'Edit' : 'Button', editable: a.name === 'Cliente', enabled: true, runtimeId: a.name === 'Cliente' ? '2' : '1' },
                                     point: [5, 5], window: { title: 'W', process: a.window === 'other' ? 'other' : 'p', handle: 7, pid: 7 } };
      if (op === 'focused') return { ok: true, target: { name: 'Cliente', type: 'Edit', editable: true, enabled: true, runtimeId: '2' }, window: { title: 'W', process: 'p', handle: 7, pid: 7 } };
      if (op === 'bg') return paused ? { ok: false, error: 'paused' } : { ok: true, result: routes[a.route] || 'none', why: 'not offered' };
      if (op === 'click' || op === 'type') return paused ? { ok: false, error: 'paused' } : mode !== 'foreground' ? { ok: false, error: 'not-foreground', text: 'not taken' } : { ok: true, fought: h.fought };
      return { ok: true };
    },
    close() {},
  };
  return h;
}
// A stand-in for the server's check: every press allowed, the person's hands as `hands` says, and
// every request kept, the reports of which way a press went among them.
function checker(hands = () => ({ verdict: 'hold', reason: 'HELD: hands. Ask the owner.' })) {
  const asked = [];
  const check = async (req) => { asked.push(req); if (req.did) return { verdict: 'allow' }; if (req.action === 'hands') return hands(req); return { verdict: 'allow' }; };
  return { asked, check };
}
const words = (r) => (r.content || []).map(c => c.text || '').join(' ');
const bgs = (sent) => sent.filter(x => x.startsWith('bg:')).map(x => x.slice(3));
{
  // SOMEONE AT THE SCREEN, on a Mac, is whoever owns its console (macSignedIn), whatever its helper
  // says: every Mac helper made so far answers interactive: false, from a key it misspells. The
  // console is a stand-in here, owned by `uid`; the helper's own user is 501.
  let asked = 0;
  const consoleOf = (uid) => () => { asked++; return macSignedIn({ stat: (f) => (f === '/dev/console' ? { uid } : null), uid: 501 }); };
  const onMac = (interactive) => scripted({ hello: () => ({ ok: true, platform: 'mac', interactive }), windows: () => ({ ok: true, windows: [{ title: 'Ledger', process: 'acme-web', handle: 3 }], foreground: 3 }) });
  const NOBODY = 'nobody is signed in at this computer\'s screen, so there is nothing to see or press';
  {
    const h = onMac(false), s = new Screen({ helper: h, check: checker().check, signedIn: consoleOf(501), locked: () => false });
    const r = await s.call('windows');
    is('a Mac whose console is this user\'s is ready, though its helper says nobody is signed in: the windows are listed',
       [false, true, true, ['hello', 'state', 'watch:background', 'windows']], [r.isError === true, /"Ledger" \(acme-web\)/.test(words(r)), s.mac, h.sent]);
    s.close();
  }
  {
    const h = onMac(true), s = new Screen({ helper: h, check: checker().check, signedIn: consoleOf(0) });
    const r = await s.call('windows');
    is('a Mac at its login window (the console is root\'s) has nobody signed in, even if its helper says otherwise, and nothing is asked of it past hello',
       [true, NOBODY, ['hello']], [r.isError === true, words(r), h.sent]);
    s.close();
  }
  {
    const h = onMac(true), s = new Screen({ helper: h, check: checker().check, signedIn: consoleOf(502) });
    const r = await s.call('windows');
    is('a Mac switched to another user (the console is theirs) has nobody signed in for this one, and a console that cannot be read is nobody either',
       [true, NOBODY, ['hello'], false], [r.isError === true, words(r), h.sent, macSignedIn({ stat: () => { throw new Error('ENOENT'); }, uid: 501 })]);
    s.close();
  }
  {
    // Windows' helper answers for its own desktop, and the console is never asked.
    asked = 0;
    const no = scripted({ hello: () => ({ ok: true, interactive: false }) }), yes = scripted();
    const s1 = new Screen({ helper: no, check: checker().check, signedIn: consoleOf(501) }), s2 = new Screen({ helper: yes, check: checker().check, signedIn: consoleOf(0) });
    is('on Windows the helper still says whether someone is signed in, and a Mac\'s console is not asked', [NOBODY, null, false, 0],
       [await s1.ready(), await s2.ready(), s2.mac, asked]);
    s1.close(); s2.close();
  }
}
{
  // A LOCKED SCREEN: the Mac's Accessibility API lists no window for any app, so the ghost is told so
  // (not handed an empty list), on every call, and the helper is asked nothing past hello.
  const onMac = () => scripted({ hello: () => ({ ok: true, platform: 'mac', interactive: false }), windows: () => ({ ok: true, windows: [{ title: 'Ledger', process: 'acme-web', handle: 3 }], foreground: 3 }) });
  const here = () => true;
  {
    const h = onMac(), s = new Screen({ helper: h, check: checker().check, signedIn: here, locked: () => true });
    const r = await s.call('windows');
    is('a locked Mac says so, as an error, and the helper is asked nothing past hello', [true, LOCKED, ['hello']], [r.isError === true, words(r), h.sent]);
    s.close();
  }
  {
    const h = onMac(), s = new Screen({ helper: h, check: checker().check, signedIn: here, locked: () => false });
    const r = await s.call('windows');
    is('an unlocked Mac lists its windows', [false, true], [r.isError === true, /"Ledger" \(acme-web\)/.test(words(r))]);
    s.close();
  }
  {
    let lock = false;
    const h = onMac(), s = new Screen({ helper: h, check: checker().check, signedIn: here, locked: () => lock });
    const a = await s.call('windows'); lock = true;
    const before = h.sent.length, b = await s.call('windows');
    is('a screen that locks between two calls: the second gets the sentence and the helper is not asked again', [false, true, LOCKED, 0],
       [a.isError === true, b.isError === true, words(b), h.sent.length - before]);
    s.close();
  }
  {
    const lockedXml = (uid, on) => `<plist><dict><key>IOConsoleUsers</key><array><dict><key>CGSSessionScreenIsLocked</key>${on ? '<true/>' : '<false/>'}<key>kCGSSessionUserIDKey</key><integer>${uid}</integer></dict></array><key>Other</key><array><dict></dict></array></dict></plist>`;
    const q = (out, uid = 501) => macLocked({ run: () => { if (out instanceof Error) throw out; return out; }, uid });
    is('macLocked: this uid locked is true; unlocked, another uid, no entry, garbage and a failing ioreg are all NOT locked',
       [true, false, false, false, false, false], [q(lockedXml(501, true)), q(lockedXml(501, false)), q(lockedXml(502, true)), q('<plist></plist>'), q('not xml'), q(new Error('ETIMEDOUT'))]);
  }
  {
    let asked = 0;
    const s = new Screen({ helper: scripted({ hello: () => ({ ok: true, interactive: true }) }), check: checker().check, locked: () => { asked++; return true; } });
    is('on Windows macLocked is not asked', [null, 0], [await s.ready(), asked]);
    s.close();
  }
  // PINNED ON PURPOSE. Any byte of the Swift makes the owner's app stale, and they turn both of its
  // switches on again. A red row here asks whether that is worth it, and the pull request must say so.
  is('the Swift is the one the owner was last asked to set up again for (macSourceHash)', '3cbc327e0232efbf', macSourceHash());
}
{
  // THE ORDER: patterns before messages, `none` goes on, the first that works is the last tried.
  is('a click on an item of a list selects it and never Invokes it (that is a double click, which opens it)', [['select', 'mouse'], ['invoke', 'default', 'mouse']],
     [clickRoutes({ type: 'ListItem' }), clickRoutes({ type: 'ListItem', double: true })]);
  is('a click on anything else: Invoke, Toggle, ExpandCollapse, Select, the default action, then BM_CLICK, then mouse messages',
     ['invoke', 'toggle', 'expand', 'select', 'default', 'bm_click', 'mouse'], clickRoutes({ type: 'Button' }));
  is('a right click is only ever a message', ['mouse'], clickRoutes({ type: 'Button', button: 'right' }));
  is('keys a message can carry, and keys it cannot (a modifier is read from the keyboard, not the message)', [true, true, true, false, false],
     [keyPostable('enter'), keyPostable('f5'), keyPostable('Tab'), keyPostable('ctrl+s'), keyPostable('shift+tab')]);

  const h = scripted({ routes: { invoke: 'done' } }), c = checker();
  const s = new Screen({ helper: h, check: c.check });
  const r = await s.call('click', { name: 'Guardar' });
  is('a click is made in the background by the first way that works, and the person\'s mouse is never taken',
     [['hello', 'windows', 'state', 'watch:background', 'resolve', 'bg:invoke'], false], [h.sent.splice(0), words(r).includes('mouse')]);
  is('… and its answer says which way it went', 'Clicked "Guardar" in "W" in the background, by pattern Invoke. Look again to see what it did.', words(r));
  is('… and so does the audit, after the press', { way: 'background', route: 'pattern', how: 'Invoke', effect: 'done' }, c.asked.at(-1)?.did);
  is('… and the press was asked first, before any way', ['click', 'click'], c.asked.map(x => x.action));
  s.close();
}
{
  const h = scripted({ routes: { bm_click: 'done' } }), c = checker();
  const s = new Screen({ helper: h, check: c.check });
  const r = await s.call('click', { name: 'Guardar' });
  is('a way that is not offered goes on to the next: every pattern, then a message', ['invoke', 'toggle', 'expand', 'select', 'default', 'bm_click'], bgs(h.sent));
  is('… and the answer says it went by message', true, /in the background, by message BM_CLICK\./.test(words(r)));
  s.close();
}
{
  // TEXT TYPED AT A LIST. It takes none in any background way, and a click on it works in one: that is said
  // before the owner is asked for their mouse, once. A field to type into asks for it at once, as it did.
  let t = 1000;
  const app = { title: 'Application', process: 'acme-forms', start: { open: false, country: '' },
    view: (d) => [el('country', 'ComboBox', 'Country', { value: d.country, ways: ['expand', 'invoke', 'press'] }), ...(d.open ? ['Canada', 'Ecuador'].map(n => el(n, 'ListItem', n)) : []), box('ref', 'Reference', '', { ways: [] })],
    press: (id, d) => { if (id === 'country') d.open = true; else { d.country = id; d.open = false; } } };
  const sleep = async (ms) => { t += ms; }, c = checker(() => ({ verdict: 'hold', reason: 'HELD: hands. Ask the owner.' }));
  const s = new Screen({ helper: new Desk({ app, now: () => t, sleep }), check: c.check, now: () => t, sleep });
  const at = (tool, name, more = {}) => s.call(tool, { handle: 4242, name, ...more }), hands = () => c.asked.filter(x => x.action === 'hands').length;
  const r1 = await at('type', 'Country', { text: 'Ecuador' });
  is('text typed at a list on the screen: nothing typed, the owner not asked for their mouse, and what to do instead', [true, true, 0],
     [r1.isError === true, /Nothing was typed, and nobody was asked\. It is something to pick from: click it, look again, and click the one you want\./.test(words(r1)), hands()]);
  await at('click', 'Country');
  is('… which works in the background', [undefined, 0], [(await at('click', 'Ecuador')).isError, hands()]);
  const r2 = await at('type', 'Country', { text: 'Ecuador' });
  is('… and the same call again asks the owner, as it did', [1, true], [hands(), /HELD: hands/.test(words(r2))]);
  await at('type', 'Reference', { text: '4471' });
  is('… while a field to type into that takes nothing asks at once', 2, hands());
  s.close();
}
{
  // NOTHING WORKS IN THE BACKGROUND: the owner is asked, and nothing is pressed until they answer.
  let answer = { verdict: 'hold', reason: 'HELD: hands. Ask the owner.' };
  const h = scripted(), c = checker(() => answer);
  const s = new Screen({ helper: h, check: c.check });
  const r1 = await s.call('click', { name: 'Guardar' });
  is('when every way says none, the owner is asked for the person\'s mouse and keyboard, and nothing else happens',
     [7, false, false, 'hands'], [bgs(h.sent).length, h.sent.includes('click'), h.sent.includes('watch:foreground'), c.asked.at(-1)?.action]);
  is('… asked with the press it is for, so the box can say what', { action: 'click', target: 'Guardar' }, { action: c.asked.at(-1)?.press?.action, target: c.asked.at(-1)?.press?.target?.name });
  is('… and the ghost is told what was tried and that the owner is being asked', [true, true],
     [/^It could not be done in the background: Invoke \(not offered\), Toggle/.test(words(r1)), /HELD: hands/.test(words(r1))]);
  h.sent.splice(0); c.asked.splice(0);
  answer = { verdict: 'allow', by: 'once' };
  const r2 = await s.call('click', { name: 'Guardar' });
  is('allowed once, the same press again goes straight to the person\'s mouse: no way is tried twice, the press is not asked twice',
     [['windows', 'state', 'resolve', 'state', 'watch:foreground', 'click'], ['hands']], [h.sent.splice(0), c.asked.filter(x => !x.did).map(x => x.action)]);
  is('… its answer says whose mouse, and who allowed it', 'Clicked "Guardar" in "W" with the person\'s mouse and keyboard (allowed once by the owner). Look again to see what it did.', words(r2));
  is('… and so does the audit', { way: 'foreground', by: 'once', process: 'p' }, c.asked.at(-1)?.did);
  c.asked.splice(0);
  await s.call('click', { name: 'Nuevo' });
  is('in the same request, another press in that program that needs them is not asked again', [false, true], [c.asked.some(x => x.action === 'hands'), h.sent.includes('click')]);
  h.sent.splice(0); c.asked.splice(0);
  answer = { verdict: 'hold', reason: 'HELD: hands. Ask the owner.' };
  await s.call('click', { name: 'Nuevo', window: 'other' });
  is('… but one in another program is', [true, false], [c.asked.some(x => x.action === 'hands'), h.sent.includes('click')]);
  await s.call('done', {});
  h.sent.splice(0); c.asked.splice(0);
  await s.call('click', { name: 'Nuevo' });
  is('after done, they are asked for again', [true, false], [c.asked.some(x => x.action === 'hands'), h.sent.includes('click')]);
  s.close();
}
{
  // UNCLEAR STOPS: a way that was delivered and changed nothing readable may still have worked.
  const h = scripted({ routes: { invoke: 'unclear', toggle: 'done' } }), c = checker();
  const s = new Screen({ helper: h, check: c.check });
  const r1 = await s.call('click', { name: 'Guardar' });
  is('a way that was delivered and changed nothing readable stops there: no second way, the ghost is told to look', [['invoke'], true, true],
     [bgs(h.sent), /nothing in the window changed that could be read\. Look to see whether it did something/.test(words(r1)), /nothingHappened: true/.test(words(r1))]);
  is('… and the audit says so', { way: 'background', route: 'pattern', how: 'Invoke', effect: 'unclear' }, c.asked.at(-1)?.did);
  h.sent.splice(0); c.asked.splice(0);
  const r2 = await s.call('click', { name: 'Guardar', nothingHappened: true });
  is('told it did nothing, the next way is tried, and the press is asked again (the first may have pressed)', [['toggle'], 1],
     [bgs(h.sent), c.asked.filter(x => x.action === 'click' && !x.did).length]);
  is('… and it says which way worked', true, /by pattern Toggle\./.test(words(r2)));
  h.sent.splice(0);
  await s.call('click', { name: 'Guardar' });
  is('the same press without nothingHappened is a new press, from the first way', ['invoke'], bgs(h.sent));
  s.close();
}
{
  const h = scripted({ routes: { mouse: 'unclear' } }), c = checker();
  const s = new Screen({ helper: h, check: c.check });
  const r1 = await s.call('click', { name: 'Guardar' });
  is('after the last way was unclear, the ghost is told its retry asks the owner', true, /the owner is asked for their mouse and keyboard\.$/.test(words(r1)));
  h.sent.splice(0); c.asked.splice(0);
  await s.call('click', { name: 'Guardar', nothingHappened: true });
  is('… and it does: no way is tried again', [[], true], [bgs(h.sent), c.asked.some(x => x.action === 'hands')]);
  s.close();
}
{
  // TYPING: into a field by its name, its text then its keys, each by its own ways.
  const h = scripted({ routes: { settext: 'none', value: 'done', keys: 'done' } }), c = checker();
  const s = new Screen({ helper: h, check: c.check });
  const r = await s.call('type', { name: 'Cliente', text: 'Acme', keys: ['enter'] });
  // A message to the field first: Value.SetValue brought a Windows field's window to the front.
  is('typing goes in by a message to the field first, then by Value, then its keys by message', ['settext', 'value', 'keys'], bgs(h.sent));
  is('… and says so', true, /^Typed 4 characters into "Cliente" in "W" in the background, by pattern Value\.SetValue, then pressed enter in "Cliente" in "W" in the background, by message WM_KEYDOWN\/WM_CHAR\.$/.test(words(r)));
  is('… with the text and keys to the helper, the field read as the guard was shown it', [{ text: 'Acme', expect: '2', keys: undefined }, { keys: ['enter'], expect: '2' }],
     [(({ text, expect, keys }) => ({ text, expect, keys }))(h.args.find(x => x.route === 'value') || {}), (({ keys, expect }) => ({ keys, expect }))(h.args.find(x => x.route === 'keys') || {})]);
  h.sent.splice(0); c.asked.splice(0);
  await s.call('type', { name: 'Cliente', text: 'Acme', keys: ['ctrl+s'] });
  is('a shortcut cannot be posted: the text goes in the background, and the owner is asked for the keyboard for the shortcut alone',
     [['settext', 'value'], true, ['ctrl+s'], undefined], [bgs(h.sent), c.asked.some(x => x.action === 'hands'), c.asked.find(x => x.action === 'hands')?.press?.keys, c.asked.find(x => x.action === 'hands')?.press?.text]);
  const noWhere = await s.call('type', { text: 'x' });
  is('typing says where: a field by its name, or a window', true, noWhere.isError === true && /say where to type/.test(words(noWhere)));
  s.close();
}
{
  // KEYS INTO A CHROMIUM WINDOW go another way, and the helper names it; after an Enter it reads the
  // field again. A chat app built on Chromium once took a background Enter as a line break and the
  // ghost told the person to press Enter: text still in the field after Enter says it did not send,
  // and points the ghost at the window, never at the person.
  const how = 'WM_ACTIVATE, then WM_KEYDOWN/WM_KEYUP';
  const bgKeys = (stayed) => scripted({ bg: (a) => (a.route === 'keys' ? { ok: true, result: 'done', how, ...(stayed === undefined ? {} : { stayed }) } : null) });
  let s = new Screen({ helper: bgKeys(true), check: checker().check });
  const kept = words(await s.call('type', { name: 'Cliente', keys: ['enter'] }));
  is('an Enter the helper sent its own way is said so, and one that left the text in the field says it did not send it, and not to ask the person',
     [true, true], [kept.startsWith(`Pressed enter in "Cliente" in "W" in the background, by message ${how}.`), kept.endsWith(STAYED)]);
  s.close();
  const plainly = [];
  for (const stayed of [false, undefined]) {
    s = new Screen({ helper: bgKeys(stayed), check: checker().check });
    plainly.push(words(await s.call('type', { name: 'Cliente', keys: ['enter'] })).includes(STAYED));
    s.close();
  }
  is('… and one that emptied the field, or whose field could not be read, says nothing more', [false, false], plainly);
  // With the person's hands: the field the guard was shown, then the same reading.
  const once = () => checker(() => ({ verdict: 'allow', by: 'once' }));
  let h = scripted({ type: () => ({ ok: true, stayed: true }) });
  s = new Screen({ helper: h, check: once().check });
  const hk = words(await s.call('type', { name: 'Cliente', keys: ['enter'] }));
  is('with the person\'s keyboard too: an Enter into the field the guard was shown, and text still in it says it did not send',
     [true, true, true], [/with the person's mouse and keyboard \(allowed once by the owner\)\./.test(hk), hk.includes(STAYED), h.args.find(x => x.op === 'type')?.expect === '2']);
  s.close();
  h = scripted({ type: () => ({ ok: false, error: 'changed', text: 'the focus could not be put on that field, so nothing was typed' }) });
  s = new Screen({ helper: h, check: once().check });
  const lost = await s.call('type', { name: 'Cliente', keys: ['enter'] });
  is('a press the person\'s hands were given for and that failed is not handed back to them', [true, true],
     [lost.isError === true, words(lost) === `the focus could not be put on that field, so nothing was typed${NO_HAND_BACK}`]);
  s.close();
  // … but an Esc is the person taking their screen back, and that answer stands as it is.
  h = scripted({ type: () => { h.esc(); return { ok: false, error: 'paused' }; } });
  s = new Screen({ helper: h, check: once().check });
  is('… while a press their Esc stopped says only that', PAUSED, words(await s.call('type', { name: 'Cliente', keys: ['enter'] })));
  s.close();
}
{
  // A FIELD ON A MAC THAT CANNOT BE SET NOW, AND CAN A MOMENT LATER (LOOK_AGAIN_MS). The form's clock is its
  // own and nothing here sleeps: a wait moves it, and `then` is what the page does meanwhile. Every element
  // answers in the helper's own words, which the first row reads out of its source.
  const swift = fs.readFileSync(path.join(root, 'lib/screen/GhostScreenMac.swift'), 'utf8');
  const deliver = swift.slice(swift.indexOf('func deliver('), swift.indexOf('func snapshot('));
  is('the refusals a field is looked at again after are the helper\'s own words, from before it sends anything', [4, []],
     [MAC_UNSENT.size, [...MAC_UNSENT].filter(x => !deliver.includes(`{ return "${x}" }`))]);
  const CARET = 'a page\'s field takes no text at its caret from outside', TAKEN = 'AXValue was taken, and nothing it changes changed';
  const none = (why) => ({ ok: true, result: 'none', why });
  const READ = 'HELD: hands. Ask the owner.';
  // els: { id, name, type, aid, pw, opens: from when its text can be set, says(route, m): an answer of its own }
  const form = (els, { hands, judge = () => null, then = () => {}, ...over } = {}) => {
    const m = { t: 0, els, typed: [], waits: 0, url: 'https://acme.example/intake', asked: [] };
    const win = { title: 'Intake', process: 'Browser', handle: 7 };
    const el = (e) => ({ name: e.name ?? 'Last name', type: e.type || 'Edit', automationId: e.aid || '', password: e.pw === true, enabled: e.off !== true, editable: m.t >= (e.opens || 0), runtimeId: e.id });
    const page = () => ({ url: m.url, frames: [] });
    m.h = scripted({
      hello: () => ({ ok: true, platform: 'mac' }),
      tree: () => {
        if (m.escOnTree && m.waits) m.h.esc();
        return { ok: true, window: win, page: page(), truncated: m.long === true, elements: [{ depth: 0, name: 'Intake', type: 'Window' }, ...m.els.map(e => ({ depth: 1, ...el(e) }))] };
      },
      // As the helper finds one: past what is out of sight, when something in sight has the name.
      resolve: (a) => {
        const all = m.els.filter(e => (a.automationId ? el(e).automationId === a.automationId : el(e).name === a.name)), seen = all.filter(e => !e.away), hit = seen.length ? seen : all;
        return hit.length === 1 ? { ok: true, target: el(hit[0]), point: [5, 5], window: win, page: page() }
          : hit.length ? { ok: false, error: 'ambiguous', text: `${hit.length} things`, candidates: hit.map(el) } : { ok: false, error: 'not-found', text: 'nothing in that window is called that' };
      },
      bg: (a, paused) => {
        if (paused) return null;
        m.t += 20;
        const e = m.els.find(x => x.id === a.expect);
        if (!e) return { ok: false, error: 'gone', text: 'it is no longer there: look again' };
        const own = e.says && e.says(a.route, m);
        if (own) { if (own.sent) m.typed.push([e.id, a.text]); return own; }
        if (a.route === 'seltext') return none(CARET);
        if (m.t < (e.opens || 0)) return none(MAC_UNSET);
        m.typed.push([e.id, a.text]);
        return { ok: true, result: 'done' };
      },
      ...over,
    });
    const c = checker(hands);
    m.asked = c.asked;
    m.s = new Screen({ helper: m.h, signedIn: () => true, locked: () => false, now: () => m.t,
      check: async (q) => { const no = !q.did && q.action === 'type' && judge(q, m); const r = await c.check(q); return no || r; },
      sleep: async (ms) => { m.waits++; m.t += ms; await then(m); } });
    m.type = async (more = {}) => { if (!m.read) { await m.s.call('tree', { window: 'Intake' }); m.read = true; m.h.sent.splice(0); m.h.args.splice(0); m.asked.splice(0); } return m.s.call('type', { name: 'Last name', window: 'Intake', text: 'Heron', ...more }); };
    m.guard = () => m.asked.filter(x => !x.did).map(x => x.action);
    m.values = () => bgs(m.h.sent).filter(x => x === 'value').length;
    return m;
  };
  const GONE = 'it is no longer there: look again';

  let m = form([{ id: 'f1', opens: 500 }]);
  let r = await m.type();
  is('a field whose text cannot be set for half a second, and then can: it is typed into in the background, once, and nobody is asked for the keyboard',
     [undefined, [['f1', 'Heron']], ['type']], [r.isError, m.typed, m.guard()]);
  is('… as soon as it can be, and said as any other, in the answer and in the audit',
     [true, 'Typed 5 characters into "Last name" in "Intake" in the background, by accessibility AXValue.', [{ way: 'background', route: 'accessibility', how: 'AXValue', effect: 'done' }]],
     [m.t >= 500 && m.t < 800, words(r), m.asked.filter(x => x.did).map(x => x.did)]);
  is('… the same element of the same page each time', [['f1', 7, 'https://acme.example/intake', 'Heron']],
     [...new Set(m.h.args.filter(x => x.op === 'bg').map(x => JSON.stringify([x.expect, x.handle, x.page, x.text])))].map(x => JSON.parse(x)));
  m.s.close();
  m = form([{ id: 'f1', opens: 500, says: (route, x) => (route !== 'seltext' ? null : x.t < 500 ? none('it takes no text at its caret') : { ok: true, result: 'done', sent: true }) }]);
  await m.type();
  is('… and an app that is no browser takes it at its caret then, the way it is tried first', [[['f1', 'Heron']], 'AXSelectedText'], [m.typed, m.asked.at(-1)?.did?.how]);
  m.s.close();

  let answer = { verdict: 'hold', reason: READ };
  m = form([{ id: 'f1', opens: Infinity }], { hands: () => answer });
  r = await m.type();
  is('a field that is only ever read: the owner is asked for the keyboard, once, after a wait of 1.5 to 2 seconds', [['type', 'hands'], true, []], [m.guard(), m.t >= 1500 && m.t <= 2000, m.typed]);
  is('… in the words it always was, each way named once', `It could not be done in the background: AXSelectedText (${CARET}), AXValue (${MAC_UNSET}). ${READ}`, words(r));
  answer = { verdict: 'allow', by: 'once' };
  const at0 = m.t, w0 = m.waits;
  m.h.sent.splice(0);
  r = await m.type();
  is('… and once they allow it, it goes straight to the keyboard: no look and no wait again', [0, 0, 0, true, true],
     [bgs(m.h.sent).length, m.t - at0, m.waits - w0, m.h.sent.includes('type'), /with the person's mouse and keyboard/.test(words(r))]);
  m.s.close();

  // NEVER TWICE: any answer after which the text may be in the field ends the looking, first or later.
  const after = async (says, more) => { const x = form([{ id: 'f1', says }]); const q = await x.type(more); x.s.close(); return [x.values(), x.waits, x.guard().includes('hands'), /nothingHappened/.test(words(q))]; };
  const unclear = { ok: true, result: 'unclear', why: 'it changed, but not as asked' };
  const value = (f) => (route, x) => (route === 'value' ? f(x) : null);
  is('text that went and could not be read back is not sent again: the ghost is told to look, and nothing waits', [1, 0, false, true], await after(value(() => unclear)));
  is('… nor is text that was taken and changed nothing: the owner is asked at once', [1, 0, true, false], await after(value(() => none(TAKEN))));
  is('… nor after a refusal with an error, which may have come after it was taken', [1, 0, true, false], await after(value(() => none('AXValue was refused (-25204)'))));
  const sends = async (then) => { let n = 0; const got = await after(value((x) => { if (x.t < 300) return none(MAC_UNSET); n++; return then; })); return [n, ...got.slice(2)]; };
  is('… and the same when that is the answer of a later look: one send', [[1, false, true], [1, true, false]], [await sends(unclear), await sends(none(TAKEN))]);
  is('… and when it was the caret that took it: a value that cannot be set after that is not looked at again', [1, 0, true, false],
     await after((route) => (route === 'seltext' ? none('AXSelectedText was taken, and nothing it changes changed') : none(MAC_UNSET))));
  {
    const x = form([{ id: 'f1', says: (route) => (route === 'seltext' ? unclear : none(MAC_UNSET)) }]);
    await x.type(); x.h.sent.splice(0);
    await x.type({ nothingHappened: true });
    is('… nor when the ghost says an unclear one did nothing: the next way, once, and then the owner', [['value'], 0, 'hands'], [bgs(x.h.sent), x.waits, x.guard().at(-1)]);
    x.s.close();
  }

  // ONE ESC. A Mac hears it while the ghost has the person's keyboard, allowed for an earlier press.
  m = form([{ id: 'f1', opens: 700 }, { id: 'b1', name: 'Menu', type: 'Button', says: () => none('it offers no AXPress') }],
    { hands: () => ({ verdict: 'allow', by: 'once' }), then: (x) => { if (x.waits === 2) { x.escAt = x.t; x.h.esc(); } } });
  await m.type({ name: 'Menu', text: '', keys: ['enter'] });
  m.asked.splice(0); m.h.sent.splice(0);
  r = await m.type();
  is('an Esc during the wait stops it at the next look, in the same words, with nothing typed and nobody asked', [PAUSED, [], ['type'], 2, 0],
     [words(r), m.typed, m.guard(), m.waits, m.t - m.escAt]);
  is('… and it is not gone on with before the person\'s next message', [PAUSED, []], [words(await m.type()), m.typed]);
  m.s.close();
  // … in the same moment as the field is replaced: heard before the guard is asked about the new one.
  m = form([{ id: 'f1', opens: Infinity }, { id: 'b1', name: 'Menu', type: 'Button', says: () => none('it offers no AXPress') }],
    { hands: () => ({ verdict: 'allow', by: 'once' }), then: (x) => { x.els = [{ id: 'f2' }]; } });
  m.escOnTree = true;
  await m.type({ name: 'Menu', text: '', keys: ['enter'] });
  m.asked.splice(0);
  r = await m.type();
  is('… and one that comes as the field is replaced is heard before the guard is asked again', [PAUSED, [], ['type']], [words(r), m.typed, m.guard()]);
  m.s.close();

  // REPLACED WHILE IT WAITS: another element, so it is found by what it is, and the guard is asked again.
  const swap = (els, at = 300) => (x) => { if (x.t >= at && !x.swapped) { x.swapped = true; x.els = els; } };
  const replaced = async (els, { first = {}, more = {}, before = () => {}, ...o } = {}) => {
    const x = form([{ id: 'f1', opens: Infinity, ...first }], { then: swap(els), ...o });
    before(x);
    const q = await x.type(more); x.s.close();
    return { x, got: [x.typed, x.guard(), words(q)] };
  };
  const refused = [[], ['type'], GONE];
  let e = await replaced([{ id: 'n1', name: 'First name' }, { id: 'f2' }]);
  is('a field replaced during the wait by one with its name, type and id: typed into there, once, after the guard was asked again',
     [[['f2', 'Heron']], ['type', 'type'], 'Typed 5 characters into "Last name" in "Intake" in the background, by accessibility AXValue.'], e.got);
  is('… and two of them: neither is typed into, and the ghost is told to look again, as before', refused, (await replaced([{ id: 'f2' }, { id: 'f3' }])).got);
  is('… the second one out of sight, which finding it by its name passes over', refused, (await replaced([{ id: 'f2' }, { id: 'f3', away: true }])).got);
  is('… one of another type, or with another id: not it', [refused, refused],
     [(await replaced([{ id: 'f2', type: 'ComboBox' }])).got, (await replaced([{ id: 'f2', aid: 'other' }], { first: { aid: 'last' } })).got]);
  is('… on another page: not it', refused, (await replaced([{ id: 'f2' }], { then: (x) => { swap([{ id: 'f2' }])(x); if (x.swapped) x.url = 'https://acme.example/other'; } })).got);
  is('… in a window too long to be read whole: it cannot be told', refused, (await replaced([{ id: 'f2' }], { before: (x) => { x.long = true; } })).got);
  is('… with no name and no id: it cannot be told', refused,
     (await replaced([{ id: 'f2', name: '' }], { first: { name: '' }, more: { name: undefined }, focused: () => ({ ok: true, target: { name: '', type: 'Edit', automationId: '', enabled: true, editable: false, runtimeId: 'f1' }, window: { title: 'Intake', process: 'Browser', handle: 7 }, page: { url: 'https://acme.example/intake', frames: [] } }) })).got);
  e = await replaced([], { then: (x) => { if (x.t >= 300) x.els = x.t < 900 ? [] : [{ id: 'f2' }]; } });
  is('… and not there yet: it is waited for as long as the rest', [[['f2', 'Heron']], ['type', 'type'], true], [...e.got.slice(0, 2), e.x.t < 2000]);
  e = await replaced([]);
  is('… and never there: told to look again, in the same time', [...refused, true], [...e.got, e.x.t <= 2000]);
  e = await replaced([{ id: 'f2' }], { judge: (q, x) => (x.swapped ? { verdict: 'hold', reason: 'HELD: a rule of the owner\'s.' } : null) });
  is('… and what the guard holds then is not typed', [[], ['type', 'type'], 'HELD: a rule of the owner\'s.'], e.got);
  e = await replaced([{ id: 'f2', opens: Infinity }], { hands: () => ({ verdict: 'allow', by: 'once' }) });
  is('… and one that is only read, too: the owner is asked once, and the keyboard goes to the new one', [['type', 'type', 'hands'], ['f2'], true],
     [e.x.guard(), e.x.h.args.filter(x => x.op === 'type').map(x => x.expect), e.x.t <= 2100]);
  e = await replaced([{ id: 'f2' }], { first: { says: (route, x) => (route === 'seltext' && x.t >= 200 ? (x.t = 300, swap([{ id: 'f2' }])(x), none('AXSelectedText was taken, and nothing it changes changed')) : null) } });
  is('… and one that may have taken the text before it went is not followed: the text would go in twice', refused, e.got);
  e = await replaced([{ id: 'f2' }], { more: { keys: ['enter'] } });
  is('… and the keys after the text go to the new one', [['seltext', 'f2'], ['value', 'f2'], ['keys', 'f2']], e.x.h.args.filter(x => x.op === 'bg' && x.expect !== 'f1').map(x => [x.route, x.expect]));
  e = await replaced([{ id: 'f3' }], { then: (x) => { if (x.t >= 300) x.els = x.asked.filter(q => q.action === 'type').length < 2 ? [{ id: 'f2', opens: Infinity }] : [{ id: 'f3' }]; } });
  is('… and it is found again once, not each time the page draws itself', refused.with(1, ['type', 'type']), e.got);
  // A password field: found again only as one, and its text is still never in what the guard is asked.
  is('a password field is not taken for one that shows its text, nor the other way', [refused, refused],
     [(await replaced([{ id: 'f2' }], { first: { pw: true } })).got, (await replaced([{ id: 'f2', pw: true }])).got]);
  e = await replaced([{ id: 'f2', pw: true }], { first: { pw: true } });
  is('… and one replaced by another is asked again as one, by its length alone', [[['f2', 'Heron']], [[true, 5, false], [true, 5, false]]],
     [e.x.typed, e.x.asked.filter(q => !q.did).map(q => [q.target?.password, q.length, JSON.stringify(q).includes('Heron')])]);
  // Gone at the first look, with no wait begun: as it always was.
  {
    const x = form([{ id: 'f1' }], { focused: () => null });
    x.h.request = ((ask) => async (op, a) => { const q = await ask(op, a); if (op === 'resolve') x.els = [{ id: 'f2' }]; return q; })(x.h.request);
    r = await x.type(); x.s.close();
    is('a field gone at the first look is not searched for', [GONE, ['windows', 'state', 'resolve', 'bg:seltext'], 0], [words(r), x.h.sent, x.waits]);
  }

  // A CLICK on a Mac waits for nothing, and WINDOWS does what it did: one round of its two ways, whatever
  // its helper answers, and then the owner.
  {
    let waits = 0;
    const cannot = () => ({ ok: true, result: 'none', why: MAC_UNSET });
    const run = async (tool, a, hello) => {
      const h = scripted({ bg: cannot, ...(hello ? { hello } : {}) }), c = checker();
      const s = new Screen({ helper: h, check: c.check, signedIn: () => true, locked: () => false, sleep: async () => { waits++; } });
      await s.call(tool, a); s.close();
      return [h.sent, c.asked.map(x => x.action)];
    };
    is('on Windows a field that cannot be set is tried by each way once and the owner asked at once: the same calls as before', [['hello', 'windows', 'state', 'watch:background', 'resolve', 'bg:settext', 'bg:value'], ['type', 'hands'], 0],
       [...await run('type', { name: 'Cliente', text: 'Heron' }), waits]);
    is('… and a click on a Mac is not looked at again', [['hello', 'windows', 'state', 'watch:background', 'resolve', 'bg:press', 'bg:pick'], ['click', 'hands'], 0],
       [...await run('click', { name: 'Guardar' }, () => ({ ok: true, platform: 'mac' })), waits]);
  }
}
{
  // WINDOWS THAT SHARE A TITLE. A Store app's frame and its content once read as two windows with one
  // title and the ghost gave up, while the person saw one; the helper now offers only windows a person
  // could use (the windows-latest job holds that on a real desktop). Two REAL windows with one title are
  // still two: the ghost is told each by its handle and chooses, and the tools take the handle.
  const N = 'Stand-in notes';
  const A = { handle: 11, title: N, process: 'acme-web', pid: 501, rect: [80, 420, 376, 239], minimized: false };
  const B = { handle: 22, title: N, process: 'acme-web', pid: 502, rect: [560, 420, 376, 239], minimized: false };
  const C = { handle: 33, title: N, process: 'acme-web', pid: 503, rect: [200, 200, 376, 239], minimized: true };
  const INV = { handle: 7, title: 'Stand-in invoices', process: 'powershell', pid: 500, rect: [120, 140, 436, 339], minimized: false };
  const ALL = [INV, A, B, C];
  // Windows' helper: by that title, which ones (each with what tells them apart); by handle, that one.
  const twin = (names) => {
    const pick = (a) => {
      if (a.handle) return ALL.find(w => w.handle === a.handle) || 'gone';
      if (a.window === N) return null;
      // No window at all is the one in front, as the helper reads it.
      return a.window ? INV : B;
    };
    const amb = () => ({ ok: false, error: 'ambiguous', text: `3 windows are called "${N}"`, windows: names ? [N, N, N] : [A, B, C].map(w => ({ ...w, front: w.handle === 22 })) });
    const at = (a, f) => { const w = pick(a); if (w === 'gone') return { ok: false, error: 'gone', text: 'no window open now has that handle' }; return w ? f(w) : amb(); };
    const target = (a) => (a.name === 'Emitir' ? { name: 'Emitir', type: 'Button', enabled: true, runtimeId: '5' } : a.name === 'Cliente' || !a.name ? { name: 'Cliente', type: 'Edit', editable: true, enabled: true, runtimeId: '2' }
      : { name: a.name, type: 'Button', enabled: true, runtimeId: '1' });
    return scripted({
      routes: { invoke: 'done', settext: 'done', keys: 'done' },
      windows: () => ({ ok: true, windows: ALL, foreground: 22 }),
      focus: (a) => at(a, w => ({ ok: true, window: w, foreground: false, restored: false })),
      look: (a) => (a.x !== undefined ? null : at(a, w => ({ ok: true, png: 'iVBORw0KGgo=', width: 10, height: 10, origin: [w.rect[0], w.rect[1]], scale: 1, window: w }))),
      tree: (a) => at(a, w => ({ ok: true, window: w, elements: [{ depth: 0, name: w.title, type: 'Window' }, { depth: 1, name: 'Guardar', type: 'Button', enabled: true }] })),
      resolve: (a) => (a.x !== undefined ? { ok: true, target: target({ name: 'Guardar' }), point: [a.x, a.y], window: ALL.find(w => w.handle === a.handle) || INV }
        : at(a, w => ({ ok: true, target: target(a), point: [5, 5], window: w }))),
      focused: (a) => at(a, w => ({ ok: true, target: target({}), window: w })),
    });
  };
  // The guard as the server runs it: screenDecide on every press, held or allowed.
  const judge = () => {
    const asked = [];
    const check = async (req) => { asked.push(req); if (req.did) return { verdict: 'allow' }; const d = G.screenDecide(req, {}); return d.verdict === 'allow' ? { verdict: 'allow' } : { verdict: 'hold', reason: `HELD: ${d.acts[0].reasons.join(',')}. Ask the owner.` }; };
    return { asked, check };
  };
  const sentArgs = (h, op) => h.args.filter(x => x.op === op).map(({ op: _o, ...rest }) => rest);

  let h = twin(), j = judge(), s = new Screen({ helper: h, check: j.check });
  const list = words(await s.call('windows'));
  is('the windows tool gives each window its handle, its program, its size and place, minimized, and which is in front',
     [true, true, true, true],
     [list.includes(`- handle 22: "${N}" (acme-web), 376×239 at 560,420 — in front`), list.includes(`- handle 33: "${N}" (acme-web, minimized), 376×239 at 200,200`),
      list.includes('- handle 7: "Stand-in invoices" (powershell), 436×339 at 120,140'), /share a title: say which one with its handle/.test(list)]);
  s.close();

  // By a title two real windows share: each tool answers which, and nothing is chosen or pressed.
  const by = { focus: {}, look: {}, tree: {}, click: { name: 'Guardar' }, type: { name: 'Cliente', text: 'x' } };
  const told = [];
  h = twin(); j = judge(); s = new Screen({ helper: h, check: j.check });
  for (const [tool, extra] of Object.entries(by)) {
    const r = await s.call(tool, { ...extra, window: N });
    const t = words(r);
    told.push([tool, r.isError === true, [11, 22, 33].every(n => t.includes(`handle ${n}: "${N}"`)), t.includes('— in front'), /minimized/.test(t), /handle set to the one you mean/.test(t)]);
  }
  is('two real windows with one title, by that title: focus, look, tree, click and type each list them by handle, program, place, minimized and in front, say to choose by handle, and press nothing',
     [...Object.keys(by).map(t => [t, true, true, true, true, true]), [], []],
     [...told, h.sent.filter(x => x.startsWith('bg:') || x === 'click' || x === 'type'), j.asked.filter(q => q.action === 'click' || q.action === 'type')]);
  s.close();

  // A handle picks one: every tool sends the helper that handle, never a title.
  h = twin(); j = judge(); s = new Screen({ helper: h, check: j.check });
  const picked = [];
  for (const [tool, extra] of Object.entries(by)) picked.push([tool, (await s.call(tool, { ...extra, handle: 22 })).isError === true]);
  is('a handle picks one: focus, look, tree, click and type each work in the window with that handle', Object.keys(by).map(t => [t, false]), picked);
  is('… and the helper is sent that handle and no title, for each', [[{ handle: 22 }], [{ handle: 22 }], [{ handle: 22 }], [22, undefined], [22, undefined]],
     [sentArgs(h, 'focus').map(a => ({ handle: a.handle, ...(a.window !== undefined ? { window: a.window } : {}) })),
      sentArgs(h, 'look').map(a => ({ handle: a.handle, ...(a.window !== undefined ? { window: a.window } : {}) })),
      sentArgs(h, 'tree').map(a => ({ handle: a.handle, ...(a.window !== undefined ? { window: a.window } : {}) })),
      [sentArgs(h, 'resolve')[0]?.handle, sentArgs(h, 'resolve')[0]?.window], [sentArgs(h, 'resolve')[1]?.handle, sentArgs(h, 'resolve')[1]?.window]]);
  is('… the banner names the window by its title', [N], [...new Set(sentArgs(h, 'watch').map(a => a.where).filter(Boolean))]);
  is('… a look, a read, tells the guard the window\'s own title and program', { title: N, process: 'acme-web' }, j.asked.find(q => q.action === 'look')?.window);
  const said = words(await s.call('click', { name: 'Guardar', handle: 22 }));
  is('… and the answer says which window, by its handle, so the ghost can say which it chose', true, said.startsWith(`Clicked "Guardar" in "${N}" (handle 22) in the background`));
  s.close();

  // THE GUARD asks about a press in a window chosen by handle exactly as by a title only that window has.
  const ask = async (args) => {
    const hh = twin(), jj = judge(), ss = new Screen({ helper: hh, check: jj.check });
    const r = await ss.call('click', { name: 'Emitir', ...args });
    ss.close();
    const q = jj.asked.find(x => x.action === 'click') || {};
    return { held: r.isError === true && /^HELD: issue/.test(words(r)), window: q.window, target: q.target, fp: G.screenFingerprint(G.screenAct(q), q), pressed: hh.sent.filter(x => x.startsWith('bg:')) };
  };
  const byTitle = await ask({ window: 'Stand-in invoices' }), byHandle = await ask({ handle: 7 });
  is('Emitir in a window chosen by handle is held as by its title: the same window, the same press, one fingerprint, and nothing pressed',
     [true, true, true, true, [], []],
     [byTitle.held, byHandle.held, JSON.stringify([byTitle.window, byTitle.target]) === JSON.stringify([byHandle.window, byHandle.target]), byTitle.fp === byHandle.fp, byTitle.pressed, byHandle.pressed]);

  // A handle no window has now is refused before the guard is asked or anything is read in a window.
  h = twin(); j = judge(); s = new Screen({ helper: h, check: j.check });
  const stale = await s.call('click', { name: 'Guardar', handle: 99 });
  is('a handle no window has now is refused before the guard is asked or any window is read', [true, true, [], []],
     [stale.isError === true, /no window open now has the handle 99/.test(words(stale)), j.asked, h.sent.filter(x => ['resolve', 'focused', 'look', 'tree', 'focus'].includes(x))]);
  const odd = await s.call('look', { handle: 'twenty-two' });
  is('… and so is a handle that is not a whole number', [true, true], [odd.isError === true, /a handle is the number the windows tool gives/.test(words(odd))]);
  const clash = await s.call('focus', { handle: 22, window: 'invoices' });
  is('… and a handle and a title that name different windows', [true, true], [clash.isError === true, /does not have "invoices" in it/.test(words(clash))]);
  s.close();

  // Typing with a handle and no field: into what has the focus in that window.
  h = twin(); j = judge(); s = new Screen({ helper: h, check: j.check });
  const ty = await s.call('type', { handle: 33, text: 'hola' });
  is('type with a handle and no field types into what has the focus in that window', [false, [{ handle: 33 }], true],
     [ty.isError === true, sentArgs(h, 'focused').map(a => ({ handle: a.handle, ...(a.window !== undefined ? { window: a.window } : {}) })), words(ty).includes(`into "Cliente" in "${N}" (handle 33)`)]);
  // A point is a point of the last look, in the window it was of.
  await s.call('look', { handle: 11 });
  const elsewhere = await s.call('click', { x: 3, y: 3, handle: 22 });
  const here = await s.call('click', { x: 3, y: 3, handle: 11 });
  is('a point is a point of the last look: with another window\'s handle it is refused, with that window\'s it is found there', [true, false, 11],
     [elsewhere.isError === true, here.isError === true, sentArgs(h, 'resolve').filter(a => a.x !== undefined).at(-1)?.handle]);
  s.close();

  // A Mac's helper names the windows only: the rest comes from the windows list.
  h = twin(true); j = judge(); s = new Screen({ helper: h, check: j.check });
  const mac = words(await s.call('focus', { window: N }));
  is('a helper that names the windows that share a title, and nothing more, is answered from the windows list, by handle', true,
     [11, 22, 33].every(n => mac.includes(`handle ${n}: "${N}"`)) && !mac.includes('Stand-in invoices'));
  s.close();
}
{
  // ESC: with the person's mouse in use, one Esc ends it at once, until their next message.
  const dir = path.join(tmp, 'esc-heron');
  const h = scripted(), c = checker(() => ({ verdict: 'allow', by: 'once' }));
  const s = new Screen({ helper: h, check: c.check, dir });
  await s.call('click', { name: 'Guardar' });
  is('allowed, the ghost has the person\'s mouse', [true, 'foreground'], [h.sent.includes('click'), s.mode]);
  h.esc(); h.sent.splice(0);
  const p1 = await s.call('click', { name: 'Guardar' });
  is('one Esc from the person stops it: the call says "paused: the person pressed Esc" and nothing is pressed', [PAUSED, ['windows', 'state']], [words(p1), h.sent.splice(0)]);
  is('the ghost is told to stop, not to try again', true, /^paused: the person pressed Esc\. Nothing more was done\. Stop here/.test(PAUSED));
  const p2 = await s.call('look', { window: 'W' });
  is('every call says so, a look too, until their next message', [PAUSED, []], [words(p2), h.sent.splice(0)]);
  await sleep(15);
  markOwner(dir);
  c.asked.splice(0);
  const r = await s.call('click', { name: 'Guardar' });
  is('their next message ends the pause, and the Esc ended the grant: the person\'s mouse is asked for again', [undefined, true, 'watch:background'],
     [r.isError, c.asked.some(x => x.action === 'hands'), h.sent.find(x => x.startsWith('watch'))]);
  s.close();
}
{
  // An Esc between reading the target and pressing it: the helper refuses the press.
  let h;
  h = scripted({ click: () => { h.esc(); return null; } });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, dir: path.join(tmp, 'esc-mid-press') });
  const r = await s.call('click', { name: 'Guardar' });
  is('an Esc that arrives mid-press stops it and pauses it', [PAUSED, true, null], [words(r), s.pausedAt > 0, s.grant]);
  s.close();
}
{
  // THE FIGHT: the person's mouse moving does not stop it; the answer says it was put back.
  const h = scripted(), c = checker(() => ({ verdict: 'allow', by: 'always' }));
  h.fought = 1;
  const s = new Screen({ helper: h, check: c.check });
  const r = await s.call('click', { name: 'Guardar' });
  is('the person moving the mouse does not stop the press: it is done, and the ghost hears it was put back',
     [undefined, true, true], [r.isError, /The person moved the mouse while it was pressing; it was put back/.test(words(r)), /allowed for p by the owner/.test(words(r))]);
  s.close();
}
{
  // TYPING WITH THE PERSON'S KEYBOARD: wait for them, read the field again, go on from where it was.
  const slept = [];
  let n = 0;
  const h = scripted({ routes: {}, type: (a) => (++n === 1 ? { ok: false, error: 'typing', sent: 3, keysSent: 0, waitMs: 1500 } : null) });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, sleep: async (ms) => { slept.push(ms); } });
  const r = await s.call('type', { name: 'Cliente', text: 'Acme Norte' });
  const typed = h.args.filter(x => x.op === 'type');
  is('while the person types, the ghost waits until 1.5 s after their last key, reads the field again, and goes on from where it was',
     [[1500], ['Acme Norte', 'e Norte'], [QUIET_MS, QUIET_MS], true], [slept, typed.map(x => x.text), typed.map(x => x.quietMs), h.sent.indexOf('focused') > h.sent.indexOf('type')]);
  is('… and says it waited for them', true, /The person typed meanwhile, so it waited for them once\./.test(words(r)));
  s.close();
}
{
  let n = 0;
  const h = scripted({ type: () => (++n === 1 ? { ok: false, error: 'typing', sent: 3, waitMs: 1500 } : null),
                       focused: () => (n ? { ok: true, target: { name: 'Buscar', type: 'Edit', runtimeId: '9' }, window: { title: 'W', process: 'p' } } : null) });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, sleep: async () => {} });
  const r = await s.call('type', { name: 'Cliente', text: 'Acme Norte' });
  is('if the focus moved while the person typed, nothing more is typed, and the ghost is told how much went in', [true, 1, true],
     [r.isError, h.args.filter(x => x.op === 'type').length, /3 of 10 characters went in/.test(words(r))]);
  s.close();
}
{
  let t = 0;
  const h = scripted({ type: () => ({ ok: false, error: 'typing', sent: 0, waitMs: 1500 }) });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, now: () => t, sleep: async (ms) => { t += ms; } });
  const r = await s.call('type', { name: 'Cliente', text: 'Acme' });
  // At the first wait that ends past 30 s: 21 waits of 1.5 s on this clock, not sooner and not later.
  is('a person who keeps typing gets the keyboard back: the ghost lets go after 30 s', [true, true, 31500],
     [r.isError, /kept typing, so the ghost let go of the keyboard/.test(words(r)), t]);
  s.close();
}
{
  // Replacing is select-all and then the text: a wait that came before the select-all still replaces,
  // and one after it must not select again (that would wipe what already went in).
  let n = 0;
  const h = scripted({ type: () => (++n === 1 ? { ok: false, error: 'typing', sent: 0, replaced: false, waitMs: 1500 }
                                  : n === 2 ? { ok: false, error: 'typing', sent: 2, replaced: true, waitMs: 1500 } : null) });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, sleep: async () => {} });
  await s.call('type', { name: 'Cliente', text: 'Acme', replace: true });
  is('a replace waits for the person and still replaces, until the select-all has gone; then never again', [[true, true, false], ['Acme', 'Acme', 'me']],
     [h.args.filter(x => x.op === 'type').map(x => x.replace), h.args.filter(x => x.op === 'type').map(x => x.text)]);
  s.close();
}
{
  // An app that brings its own window to the front when it is pressed: the ghost is told, so it can
  // tell the person why their window changed.
  const h = scripted({ bg: (a) => (a.route === 'invoke' ? { ok: true, result: 'done', focusMoved: true } : null) });
  const s = new Screen({ helper: h, check: checker().check });
  const r = await s.call('click', { name: 'Guardar' });
  const quiet = scripted({ routes: { invoke: 'done' } });
  const s2 = new Screen({ helper: quiet, check: checker().check });
  const r2 = await s2.call('click', { name: 'Guardar' });
  is('when the app moved the focus by itself, the ghost is told; when it did not, nothing is said', [true, false],
     [/brought one of its windows to the front by itself/.test(words(r)), /front by itself/.test(words(r2))]);
  s.close(); s2.close();
}
{
  // LOOK and FOCUS in the background.
  const h = scripted();
  const s = new Screen({ helper: h, check: checker().check });
  const w0 = await s.call('look', {});
  is('a look at the whole screen is refused in the background: one window at a time', [true, false], [w0.isError, h.sent.includes('look')]);
  await s.call('focus', { window: 'W' });
  is('focus in the background does not bring the window to the front', false, h.args.find(x => x.op === 'focus')?.activate);
  s.close();
}
{
  // A helper that started again while the ghost had the person's mouse was not listening for Esc.
  let up = true;
  const h = scripted();
  Object.defineProperty(h, 'running', { get: () => up });
  const s = new Screen({ helper: h, check: checker(() => ({ verdict: 'allow', by: 'once' })).check, dir: path.join(tmp, 'esc-lost') });
  await s.call('click', { name: 'Guardar' });
  up = false;
  const r = await s.call('click', { name: 'Guardar' });
  is('a helper that restarted while the ghost had the person\'s mouse counts as an Esc', PAUSED_LOST, words(r));
  const h2 = scripted({ routes: { invoke: 'done' } });
  let up2 = true;
  Object.defineProperty(h2, 'running', { get: () => up2 });
  const s2 = new Screen({ helper: h2, check: checker().check });
  await s2.call('click', { name: 'Guardar' });
  up2 = false;
  const r2 = await s2.call('click', { name: 'Guardar' });
  is('… and in the background it does not', undefined, r2.isError);
  s.close(); s2.close();
}
{
  const fired = [];
  const timers = { setTimeout: (f, ms) => { fired.push({ f, ms }); return fired.length; }, clearTimeout: () => {} };
  const h = scripted();
  const c = checker(() => ({ verdict: 'allow', by: 'once' }));
  const s = new Screen({ helper: h, check: c.check, releaseMs: 20000, timers });
  await s.call('click', { name: 'Guardar' });
  h.sent.splice(0);
  await fired.at(-1).f();
  is('a screen left alone for 20 s goes back to the person, banner, mouse and all', [20000, ['release'], null], [fired.at(-1).ms, h.sent, s.grant]);
  await s.call('look', { window: 'W' });
  h.sent.splice(0);
  const d = await s.call('done', {});
  is('done gives it back at once', [['release'], 'The screen is the person\'s again.'], [h.sent, d.content[0].text]);
  s.close();
}
{
  const h = scripted({ routes: { invoke: 'done' } });
  const s = new Screen({ helper: h, check: async () => { throw new Error('ECONNREFUSED'); } });
  const r = await s.call('click', { name: 'Guardar' });
  is('a check that fails is a no: nothing is pressed, in the background or otherwise', [true, [], false], [r.isError, bgs(h.sent), h.sent.includes('click')]);
  s.close();
}
{
  // AN ANSWER THAT DOES NOT COME IS NEVER A YES, for a button that pays: the box still open, a server that
  // says nothing, says something else or cannot be reached, and the owner's no.
  const answers = { hold: { verdict: 'hold', reason: 'HELD: pay' }, nothing: undefined, empty: {}, 'another word': { verdict: 'ok' }, error: { verdict: 'error', text: 'timeout' }, no: { verdict: 'deny', reason: 'no' }, unreachable: null, yes: { verdict: 'allow' } };
  const pressed = [];
  for (const [k, v] of Object.entries(answers)) {
    const h = scripted({ routes: { invoke: 'done' } });
    const s = new Screen({ helper: h, check: async (q) => { if (v === null) throw new Error('ECONNREFUSED'); return q.did ? { verdict: 'allow' } : v; } });
    await s.call('click', { name: 'Pay' }); await s.call('click', { name: 'Pay', nothingHappened: true });
    if (bgs(h.sent).length || h.sent.includes('click')) pressed.push(k);
    s.close();
  }
  is('Pay is pressed on a yes and on nothing else: not while its box waits, with no answer, with one it does not know, or on a no', ['yes'], pressed);
}

// ── macOS refuses the helper ──────────────────────────────────────────────────────────────────
{
  // The helper's own words for a refusal, as lib/screen/GhostScreenMac.swift has them.
  const AXW = 'this Mac has not let ghostfleet\'s screen helper use Accessibility, so nothing in a window can be read or pressed. Nothing was done. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, says which switch to turn on';
  const RECW = 'this Mac has not let ghostfleet\'s screen helper record the screen, so no window can be seen. tree, click and type still work. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, says which switch to turn on';
  const swift = read(path.join(root, 'lib/screen/GhostScreenMac.swift'));
  is('(the two refusals below are the helper\'s own words)', [true, true], [swift.includes(AXW), swift.includes(RECW)]);
  const both = { built: 'current', accessibility: true, recording: true };
  const refusals = (mac) => { const asked = []; return { asked, check: async (req) => { asked.push(req); return req.refused ? { verdict: 'deny', reason: refusedWords(req.refused, mac) } : { verdict: 'allow' }; } }; };
  const mk = (plan, check) => { const h = scripted({ windows: () => ({ ok: true, windows: [], foreground: 0 }), ...plan }); h.closed = 0; h.close = () => { h.closed++; }; return { h, s: new Screen({ helper: h, check, signedIn: () => true, locked: () => false }) }; };
  // Anything that would send the owner to a switch, or to a sheet that shows one.
  const toSwitch = /says which switch|which switch to turn on|names what is off/;
  {
    let no = true;
    const c = refusals(both);
    const { h, s } = mk({ hello: () => (no ? { ok: false, error: 'no-grant', text: AXW } : { ok: true, platform: 'mac', recording: true }) }, c.check);
    const r = await s.call('windows');
    is('refused Accessibility with both switches on: the ghost is told no switch is missing and not to send the owner to one, and nothing is asked of that helper past hello',
       [true, false, true, true, true, ['hello']], [r.isError === true, toSwitch.test(words(r)), /macOS refused .* Accessibility/.test(words(r)), /none is missing/.test(words(r)), /turning Use the screen off and on again/.test(words(r)), h.sent]);
    is('… the server is told which switch it was refused, and the refused helper is stopped, since it would go on answering what it was told when it started', [['accessibility'], 1], [c.asked.map(a => a.refused), h.closed]);
    no = false;
    const r2 = await s.call('windows');
    is('… and the next call asks a new one: let, the windows are listed, and the server hears that it can see', [false, true], [r2.isError === true, c.asked.at(-1)?.action === 'windows' && c.asked.at(-1)?.sees === true]);
    s.close();
  }
  {
    const c = refusals({ built: 'current', accessibility: false, recording: true });
    const { s } = mk({ hello: () => ({ ok: false, error: 'no-grant', text: AXW }) }, c.check);
    const r = words(await s.call('look', { window: 'W' }));
    is('refused Accessibility with that switch off: the owner is sent to the Edit sheet, which names it', [true, false], [/the Edit sheet of this ghost, under Use the screen, names what is off on this Mac/.test(r), /none is missing/.test(r)]);
    s.close();
  }
  {
    const { s } = mk({ hello: () => ({ ok: false, error: 'no-grant', text: AXW }) }, async () => { throw new Error('ECONNREFUSED'); });
    const r = words(await s.call('look', { window: 'W' }));
    is('refused with no server to say what the switches are: the ghost is told only that, not that one is off', [false, true], [toSwitch.test(r), /could not be asked whether that switch is on, so do not say that it is off/.test(r)]);
    s.close();
  }
  {
    const c = refusals(both);
    const { h, s } = mk({ hello: () => ({ ok: true, platform: 'mac', recording: false }), look: () => ({ ok: false, error: 'no-grant', text: RECW }) }, c.check);
    const r = await s.call('look', { window: 'W' });
    is('refused Screen Recording by a look, with both switches on: the same, for that switch; the screen is given back and the helper stopped',
       [true, false, true, 'recording', undefined, ['look', 'release'], 1],
       [r.isError === true, toSwitch.test(words(r)), /macOS refused .* Screen & System Audio Recording, so no window can be seen \(tree, click and type still work\).*none is missing/.test(words(r)),
        c.asked.at(-1)?.refused, c.asked.find(a => a.action === 'look')?.sees, h.sent.slice(-2), h.closed]);
    s.close();
  }
  {
    // Accessibility taken away between a press's two parts: what went first is still said.
    const c = refusals({ built: 'current', accessibility: false, recording: true });
    const { s } = mk({ hello: () => ({ ok: true, platform: 'mac', recording: true }), bg: (a) => (a.route === 'keys' ? { ok: false, error: 'no-grant', text: AXW } : { ok: true, result: 'done' }) }, c.check);
    const r = words(await s.call('type', { name: 'Cliente', window: 'W', text: 'Acme', keys: ['enter'] }));
    is('refused halfway through a press: what went before it is still in the answer', [true, true, 'accessibility'], [/names what is off on this Mac/.test(r), /typed 4 characters into "Cliente".* went first/.test(r), c.asked.at(-1)?.refused]);
    s.close();
  }
  {
    // Two windows with the same words, and the list that would tell them apart refused: the question
    // is still the answer, not a refusal in its place.
    const c = refusals(both);
    let listed = 0;
    const { h, s } = mk({ hello: () => ({ ok: true, platform: 'mac', recording: true }),
      windows: () => (listed++ ? { ok: false, error: 'no-grant', text: AXW } : { ok: true, windows: [{ title: 'W one', process: 'p', handle: 8 }, { title: 'W two', process: 'p', handle: 9 }], foreground: 8 }),
      resolve: () => ({ ok: false, error: 'ambiguous', text: '2 windows match "W"', windows: ['W one', 'W two'] }) }, c.check);
    const r = words(await s.call('click', { name: 'Guardar', window: 'W' }));
    is('a refusal the answer did not need leaves the answer as it was; the server is told, and the next call starts another helper', [true, false, 'accessibility', 1], [/2 windows match "W"/.test(r), /macOS refused/.test(r), c.asked.at(-1)?.refused, h.closed]);
    s.close();
  }
  {
    // `open` asks the helper too: refused there, it says so, and no address went to the browser.
    const c = refusals({ built: 'current', accessibility: false, recording: true });
    const { h, s } = mk({ hello: () => ({ ok: true, platform: 'mac', recording: true }), windows: () => ({ ok: false, error: 'no-grant', text: AXW }) }, c.check);
    let started = 0;
    s.opener = { choose: () => ({ one: { name: 'Chrome', app: 'Google Chrome', profile: 'work', domain: '' } }), start: async () => { started++; return null; }, remember: () => {} };
    const r = words(await s.call('open', { url: 'https://acme.example/orders' }));
    is('refused as open looks at the windows: the ghost is told which switch, the server hears of it, and nothing was opened', [true, 'accessibility', 0, 1], [/names what is off on this Mac/.test(r), c.asked.at(-1)?.refused, started, h.closed]);
    s.close();
  }
}

// ── the ghost's tool, end to end against a stand-in server ────────────────────────────────────
const GD = path.join(tmp, 'ghosts', 'steady-heron');
fs.mkdirSync(path.join(GD, '.claude'), { recursive: true });
fs.writeFileSync(path.join(GD, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', created: 1 }));
const SD = path.join(tmp, 'stub'); fs.mkdirSync(SD);
const asked = [];
// The server's own decision (screenDecide), with Allow once as lib/ghosts.mjs holdOrOnce keeps it:
// a fingerprint the owner allowed lets that request through once.
let mode = 'guard', guard = {}, lastHold = null;
const once = new Set();
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', d => parts.push(d));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {}
    asked.push({ path: req.url, body });
    if (mode === '500') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"text":"boom"}'); }
    if (body.refused) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ verdict: 'deny', reason: refusedWords(body.refused, { built: 'current', accessibility: true, recording: true }) })); }
    const d = body.did ? { verdict: 'allow' } : G.screenDecide(body, guard);
    let json;
    if (d.verdict === 'allow') json = { verdict: 'allow', text: 'ok', ...(d.act?.action === 'hands' ? { by: 'always' } : {}) };
    else if (once.has(d.fp)) { once.delete(d.fp); json = { verdict: 'allow', text: 'allowed once', ...(d.act?.action === 'hands' ? { by: 'once' } : {}) }; }
    else { lastHold = d.fp; json = { verdict: 'hold', reason: `HELD: ${d.acts[0].reasons.join(',')}. Ask the owner.`, hold: 'h1', text: 'held' }; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const SERVE = path.join(tmp, 'serve.json');
fs.writeFileSync(SERVE, JSON.stringify({ port: server.address().port }));

function mcp(args, env = {}) {
  const p = spawn(process.execPath, [path.join(root, 'mcp/ghost-screen.mjs'), ...args], {
    env: { ...process.env, GHOSTFLEET_SCREEN_HELPER: STUB, STUB_DIR: SD, CLAUDE_FLEET_SOCK: 'fleet-test', CLAUDE_FLEET_SLOT: 'steady-heron', ...env },
    stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buf = '', seq = 0;
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } catch {}
    }
  });
  const exited = new Promise(r => p.on('exit', code => r(code)));
  const rpc = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); resolve({ timeout: true }); }, 20000);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const call = async (name, a = {}) => (await rpc('tools/call', { name, arguments: a })).result || {};
  return { p, rpc, call, exited, end: () => p.stdin.end() };
}
const text = (r) => (r.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ');
// What reached the person's own mouse and keyboard, and what was pressed in the background.
const clicks = () => ops(SD).filter(o => o.op === 'click');
const fores = () => ops(SD).filter(o => o.op === 'click' || o.op === 'type');
const presses = () => ops(SD).filter(o => o.op === 'bg' || o.op === 'click' || o.op === 'type');
const dids = () => asked.filter(a => a.body.did).map(a => a.body.did);
{
  const m = mcp(['--dir', GD, '--serve', SERVE]);
  const init = await m.rpc('initialize', { protocolVersion: '2025-06-18' });
  is('the tool answers initialize as an MCP server named ghost-screen', 'ghost-screen', init.result?.serverInfo?.name);
  const list = await m.rpc('tools/list');
  is('it offers windows, focus, look, tree, click, type, steps, watch and done, and on a Mac open', ['windows', 'focus', 'look', 'tree', 'click', 'type', 'steps', ...(process.platform === 'darwin' ? ['open'] : []), 'watch', 'done'],
     (list.result?.tools || []).map(t => t.name));
  // WHICH BROWSER: a ghost with one of its own does the web there (its section says so), and both tools
  // have an `open`. What the screen says of its own must not send that ghost to the owner's browser.
  const screenSays = (browser) => { const t = M.claudeMd({ name: 'Steady Heron', computer: true, screen: true, browser }); return t.slice(t.indexOf('## The screen'), t.indexOf(browser ? '## The browser' : '## Heartbeat')).replace(/\s+/g, ' '); };
  is('a ghost with a browser of its own is told by the screen too that the web goes there, and that open is for when the owner asks for theirs; one without is told to use open',
     [[true, true, false], [false, false, true]], [true, false].map(b => [/The web is done in your own browser/, /Only when the owner asks for theirs, use the `open` of ghost-screen/, /To go to a web address, use `open`/].map(re => re.test(screenSays(b)))));
  if (process.platform === 'darwin') is('… and so does the tool itself', true, /If you have a browser of your own \(the ghost-browser tools\), do the web there, and use this only when the person asks for theirs/.test((list.result?.tools || []).find(t => t.name === 'open')?.description || ''));
  else na('… and so does the tool itself', 'open is offered on a Mac only');
  const tools = Object.fromEntries((list.result?.tools || []).map(t => [t.name, Object.keys(t.inputSchema?.properties || {})]));
  is('type takes a field by its name and a window, and click and type take nothingHappened', [true, true, true, true],
     [tools.type?.includes('name'), tools.type?.includes('window'), tools.type?.includes('nothingHappened'), tools.click?.includes('nothingHappened')]);
  const schema = Object.fromEntries((list.result?.tools || []).map(t => [t.name, t.inputSchema || {}]));
  is('focus, look, tree, click and type take a window\'s handle beside its title, as an integer, and focus needs one or the other, not the title',
     [['focus', 'integer', false], ['look', 'integer', false], ['tree', 'integer', false], ['click', 'integer', false], ['type', 'integer', false], true],
     [...['focus', 'look', 'tree', 'click', 'type'].map(t => [t, schema[t]?.properties?.handle?.type, (schema[t]?.required || []).includes('window')]),
      /handle/.test((list.result?.tools || []).find(t => t.name === 'windows')?.description || '')]);

  const look = await m.call('look', { window: 'Stand-in' });
  is('look answers with the picture of the window', 'image', look.content?.[0]?.type);
  is('… and keeps it in the ghost\'s own folder, where it can Read it', true, fs.existsSync(path.join(GD, '.screen', 'look-0001.png')));
  is('the banner carries the ghost\'s name, and says it works in the background', ['Steady Heron', 'background'],
     [ops(SD).find(o => o.op === 'watch')?.name, ops(SD).find(o => o.op === 'watch')?.mode]);
  is('every call is asked first, with the ghost\'s folder and who is asking', ['/api/ghosts/screen-check', GD, { sock: 'fleet-test', slot: 'steady-heron' }],
     [asked[0]?.path, asked[0]?.body?.dir, asked[0]?.body?.by]);

  const tree = await m.call('tree', {});
  is('tree lists the fields and buttons by name, with the unnamed one said to have none', true,
     ['Edit "Cliente"', 'Edit "Clave" [password', 'Button "Guardar"', 'Button "Emitir"', 'Button (no name)'].every(s => text(tree).includes(s)));

  const g1 = await m.call('click', { name: 'Guardar' });
  is('a click on Guardar is done in the background', 'Clicked "Guardar" in "Stand-in invoices" in the background, by pattern Invoke. Look again to see what it did.', text(g1));
  is('… by the first way that works, on what was read there and only if it is still there, and the person\'s mouse is not touched',
     [{ route: 'invoke', x: 191, y: 308, expect: '42.4', handle: 4242 }, 0],
     [(({ route, x, y, expect, handle }) => ({ route, x, y, expect, handle }))(presses().at(-1) || {}), fores().length]);
  is('the server was shown what the helper read, not what the ghost asked for', { name: 'Guardar', type: 'Button' },
     (({ name, type }) => ({ name, type }))(asked.filter(a => !a.body.did).at(-1).body.target || {}));
  is('… and was told after which way it went', { way: 'background', route: 'pattern', how: 'Invoke', effect: 'done' }, dids().at(-1));

  const before = presses().length;
  const e1 = await m.call('click', { name: 'Emitir' });
  is('a click on Emitir is held, and the ghost is told why', [true, true], [e1.isError === true, /^HELD: issue/.test(text(e1))]);
  is('… and the helper never hears of it, in the background or otherwise', before, presses().length);

  const u1 = await m.call('click', { x: 439, y: 308 });
  is('a click at a point on something with no name is held as unknown', [true, true, ''], [u1.isError === true, /^HELD: unknown/.test(text(u1)), asked.at(-1).body.target?.name]);
  is('… and nothing is pressed', before, presses().length);

  guard = { screen: { issue: false } };
  const e2 = await m.call('click', { name: 'Emitir' });
  is('with the issue switch off, Emitir is clicked, in the background', [undefined, 'invoke', '42.5'], [e2.isError, presses().at(-1)?.route, presses().at(-1)?.expect]);
  guard = {};

  // The button with no name offers nothing but a real mouse.
  guard = { screen: { unknown: false } };
  const h0 = presses().length;
  const n1 = await m.call('click', { x: 439, y: 308 });
  const tried = presses().slice(h0).map(o => o.route);
  is('when nothing works in the background, every way is tried once, in order, and the owner is asked for the person\'s mouse',
     [['invoke', 'toggle', 'expand', 'select', 'default', 'bm_click', 'mouse'], true, 'hands', 0], [tried, /^It could not be done in the background: .*HELD: hands/.test(text(n1)), asked.at(-1).body.action, fores().length]);
  once.add(lastHold);
  const p0 = presses().length;
  const n2 = await m.call('click', { x: 439, y: 308 });
  is('allowed once, the same click is made with the person\'s mouse, without trying the background again',
     [undefined, ['click'], 'foreground'], [n2.isError, presses().slice(p0).map(o => o.op), ops(SD).filter(o => o.op === 'watch').at(-1)?.mode]);
  is('… and its answer and the audit say who allowed it', [true, { way: 'foreground', by: 'once', process: 'powershell' }],
     [/with the person's mouse and keyboard \(allowed once by the owner\)/.test(text(n2)), dids().at(-1)]);
  guard = {};

  // Typing: by the field's name, in the background, the text exactly as said.
  const said = 'Acme "Norte" Ñandú \\ 5\n';
  const t1 = await m.call('type', { name: 'Cliente', text: said });
  is('typed text reaches the field exactly, in the background, with what it says shown to the server', [said, 'settext', said],
     [presses().at(-1)?.text, presses().at(-1)?.route, asked.filter(a => !a.body.did).at(-1).body.text]);
  is('a type call says what it did and which way', true, /^Typed \d+ characters into "Cliente" in "Stand-in invoices" in the background, by message EM_REPLACESEL\.$/.test(text(t1)));
  await m.call('type', { name: 'Clave', text: 's3cr3t!' });
  const pwAsk = asked.filter(a => !a.body.did).at(-1).body;
  is('into a password field the server is told its length and never the text', [false, 7, 's3cr3t!'],
     ['text' in pwAsk, pwAsk.length, presses().at(-1)?.text]);
  is('… and the report of which way it went carries no text either', false, JSON.stringify(asked.filter(a => a.body.did).at(-1)?.body || {}).includes('s3cr3t'));
  const p1 = presses().length;
  const en = await m.call('type', { name: 'Monto', text: '10', keys: ['enter'] });
  is('Enter in a field is held, and nothing is typed', [true, p1], [/^HELD: unknown/.test(text(en)), presses().length]);

  // THE FIGHT, and TYPING WITH THE PERSON'S KEYBOARD, inside the grant: the field's background ways fail.
  fs.writeFileSync(path.join(SD, 'routes.json'), JSON.stringify({ Monto: { value: 'none', settext: 'none' } }));
  fs.writeFileSync(path.join(SD, 'keys'), '1');
  fs.writeFileSync(path.join(SD, 'hand'), '');
  const q0 = ops(SD).length;
  const tf = await m.call('type', { name: 'Monto', text: '1250' });
  const after = ops(SD).slice(q0);
  const typed = after.filter(o => o.op === 'type');
  is('in the same request the person\'s keyboard is not asked for again; while they type, the ghost waits, reads the field again, and goes on',
     [false, ['1250', '50'], true, true], [asked.slice(-3).some(a => a.body.action === 'hands'), typed.map(o => o.text), typed.every(o => o.quietMs === 1500),
      after.findIndex(o => o.op === 'focused') > after.findIndex(o => o.op === 'type')]);
  is('… the person\'s mouse moving did not stop it, and the answer says so', [undefined, true, true],
     [tf.isError, /it was put back/.test(text(tf)), /waited for them once/.test(text(tf))]);
  fs.rmSync(path.join(SD, 'routes.json'), { force: true });

  // ESC: one Esc from the person, and the screen is theirs until their next message.
  fs.writeFileSync(path.join(SD, 'esc'), '');
  const c0 = presses().length;
  const x1 = await m.call('click', { name: 'Guardar' });
  is('one Esc from the person stops the ghost: "paused: the person pressed Esc", and nothing is pressed', [true, c0], [text(x1).startsWith('paused: the person pressed Esc'), presses().length]);
  const x2 = await m.call('tree', {});
  is('… and every call says so until their next message', [true, c0], [text(x2).startsWith('paused: the person pressed Esc'), presses().length]);
  const watches = ops(SD).filter(o => o.op === 'watch').length;
  await sleep(15);
  markOwner(GD);
  guard = { screen: { unknown: false } };
  const r1 = await m.call('click', { name: 'Guardar' });
  is('the person\'s next message resumes it, in the background, and the click is done', [undefined, watches + 1, 'background', 'bg'],
     [r1.isError, ops(SD).filter(o => o.op === 'watch').length, ops(SD).filter(o => o.op === 'watch').at(-1)?.mode, presses().at(-1)?.op]);
  const a0 = asked.length;
  await m.call('click', { x: 439, y: 308 });
  is('… and the Esc ended the grant: the person\'s mouse is asked for again', true, asked.slice(a0).some(a => a.body.action === 'hands'));
  guard = {};

  // In the background the person's Esc is theirs.
  fs.writeFileSync(path.join(SD, 'esc'), '');
  const b1 = await m.call('click', { name: 'Guardar' });
  is('in the background, an Esc of the person\'s stops nothing', [undefined, 'bg'], [b1.isError, presses().at(-1)?.op]);

  mode = '500';
  const pz = presses().length;
  const s1 = await m.call('click', { name: 'Guardar' });
  is('a server that errs is a no, and nothing is pressed', [true, pz], [/could not ask/.test(text(s1)), presses().length]);
  mode = 'guard';

  const d = await m.call('done', {});
  is('done gives the screen back', [true, 'release'], [/person's again/.test(text(d)), ops(SD).at(-1)?.op]);
  await m.call('look', { window: 'Stand-in' });
  m.end();
  const code = await m.exited;
  is('when the session ends the tool releases the screen and exits', [0, 'release'], [code, ops(SD).at(-1)?.op]);
}
{
  const m = mcp(['--dir', GD, '--serve', path.join(tmp, 'no-serve.json')]);
  await m.rpc('initialize', {});
  const before = presses().length;
  const r = await m.call('click', { name: 'Guardar' });
  is('with fleet-serve not set up, nothing is pressed and the ghost is told', [true, true, before], [r.isError === true, /could not ask/.test(text(r)), presses().length]);
  m.end(); await m.exited;
}
{
  // The ghost's tool, over a helper macOS refuses and then one it lets: two processes, and no restart
  // of the session between them.
  fs.writeFileSync(path.join(SD, 'no-grant'), ''); fs.rmSync(path.join(SD, 'starts'), { force: true });
  const n0 = asked.length;
  const m = mcp(['--dir', GD, '--serve', SERVE]);
  await m.rpc('initialize', {});
  const r1 = await m.call('windows', {});
  fs.rmSync(path.join(SD, 'no-grant'));
  const r2 = await m.call('windows', {});
  is('the tool whose helper is refused says so in the server\'s words, as this ghost, and its next call starts another helper, which is let',
     [true, true, false, { sock: 'fleet-test', slot: 'steady-heron' }, false, 2],
     [r1.isError === true, /none is missing/.test(text(r1)), /says which switch/.test(text(r1)), asked.slice(n0).find(a => a.body.refused === 'accessibility')?.body.by, r2.isError === true, read(path.join(SD, 'starts')).split('\n').filter(Boolean).length]);
  m.end(); await m.exited;
}
{
  const m = mcp(['--serve', SERVE]);
  await m.rpc('initialize', {});
  const r = await m.call('look', { window: 'Stand-in' });
  is('a tool started without its ghost\'s folder refuses', true, r.isError === true && /folder/.test(text(r)));
  m.end(); await m.exited;
}
if (isWsl()) na('off Windows, the tool says there is no screen', 'this is WSL, which has a Windows screen');
else {
  // Never the Mac's own helper app: on a Mac where its owner has made it, this tool would start that
  // real app, and its first call shows the person a banner on their screen. A folder with no app in
  // it is a Mac that has not set it up, which is what this row asks about.
  const m = mcp(['--dir', GD, '--serve', SERVE], { GHOSTFLEET_SCREEN_HELPER: '', GHOSTFLEET_SCREEN_APP: path.join(tmp, 'none', 'Ghostfleet Screen.app') });
  await m.rpc('initialize', {});
  const r = await m.call('look', {});
  is('off Windows, the tool says there is no screen', true, r.isError === true && /no screen to use|not set up on this Mac/.test(text(r)));
  m.end(); await m.exited;
}

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`${rows.join('\n')}\n`);
