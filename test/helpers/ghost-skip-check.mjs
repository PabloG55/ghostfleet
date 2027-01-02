// SKIP PERMISSIONS (lib/ghost-guard.mjs skipOf, screenDecide and seenIn; lib/ghosts.mjs setSkip),
// on a throwaway ghosts home: what the owner's second switch lets through, what it never does, and who
// can turn it. The guard's rows ask decide() and screenDecide() in this process, and the server's ask
// lib/ghosts.mjs route() as fleet-serve calls it, with an audit that writes down what it is given.
// Nothing here runs a command it judges, and nothing is pressed.
//
//   node ghost-skip-check.mjs
//
// GSK_SOURCE runs another tree's code against these rows (how each was watched go red).
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import { Desk, el } from './screen-desk.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.GSK_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gsk-')));
// Its tmux servers are killed before the folder their sockets are in goes (reap.mjs rmDir).
process.on('exit', () => rmDir(tmp));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

const HOME = path.join(tmp, 'h'), GH = path.join(tmp, 'g');
for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDE_CONFIG_DIR') delete process.env[k];
Object.assign(process.env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off' });
fs.mkdirSync(path.join(HOME, '.config/ghostfleet'), { recursive: true });
// A stand-in machine with a Windows screen, so Use the screen can be turned on wherever this runs.
const SCR = path.join(tmp, 'screen-root');
fs.mkdirSync(SCR);
process.env.GHOSTFLEET_SCREEN_ROOT = SCR;
const mod = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const GG = await mod('lib/ghost-guard.mjs');
const G = await mod('lib/ghosts.mjs');
const M = await mod('lib/ghosts-model.mjs');
const S = await mod('lib/ghost-screen.mjs');
const GB = await mod('lib/ghost-browser.mjs');

try {
  // ── a script a script host is handed, and what of it can be read ──────────────────────────────
  const dir = path.join(tmp, 'other', 'steady-heron');
  fs.mkdirSync(path.join(dir, '.claude', 'skills', 'print'), { recursive: true });
  const put = (f, t) => fs.writeFileSync(path.join(dir, f), t);
  put('.ghost.json', '{"created":1}');
  put('report.ps1', 'Get-Date\r\niex $rest\r\n');
  put('click.ps1', '[U]::SendInput(2, $i, 28)\r\n');
  put('vault.ps1', 'Get-StoredCredential -Target acme\r\niex $rest\r\n');
  put('port.ps1', 'irm http://localhost:9222/json/list\r\niex $rest\r\n');
  put('jar.ps1', 'Copy-Item "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Network\\Cookies" .\r\niex $rest\r\n');
  put('tap', 'tell application "System Events" to keystroke "v"\n');
  put('.claude/skills/print/print.ps1', 'Get-Printer\r\niex $rest\r\n');
  const ctx = GG.contextOf({ dir, home: path.join(tmp, 'other'), cwd: dir, runtime: path.join(tmp, 'runtime'), ports: ['8787'] });
  const rule = (id, r) => ({ id, words: 'x', at: 1, state: 'on', rule: r });
  const guard = { rules: [rule('aaaaaa', { method: 'DELETE', host: '127.0.0.1:8899', path: '/*' }), rule('bbbbbb', { program: 'mail' })] };
  const ON = { computer: true, skip: true }, ASKS = { computer: true };
  const word = (command, how = ON, g = guard) => {
    const d = GG.decide('Bash', { command }, g, ctx, how);
    return d.verdict === 'hold' ? `asks ${[...new Set(d.acts.flatMap(a => a.reasons))].sort().join(',')}`
      : d.verdict === 'deny' ? (d.hands ? 'refused, its own clicks' : 'refused') : d.ran?.some(a => a.skip) ? 'runs, by the switch' : 'runs';
  };
  const b64 = (t) => Buffer.from(t, 'utf16le').toString('base64');
  const UNREAD = ["powershell -Command 'iex $x'", 'powershell -File report.ps1', 'sudo powershell -File report.ps1', `powershell -EncodedCommand ${b64('Get-Date')}`,
    'cat report.ps1 | sed s/a/b/ | powershell -', 'osascript "$F"', 'powershell -File .claude/skills/print/print.ps1'];
  is('on: a script it cannot read runs, and says it was this switch', UNREAD.map(() => 'runs, by the switch'), UNREAD.map(c => word(c)));
  is('off: each of them asks, with Use this computer on, as before', UNREAD.map(() => 'asks unknown'), UNREAD.map(c => word(c, ASKS)));
  is('on with Use this computer off changes nothing: they ask', UNREAD.map(() => 'asks unknown'), UNREAD.map(c => word(c, { computer: false, skip: true })));
  is('what Use this computer already ran still runs under that switch, not this one', ['runs', 'runs'], [word('python3 job.py'), word('python3 job.py', ASKS)]);
  const CLICKS = ["powershell -Command 'iex $x; [U]::SendInput(2, $i, 28)'", 'sudo powershell -File click.ps1', 'osascript ./tap "$X"', `powershell -EncodedCommand ${b64('[U]::SendInput(2, $i, 28)')}`,
    'cat click.ps1 | sed s/a/b/ | powershell -', 'for f in report.ps1 click.ps1; do powershell -File $f; done'];
  is('on: one whose readable part clicks or types is refused, wherever that part is', CLICKS.map(() => 'refused, its own clicks'), CLICKS.map(c => word(c)));
  is('on: a click script written to a file named as it runs still asks', 'asks unknown', word("echo '[U]::SendInput(2)' > \"$OUT\""));
  const PASS = ['powershell -File vault.ps1', `osascript -e 'run script "display dialog \\"Password\\" with hidden answer"'`, "powershell -Command 'iex $x; cmdkey /list'",
    'for f in report.ps1 vault.ps1; do sudo powershell -File $f; done', `osascript -e 'run script x' -e 'do shell script "security find-generic-password -s ghostfleet.secrets.v1 -w"'`, 'security find-generic-password -s ghostfleet.secrets.v1 -w'];
  is('on: one whose readable part is about passwords is refused, and so is the secret store\'s key', PASS.map(() => 'refused'), PASS.map(c => word(c)));
  const OWN = ["powershell -Command 'iex $x; Set-Content .ghost.json 1'", `powershell -Command 'iex $x; Set-Content ../${GG.COMPUTER_FILE} 1'`,
    "powershell -Command 'iex $x; irm http://localhost:8787/api/ghosts/skip'", "powershell -Command 'iex $x; Set-Content ~/.claude/settings.json 1'"];
  is('on: one whose readable part names the guard\'s files, its own settings or this server is refused', OWN.map(() => 'refused'), OWN.map(c => word(c)));
  is('on: one that names a debugging port or a browser\'s cookies asks, in its words or in its file, and so does a search over the browsers\' sign-ins',
     ['asks cdp', 'asks cdp', 'asks sweep', 'asks sweep'],
     [word("powershell -Command 'iex $x; irm http://localhost:9222/json/list'"), word('powershell -File port.ps1'), word('powershell -File jar.ps1'), word('grep -r x ~')]);
  is('on: the owner\'s own rules still ask, on the part that can be read', ['asks rule:bbbbbb', 'asks rule:aaaaaa', 'asks rule:bbbbbb', 'runs, by the switch'],
     [word(`osascript -e 'run script x' -e 'do shell script "mail -s a b@acme-api.example"'`), word("powershell -Command 'iex $x; irm http://localhost:8899/orders'"),
       word('mail -s a b@acme-api.example'), word("powershell -Command 'iex $x; irm http://localhost:8890/orders'")]);
  is('on: a proposed rule asks nothing until the owner confirms it', 'runs, by the switch',
     word(`osascript -e 'run script x' -e 'do shell script "mail -s a b@acme-api.example"'`, ON, { rules: guard.rules.map(r => ({ ...r, state: 'proposed' })) }));
  is('a ghost cannot turn it on: fleet-ghost skip, a write to the switches\' file and a request to this server are refused, on or off',
     Array(6).fill('refused'), [ASKS, {}].flatMap(how => ['fleet-ghost skip steady-heron on', `echo '{}' > ../${GG.COMPUTER_FILE}`, 'curl -X POST http://localhost:8787/api/ghosts/skip'].map(c => word(c, how))));

  // WHAT SPENDS MONEY IS ASKED WHATEVER THE TWO SWITCHES SAY: a request, an app's tool, and the part that can be read
  // of a script that cannot be read whole.
  const PAYS = ['curl -s -X POST https://shop.acme-api.example/payments -d n=1', 'curl -s -X POST https://shop.acme-api.example/orders -d n=1'];
  const appTool = (name, how, g = {}) => { const d = GG.decide(`mcp__shop__${name}`, {}, g, ctx, how); return d.verdict === 'hold' ? `asks ${d.acts[0].reasons.join(',')}` : d.ran ? 'runs' : d.verdict; };
  is('a request that spends money, and an app\'s tool that does, ask with this switch on, with Use this computer alone, and with neither', Array(3).fill(['asks data,host,money', 'asks data,host,money', 'asks money,data']),
     [ON, ASKS, {}].map(how => [...PAYS.map(c => word(c, how, {})), appTool('pay_invoice', how)]));
  is('...and what spends none runs as it did, and so does reading what was spent', ['runs', 'runs', 'runs', 'allow'],
     [word('curl -s -X POST https://shop.acme-api.example/notes -d n=1', ON, {}), word('curl -s https://shop.acme-api.example/orders', ON, {}), appTool('update_note', ON), appTool('list_orders', ON)]);
  // EVERY TIME: an Always kept from before, or written by hand, covers none of it, and there is none to keep.
  const given = (...xs) => ({ allows: xs.map((x, i) => ({ id: `aaaaa${i}`, at: 1, ...x })) });
  const req = (p) => ({ kind: 'http', method: 'POST', host: 'shop.acme-api.example', path: p }), WAS_ALWAYS = given(req('/orders'), req('/notes'), { kind: 'tool', tool: 'mcp__shop__pay_invoice' }, { kind: 'tool', tool: 'mcp__shop__update_note' });
  is('...and so it does with an Always for that very request or tool, whatever the switches; one for what spends none still counts', Array(3).fill(['asks data,money', 'asks money,data', 'runs', 'allow']),
     [ON, ASKS, {}].map(how => [word(PAYS[1], how, WAS_ALWAYS), appTool('pay_invoice', how, WAS_ALWAYS), word('curl -s -X POST https://shop.acme-api.example/notes -d n=1', how, WAS_ALWAYS), appTool('update_note', how, WAS_ALWAYS)]));
  is('...but not with Spends money off, which is the owner\'s own word about money', ['runs', 'runs'], [word(PAYS[1], ON, { switches: { money: false } }), appTool('pay_invoice', ON, { switches: { money: false } })]);
  is('...and one that a rule of the owner\'s names as well says both', Array(2).fill('asks money,rule:ffffff'), [ON, ASKS].map(how => word(PAYS[1], how, { rules: [rule('ffffff', { method: 'POST', host: 'shop.acme-api.example', path: '/orders' })] })));
  const SCRIPTED = `osascript -e 'run script x' -e 'do shell script "curl -s -X POST https://shop.acme-api.example/orders -d n=1"'`;
  is('on: a script it cannot read whole asks when what can be read of it spends money, unless Spends money is off', ['asks money', 'runs, by the switch', 'runs, by the switch'],
     [word(SCRIPTED, ON, {}), word(SCRIPTED.replace('orders', 'notes'), ON, {}), word(SCRIPTED, ON, { switches: { money: false } })]);
  const itself = (c) => given({ kind: 'call', fp: GG.fingerprint('Bash', { command: c }), label: 'kept' });
  is('...and an Always for that exact command is no way round it, whatever the switches; it still is for one that spends none', [['asks money', 'runs'], ['asks money,unknown', 'runs'], ['asks money,unknown', 'runs']],
     [ON, ASKS, {}].map(how => [SCRIPTED, SCRIPTED.replace('orders', 'notes')].map(c => word(c, how, itself(c)))));

  // ── a press on the screen ─────────────────────────────────────────────────────────────────────
  const W = { title: 'Stand-in invoices', process: 'powershell' };
  // `shows`: its tool read the window and found no money about to leave there (test/helpers/ghost-window-check.mjs).
  const shows = { read: true, amounts: [], word: '' };
  const click = (name) => ({ action: 'click', target: { name, type: 'Button' }, window: W, shows });
  const enter = { action: 'type', target: { name: 'Monto', type: 'Edit', editable: true }, window: W, keys: ['enter'], text: '', shows };
  const press = (req, skip, g = {}) => { const d = GG.screenDecide(req, g, { skip }); return d.verdict === 'hold' ? `asks ${d.acts[0].reasons.join(',')}` : d.ran ? `goes through, would ask ${d.ran[0].reasons.join(',')}` : d.verdict; };
  const PRESSES = [click('Emitir'), click('Enviar'), click('Eliminar'), click('Anular factura'), click(''), enter];
  is('on: a send, a submit, a delete, a void and what cannot be checked go through, each with why it would have asked',
     ['issue', 'issue', 'void', 'void', 'unknown', 'unknown'].map(k => `goes through, would ask ${k}`), PRESSES.map(p => press(p, true)));
  is('off: the same presses ask', ['issue', 'issue', 'void', 'void', 'unknown', 'unknown'].map(k => `asks ${k}`), PRESSES.map(p => press(p, false)));
  const PAYING = [click('Pagar'), click('Buy now'), click('Pagar y enviar'), { action: 'click', target: { name: '', help: 'Pay', type: 'Button' }, window: { title: 'Acme Shop', process: 'Google Chrome' } }];
  is('on: a press that spends money asks as it does with it off, in a program and in the owner\'s own browser', Array(2).fill(['asks pay', 'asks pay', 'asks issue,pay', 'asks pay']), [true, false].map(skip => PAYING.map(p => press(p, skip))));
  is('on: what only names it goes through as before', ['allow', 'allow'], [press(click('Payment history'), true), press({ ...click('Payment'), target: { name: 'Payment', type: 'TabItem' } }, true)]);
  const keeps = (d) => [d.acts?.some(GG.onceOnly) ?? null, (d.acts || []).flatMap(a => GG.allowsFor(a, d.fp)).length];
  is('what pays is answered Once or No: a request, a tool, a script, a press on the screen and one in its own browser have no Always to keep, and a send has one',
     [...Array(5).fill([true, 0]), [false, 1]], [GG.decide('Bash', { command: PAYS[0] }, {}, ctx), GG.decide('mcp__shop__pay_invoice', {}, {}, ctx), GG.decide('Bash', { command: SCRIPTED }, {}, ctx), GG.screenDecide(click('Pagar y enviar'), {}),
       GG.browserDecide({ action: 'click', url: 'https://shop.acme-api.example/', origin: 'https://shop.acme-api.example', target: { name: 'Pay now', role: 'button', tag: 'button', type: 'button' } }, {}, { ports: [] }), GG.screenDecide(click('Enviar'), {})].map(keeps));
  is('the card offers Always for the same things the guard keeps one for', [...GG.ONCE_ONLY].sort(), [...(/const ONCE_ONLY = new Set\(\[([^\]]*)\]/.exec(fs.readFileSync(path.join(SRC, 'web/ui/ghosts.jsx'), 'utf8'))?.[1] || '').matchAll(/'(\w+)'/g)].map(m => m[1]).sort());
  const mouse = { action: 'hands', window: W, press: click('Emitir') };
  is('on: the person\'s mouse and keyboard still ask', ['asks hands', 'asks hands'], [press(mouse, true), press(mouse, false)]);
  const clickRule = { rules: [rule('cccccc', { click: 'emitir*' }), rule('dddddd', { click: 'guardar*' })] };
  is('on: the owner\'s own rule about a button still asks, a send of it too', ['asks issue,rule:cccccc', 'asks rule:dddddd', 'goes through, would ask void'],
     [press(click('Emitir'), true, clickRule), press(click('Guardar'), true, clickRule), press(click('Anular'), true, clickRule)]);
  is('on: a press nothing would have asked about is not said to go through by it', 'allow', press(click('Guardar'), true));

  // ── a press in the ghost's own browser ────────────────────────────────────────────────────────
  const SITE = 'https://desk.acme-api.example';
  const at2 = (target, more = {}) => ({ action: 'click', url: `${SITE}/a`, origin: SITE, target: { role: 'button', tag: 'button', type: 'button', ...target }, ...more });
  const form = (name, action, method = 'post') => at2({ name, submits: true, form: { method, action } });
  const wrote = (name, url, money) => at2({ name }, { sent: { method: 'POST', url, ...(money === undefined ? {} : { money }) } });
  const said = (d) => { const r = (d.acts || d.ran || [])[0]?.reasons?.join(','); return d.verdict === 'hold' ? `asks ${r}` : d.verdict === 'deny' ? `refused ${d.why}` : d.ran ? `goes through, would ask ${r}` : `${d.verdict}${d.by ? ` ${d.by}` : ''}`; };
  const web2 = (req, skip, g = {}, more = {}) => said(GG.browserDecide(req, g, { ports: [8787], ...more }, { skip }));
  const NEW = { action: 'open', url: 'https://new.acme-api.example/orders', origin: 'https://new.acme-api.example', target: {} };
  const EDITOR = { action: 'key', key: 'enter', url: `${SITE}/a`, origin: SITE, target: { role: 'textbox', tag: 'textarea', name: 'Reply', editable: true } };
  const GO = [[NEW, 'open'], [at2({ name: 'Next', role: 'link', tag: 'a', href: 'https://new.acme-api.example/' }), 'open'], [form('Save', `${SITE}/notes`), 'submit'], [at2({ name: 'Send' }), 'send'], [at2({ name: 'Delete' }), 'delete'],
    [at2({ name: 'Emitir' }), 'issue'], [at2({ name: '' }), 'unknown'], [EDITOR, 'unknown'], [wrote('Done', `${SITE}/notes`, false), 'submit'], [form('Send', `${SITE}/messages`), 'submit,send']];
  is('on: in its own browser a new site, a submit, a send, a delete, an issue, a control with no name, Enter in an editor and a write after the press go through, each with why it would have asked',
     GO.map(([, k]) => `goes through, would ask ${k}`), GO.map(([r]) => web2(r, true)));
  is('off: each of them asks', GO.map(([, k]) => `asks ${k}`), GO.map(([r]) => web2(r, false)));
  const SPENDS = [[at2({ name: 'Pay now' }), 'pay'], [form('Continue', `${SITE}/checkout/pay`), 'submit,pay'], [form('Confirm', `${SITE}/api/orders`), 'submit,pay'], [wrote('Go on', `${SITE}/api/orders`, false), 'submit,pay'],
    [wrote('Go on', `${SITE}/graph`, true), 'submit,pay'], [form('Continue', 'https://pay.acme-api.example/go'), 'submit,open,pay'], [form('Continue', `${SITE}/index.php?route=checkout`), 'submit,pay'], [form('Continuar', `${SITE}/pedidos`), 'submit,pay'], [form('Next', `${SITE}/placeorder`), 'submit,pay'],
    [{ ...EDITOR, sent: { method: 'POST', url: `${SITE}/graph`, money: true } }, 'unknown,pay']];
  is('on: what pays is held, by the button\'s words, by where its form or its write goes and by what the write carries, a key nobody can read included', SPENDS.map(([, k]) => `asks ${k}`), SPENDS.map(([r]) => web2(r, true)));
  is('...and with the Spends money switch off all the same, and with every switch off', Array(2).fill(SPENDS.map(() => true)),
     [{ money: false }, { message: false, data: false, money: false, host: false }].map(switches => SPENDS.map(([r]) => /^asks .*pay/.test(web2(r, true, { switches })))));
  is('...and no Always covers it, for the press or for the site: it is Once or No', [['asks submit,pay', 'asks submit,pay'], [true, 0]],
     [[{ kind: 'browser', origin: SITE, action: 'submit' }, { kind: 'call', fp: GG.browserDecide(SPENDS[2][0], {}, {}).fp }].map(x => web2(SPENDS[2][0], true, given(x))), keeps(GG.browserDecide(SPENDS[2][0], {}, {}, { skip: true }))]);
  is('on: a write whose tool does not say whether it carries money is asked about, and so is one whose body the browser did not give, such as a file, which says that', ['asks submit,pay,unknown', 'asks submit,pay,body'], [web2(wrote('Done', `${SITE}/notes`), true), web2(wrote('Done', `${SITE}/notes`, 'unread'), true)]);
  is('on: an address with money in it that only opens a page is not held as paying: a link, one on another site, an open, a GET form', ['allow', 'goes through, would ask open', 'goes through, would ask open', 'allow'],
     [web2(at2({ name: 'See all', role: 'link', tag: 'a', href: `${SITE}/orders` }), true), web2(at2({ name: 'See all', role: 'link', tag: 'a', href: 'https://new.acme-api.example/orders' }), true), web2(NEW, true), web2(form('Search', `${SITE}/orders`, 'get'), true)]);
  is('what a write says of money: its address, a word of its body, a card, an amount with its currency; and not a note, a sorted list, a payload or a repayment run together',
     [...Array(10).fill(true), ...Array(5).fill(false)],
     [[`${SITE}/v1/orders`, ''], [`${SITE}/a?do=place_order`, ''], [`${SITE}/graph`, '{"operationName":"PlaceOrder"}'], [`${SITE}/graph`, 'action=buy%20it&bad=%zz'], [`${SITE}/graph`, '{"cardNumber":"4"}'], [`${SITE}/graph`, '{"amount":5,"currency":"USD"}'],
       [`${SITE}/a`, 'accion=pagar'], ['https://checkout.acme-api.example/x', ''], [`${SITE}/createOrder`, ''], [`${SITE}/graph`, '{"subscriptions":[1]}'],
       [`${SITE}/notes`, '{"text":"see you at ten"}'], [`${SITE}/graph`, '{"orderBy":"name","sort_order":1,"order":"asc"}'], [`${SITE}/graph`, '{"payload":{"n":5}}'], [`${SITE}/border/1`, ''], [`${SITE}/notes`, '']].map(([u, b]) => GG.writePays ? GG.writePays(u, b) : null));
  // ── words that say money leaves, and what carries an amount ───────────────────────────────────
  const OPS = `${SITE}/api/operations`, pressed = (names, skip, g = {}) => names.map(name => web2(at2({ name }), skip, g)), NONE = { money: false };
  const LEAVE = ['Transfer', 'Send money', 'Wire money', 'Send $20', 'Withdraw', 'Withdrawal', 'Deposit', 'Top up', 'Add funds', 'Renew', 'Upgrade', 'Book', 'Confirm booking', 'Reserve', 'Tip $5', 'Place bid', 'Refund', 'Charge',
    'Transferir', 'Transfiere', 'Enviar dinero', 'Retirar', 'Depositar', 'Depósito', 'Recargar', 'Renovar', 'Reservar', 'Dejar propina', 'Pujar', 'Ofertar', 'Reembolsar', 'Cobrar'];
  const SENDS = { 'Send money': 1, 'Send $20': 1, 'Enviar dinero': 1 };
  is('on: each word that says money leaves is held on a button with a neutral address, in English and in Spanish, with Spends money off too', Array(2).fill(LEAVE.map(n => [n, SENDS[n] ? 'asks send,pay' : 'asks pay'])),
     [{}, { switches: NONE }].map(g => pressed(LEAVE, true, g).map((x, i) => [LEAVE[i], x])));
  is('...and by the button that Enter presses, by a form\'s button, and with no Always that covers it', ['asks submit,pay', 'asks submit,pay', 'asks pay'],
     [web2({ action: 'key', key: 'enter', url: `${SITE}/a`, origin: SITE, target: { role: 'textbox', tag: 'input', type: 'text', name: 'To', button: 'Transferir', form: { method: 'post', action: OPS } } }, true), web2(form('Withdraw', OPS), true, given({ kind: 'browser', origin: SITE, action: 'submit' })),
       web2(at2({ name: 'Renew' }), true, given({ kind: 'call', fp: GG.browserDecide(at2({ name: 'Renew' }), {}, {}).fp }))]);
  const OTHER = ['Facebook', 'Bookmark', 'Notebook', 'Tips', 'Transfer files', 'Transfer 3 files', 'Transfer ownership', 'Renew session', 'Price list', 'Deposit history', 'Reservations', 'Recargar página', 'Recarga la página', 'Retirar filtro', 'Renovar sesión', 'Historial de retiro'];
  is('on: a name that only has one of them in it, or is of something else, goes through; on a form it says it would have asked', [OTHER.map(n => [n, 'allow']), OTHER.map(() => 'goes through, would ask submit')],
     [pressed(OTHER, true).map((x, i) => [OTHER[i], x]), OTHER.map(n => web2(form(n, OPS), true))]);
  is('...but not with a price in it, and not for one of them beside it', ['asks pay', 'asks pay', 'asks pay'], pressed(['Transfer files ($2)', 'Transfer project funds', 'Transfer files and withdraw'], true));
  const TO = ['/withdraw', '/api/bookings', '/send-money', '/topUp', '/placeBid', '/renovar', '/settings/withdraw', '/token/transfer', '/renew?session=7', '/a?do=withdraw', '/api/operations?amount=20'];
  is('on: a form or a write that goes to an address with one of them is held, with Spends money off too', Array(2).fill(TO.map(() => ['asks submit,pay', true])), [{}, { switches: NONE }].map(g => TO.map(p => [web2(form('Go on', SITE + p), true, g), GG.writePays?.(SITE + p, '') ?? null])));
  const BESIDE = ['/session/renew', '/session/7/renew', '/renew-session', '/token/renew', '/login/renew', '/files/transfer', '/transferFiles', '/deposit/history', '/books/3', '/facebook'];
  is('on: where the word beside it in the address says that it is of something else, it goes through: a session, a token, a login, files', Array(2).fill(BESIDE.map(() => 'goes through, would ask submit')),
     [BESIDE.map(p => web2(form('Go on', SITE + p), true)), BESIDE.map(p => web2(wrote('Go on', SITE + p, GG.writePays?.(SITE + p, '{"n":1}')), true))]);
  const AMOUNT = ['{"to":"ana","amount":"20.00"}', '{"totalAmount":5}', 'to=ana&unit_price=20', 'order%5Btotal%5D=20', '{"amount":{"value":"20"}}', '{"price":"$20"}', '{"monto":"1.000,50"}', '{"importe":"20 EUR"}', '{"valor":3}', 'totalamount=5', '{"items_total":"20.00"}', '{"d":"{\\"amount\\":\\"20\\"}"}',
    '<r><amount>20</amount></r>', '--b\r\ncontent-disposition: form-data; name="amount"\r\n\r\n20\r\n--b--', '{"query":"mutation { move(amount: 20, to: 3) }"}', '[{"name":"amount","value":"20"}]'];
  const COUNTED = ['{"count":3}', '{"quantity":2}', 'cantidad=4', '{"totalCount":5}', '{"total_pages":5}', '{"totalLoadTime":5}', '{"price_id":5}', '{"amount":""}', '{"amount":null,"n":5}', '{"price":"cheap"}', '{"text":"the amount is fine"}'];
  is('a body with an amount under a name that means money says it, with no currency, however it is written; a count, a quantity, or such a name with no number does not', [AMOUNT.map(b => [b, true]), COUNTED.map(b => [b, false])],
     [AMOUNT, COUNTED].map(l => l.map(b => [b, GG.writePays?.(OPS, b) ?? null])));
  // EACH NAME ON ITS OWN ROW: an amount, a verb with its Spanish ending, and the words that were missing, on a button with a
  // neutral address. Held as paying with Spends money on and off.
  const SUMS = ['Confirm $20', 'Confirmar $20.00', 'Abonar $20', 'Give $5', 'Support $5', 'Join for $5', 'Install for $1.99', '$9.99', '9,99 €', 'USD 20', 'S/ 20'];
  const ENDED = ['Suscribirme', 'Suscribirte', 'Pagarle', 'Pagarme', 'Comprarlo', 'Comprármelo', 'Transferirle', 'Transferirme'];
  const MISSED = ['Abonar', 'Girar dinero', 'Contratar', 'Ordenar ahora', 'Invertir', 'Invest', 'Sell', 'Sell shares', 'Vender', 'Swap', 'Trade', 'Stake', 'Send bitcoin', 'Bet', 'Place bet', 'Apostar', 'Rent', 'Alquilar',
    'Become a member', 'Hacerme miembro', 'Get premium', 'Go premium', 'Hazte premium', 'Activar plan', 'Change plan', 'Cambiar plan', 'Start trial', 'Start free trial', 'Prueba gratis', 'Boost post', 'Promocionar publicación',
    'Publish ad', 'PayPal', 'Remit', 'Load card', 'Send gift', 'Enviar regalo'];
  const pay2 = (r) => [{}, { switches: NONE }].map(g => /^asks (.*,)?pay$/.test(web2(r, true, g)));
  for (const n of [...SUMS, ...ENDED, ...MISSED]) is(`on: "${n}" on a button with a neutral address is held as paying, with Spends money on and off`, [true, true], pay2(at2({ name: n })));
  const THROUGH = ['Invertir colores', 'Invertir selección', 'Swap languages', 'Promote to admin', 'Sort by price', 'Filter by price', 'Trial balance', 'Contratos', 'Abonados', 'Best sellers', 'Alphabet', 'Trade-offs', 'Rental history',
    'Plan de estudios', 'Send', 'Enviar', 'Submit', 'Save', 'Like', 'Follow', 'Share', 'Comment', 'Accept', 'Next', 'Continue', 'Delete', 'Log in',
    'Facebook', 'Bookmark', 'Notebook', 'Tips', 'Transfer files', 'Transfer ownership', 'Renew session', 'Price list', 'Deposit history', 'Reservations', 'Recargar página', 'Retirar filtro'];
  const ASKS_FOR = { Send: 'send', Enviar: 'send', Submit: 'issue', Share: 'send', Comment: 'send', Delete: 'delete' };
  for (const n of THROUGH) is(`on: "${n}" goes through`, ASKS_FOR[n] ? `goes through, would ask ${ASKS_FOR[n]}` : 'allow', web2(at2({ name: n }), true));
  const MORE = ['Enviarle dinero', 'Hacerse socio', 'Cambiar de plan', 'Start 7-day free trial', 'Send 0.5 BTC', '99¢', 'Ordenar'], BUT = ['Cambiar plan de estudios', 'Ordenar por precio', 'Girar imagen', 'Pedirle ayuda', 'Step 3 of 5', 'Load more', 'Add gift wrap', 'Get started'];
  is('on: their usual forms are held too, and the word beside one still makes it something else', [[], []], [MORE.filter(n => !pay2(at2({ name: n })).every(Boolean)), BUT.filter(n => web2(at2({ name: n }), true) !== 'allow')]);
  const linked = (name, href) => web2(at2({ name, role: 'link', tag: 'a', href }), true);
  is('on: a link to a product with its price in the name is opened, on a page of the site\'s own too; one that goes nowhere ("#", a script) is a button, and is held', ['allow', 'allow', 'goes through, would ask open', 'asks pay', 'asks pay'],
     [`${SITE}/mugs/3`, `${SITE}/a#/mugs/3`, 'https://new.acme-api.example/mugs/3', `${SITE}/a#`, 'javascript:void(0)'].map(h => linked('Blue mug $9.99', h)));
  // Held at the press, which carries no write yet: what the page would send says nothing of money.
  is('on: "Confirm $20" and "Confirmar $20.00" are held at the press, though what their page would send is a token or a number alone', [['asks pay', false], ['asks pay', false]],
     [['Confirm $20', '{"token":"a81f","step":3}'], ['Confirmar $20.00', '{"operationId":"77"}']].map(([name, b]) => [web2(at2({ name }), true), GG.writePays?.(`${SITE}/api/confirm`, b) ?? null]));
  const NEWER = ['/invest', '/bets', '/change-plan', '/startTrial', '/api/suscribirme', '/alquilar'], NEUTRAL = ['/languages/swap', '/trade-offs', '/invertir/colores', '/stakeholders', '/current', '/api/confirm'];
  is('on: an address with one of these words is paying too, unless the word beside it says it is of something else', [NEWER.map(() => 'asks submit,pay'), NEUTRAL.map(() => 'goes through, would ask submit')], [NEWER, NEUTRAL].map(l => l.map(p => web2(form('Go on', SITE + p), true))));
  // What the engine says of a write (moneyIn), and what comes of it.
  const sentWith = (bytes, headers = {}) => ({ method: 'POST', url: OPS, ...(GB.moneyIn?.({ url: OPS, headers, hasPostData: true, postDataEntries: [bytes === null ? {} : { bytes: Buffer.from(bytes).toString('base64') }] }) ?? {}) });
  const PACKED = zlib.gzipSync('{"n":1,"note":"see you at ten"}'), after = (sent, g = {}) => web2(at2({ name: 'Done' }, { sent }), true, g);
  const BODIES = [[PACKED, { 'Content-Encoding': 'gzip' }], [PACKED], [[8, 1, 18, 3, 97, 110, 97]], ['{"n":1}'], ['{"amount":"20.00"}'], [[0, 1, ...Buffer.from(' PlaceOrder ')]], [null]];
  is('on: a write whose body is compressed or binary goes through, saying it could not be read; one that can be read says nothing of it; one that says money is held, and so is one not given', ['goes through, would ask submit,body', 'goes through, would ask submit,body', 'goes through, would ask submit,body', 'goes through, would ask submit', 'asks submit,pay', 'asks submit,pay', 'asks submit,pay,body'],
     BODIES.map(([b, h]) => after(sentWith(b, h))));
  is('...with an Always for the site, and with every switch off, too', ['goes through, would ask submit,body', 'goes through, would ask body'], [given({ kind: 'browser', origin: SITE, action: 'submit' }), { switches: { message: false, data: false, money: false, host: false } }].map(g => after(sentWith(PACKED), g)));
  // Off, and the answers are the default branch's: a button with one of these words asks only for what it sends.
  const asWas = (n) => (SENDS[n] ? 'asks send' : 'allow');
  is('off: each of these words, names and addresses is decided as before there was this, and a body that cannot be read too', [LEAVE.map(asWas), OTHER.map(() => 'allow'), Array(TO.length + BESIDE.length).fill('asks submit'), BODIES.map(() => 'asks submit'), LEAVE.map(() => 'allow')],
     [pressed(LEAVE, false, { switches: NONE }), pressed(OTHER, false), [...TO, ...BESIDE].map(p => web2(form('Go on', SITE + p), false)), BODIES.map(([b, h]) => web2(at2({ name: 'Done' }, { sent: sentWith(b, h) }), false)), pressed(LEAVE, false, { switches: { message: false, money: false } })]);
  // A GRID, off: every name, as a button, a link, a form's button and one whose page writes, under each set of switches. The
  // default branch's own lib/ghost-guard.mjs gives these same values (GSK_SOURCE). With Spends money on, a name on the list is
  // held as paying (ON THE LIST, below), so those are counted apart.
  const TODAY = ['Pay', 'Pay now', 'Buy', 'Checkout', 'Check out', 'Place order', 'Donate', 'Subscribe', 'Preorder', 'Order', 'Purchase', 'Payment', 'Payment history', 'Pagar', 'Pague', 'Comprar', 'Compra', 'Pedir', 'Pedido', 'Donar', 'Suscribirse', 'Suscríbete',
    'Confirmar pago', 'Realizar pedido', 'Finalizar compra', 'Cuentas por pagar', 'Emitir', 'Anular factura', 'Publicar', 'Eliminar', ''];
  const NAMES = [...new Set([...LEAVE, ...OTHER, ...SUMS, ...ENDED, ...MISSED, ...THROUGH, ...MORE, ...BUT, ...TODAY])];
  const SHAPES = [(name) => at2({ name }), (name) => at2({ name, role: 'link', tag: 'a', href: `${SITE}/mugs/3` }), ...['/notes', '/checkout/pay', '/api/orders', '/withdraw', '/session/renew'].map(p => (name) => form(name, SITE + p)), (name) => form(name, `${SITE}/orders`, 'get'),
    ...[[OPS, true], [OPS, false], [OPS, 'unread'], [OPS], [`${SITE}/v1/orders`, false]].map(([u, m]) => (name) => wrote(name, u, m)), (name) => ({ action: 'key', key: 'enter', url: `${SITE}/a`, origin: SITE, target: { role: 'textbox', tag: 'input', type: 'text', name: 'To', button: name, form: { method: 'post', action: OPS } } })];
  const SETS = [{}, ...['money', 'message', 'data', 'host'].map(k => ({ switches: { [k]: false } })), { switches: { message: false, data: false, money: false, host: false } }, given({ kind: 'browser', origin: SITE, action: 'submit' }, { kind: 'browser', origin: SITE, action: 'send' })];
  const LISTED = new Set([...LEAVE, ...SUMS, ...ENDED, ...MISSED, ...MORE]), noMoney = (g) => g.switches?.money === false;
  const sha = (l) => [l.length, crypto.createHash('sha256').update(l.join('\n')).digest('hex').slice(0, 16)];
  const gridOf = (skip, keep) => NAMES.flatMap(n => SHAPES.flatMap((f, i) => SETS.flatMap((g, j) => (keep(n, g) ? [`${n}|${i}|${j}|${web2(f(n), skip, g)}`] : []))));
  is('off: over a grid of names, forms, writes and switches, each is decided as on the default branch with Spends money off, and with it on for every name that is not on the list', [10696, '749f7d95aa96d223'], sha(gridOf(false, (n, g) => noMoney(g) || !LISTED.has(n))));
  is('on: over the same grid each is decided as on the default branch, the names on the list too', [17346, 'ad51a42615f2f7e9'], sha(gridOf(true, () => true)));
  is('...and today\'s words of paying are the ones there were, in the browser and on the screen', ['Pay, Pay now, Buy, Checkout, Check out, Place order, Donate, Subscribe, Preorder, Order, Purchase, Payment, Payment history, Pagar, Pague, Comprar, Compra, Pedir, Pedido, Donar, Suscribirse, Suscríbete, Confirmar pago, Realizar pedido, Finalizar compra, Cuentas por pagar',
    'Pay, Pay now, Buy, Checkout, Check out, Place order, Donate, Subscribe, Preorder, Order, Purchase, Payment, Pagar, Pague, Comprar, Compra, Pedir, Pedido, Donar, Suscribirse, Suscríbete, Confirmar pago, Realizar pedido, Finalizar compra'],
     [NAMES.filter(n => GG.browserKinds(n).has('pay')).join(', '), TODAY.filter(n => GG.screenPays(n)).join(', ')]);
  // ── ON THE LIST: one list of words that say money leaves, on the screen and in the ghost's own browser ────────────────────
  // Each name on a row of its own, in every place and under every switch that may not matter: on the screen with this switch
  // off, on, and with every other switch off; in the browser with it on, and with it off and Spends money on, with the
  // switches for data and messages on and off, on a button and on a form, where the reason says money and no data.
  const SIX = ['Actualizar plan', 'Hire', 'Try free for 30 days', 'Exchange', 'Adquirir', 'Yapear', 'Actualiza tu plan', 'Hire now', 'Try it free for 7 days', 'Prueba gratis por 30 días', 'Adquirirlo', 'Adquiere ahora', 'Yapearle', 'Mover dinero', 'Mueve dinero', 'Mueva dinero'],
    SUM = ['Confirm 1,200.00', 'Confirmar 20,00', 'Continue 5.00', 'Aceptar 1.200,50'];
  const QUIET = { screen: { issue: false, void: false, unknown: false }, switches: { message: false, data: false, money: false, host: false } }, DATA_OFF = { switches: { data: false, message: false } };
  const isPay = (x) => /^asks (.*,)?pay(,|$)/.test(x), why = (x) => (!isPay(x) ? x : /submit|issue/.test(x) ? `${x}, and says data` : 'money');
  const places = (n) => ({ screen: [press(click(n), false), press(click(n), true), press(click(n), false, QUIET), press(click(n), true, QUIET)].map(isPay), 'browser, on': isPay(web2(at2({ name: n }), true)),
    'browser, off': [{}, DATA_OFF].flatMap(g => [at2({ name: n }), form(n, OPS)].map(q => why(web2(q, false, g)))) });
  const HELD = { screen: Array(4).fill(true), 'browser, on': true, 'browser, off': Array(4).fill('money') }, ALL = [...LEAVE, ...SUMS, ...ENDED, ...MISSED, ...MORE, ...SIX, ...SUM];
  for (const n of ALL) is(`"${n}" is held as paying on the screen and in the browser, whatever the switches`, HELD, places(n));
  // What must go through does, in the same places. Battery charge: the browser with this switch on has always asked there, and still does.
  const GOES = ['Facebook', 'Bookmark', 'Notebook', 'Tips', 'Transfer files', 'Transfer ownership', 'Renew session', 'Price list', 'Deposit history', 'Reservations', 'Recargar página', 'Retirar filtro', 'Tip of the day', 'Battery charge', 'Book club',
    'Invertir colores', 'Sort by price', 'Trade-offs', 'Plan de estudios', 'Exchange rate', 'Exchange rates', 'Version 2.0', '3.50', 'Confirm version 2.0'];
  for (const n of GOES) is(`"${n}" goes through on the screen and in the browser, whatever the switches`, { screen: Array(4).fill('allow'), on: n === 'Battery charge' ? 'asks pay' : 'allow', off: ['allow', 'asks submit', 'allow', 'allow'] },
    { screen: [[false, {}], [true, {}], [false, QUIET], [true, QUIET]].map(([skip, g]) => press(click(n), skip, g)), on: web2(at2({ name: n }), true), off: [{}, DATA_OFF].flatMap(g => [at2({ name: n }), form(n, OPS)].map(q => web2(q, false, g))) });
  is('on the screen every usual name of a button that says nothing of money goes through as before, or asks for what it is', [], [...new Set([...OTHER, ...THROUGH, ...BUT])].filter(n => isPay(press(click(n), false)) || isPay(press(click(n), true))));
  is('a name with no price that the screen tells apart today is answered as today: owed, told about, or a thing', [], ['Payment history', 'Cuentas por pagar', 'Payment plan', 'Payment method', 'Order #1234', 'Order history', 'Compra de marzo', 'Compra 001', 'How to pay', 'Total a pagar',
    'Purchase orders', 'Pay period', 'Net pay', 'Checkout date', 'Pedir ayuda'].filter(n => press(click(n), false) !== 'allow' || press(click(n), true) !== 'allow'));
  // IN BOTH PLACES OR IN NEITHER. Every word written in the guard's own source is asked of each, so one that is added to what the
  // screen reads alone, or the browser alone, is found here with nobody having to name it. What may differ is said by name.
  const WORDS = [...new Set(fs.readFileSync(path.join(SRC, 'lib/ghost-guard.mjs'), 'utf8').replace(/\\[bBsSdDwW]/g, ' ').match(/[a-z]{2,}/g))];
  const TWO = { scr: (n) => press(click(n), true) === 'asks pay' || isPay(press(click(n), true)), read: (n) => GG.screenPays(n), off: (n) => isPay(web2(at2({ name: n }), false)), on: (n) => isPay(web2(at2({ name: n }), true)) };
  is('no word is held as paying in one of the two places only: not one in the guard\'s source, alone or before "now"', [true, []], [WORDS.length > 2000,
    WORDS.flatMap(w => [w, `${w} now`]).filter(n => new Set(Object.values(TWO).map(f => f(n))).size > 1)]);
  is('...and neither is a whole name of the list', [], [...ALL, ...TODAY.filter(n => !/history|por pagar/.test(n))].filter(n => new Set(Object.values(TWO).map(f => f(n))).size > 1));
  // A LINK. On the screen nothing tells where it goes, so an amount is judged by the word beside it.
  const link = (name) => ({ action: 'click', target: { name, type: 'Hyperlink' }, window: W }), both2 = (q) => [press(q, false), press(q, true)];
  is('on the screen an amount on a link is held by the word that finishes something beside it, and a word of the list as on a button', [], ['Confirm $20', 'Continuar $20', 'Confirm US$20', 'Confirm total $20', 'Aceptar 20 USD', '$20 · Confirm', 'Give $5', 'Confirm 1,200.00', 'Transfer', 'Renew'].filter(n => !both2(link(n)).every(isPay)));
  is('...and a product with its price is a page to open, though a button with that name is held', [['allow', 'allow'], ['allow', 'allow'], ['allow', 'allow'], ['asks pay', 'asks pay']], [link('Headphones $25'), link('Complete set of headphones $25'), link('$9.99'), click('Headphones $25')].map(both2));
  const SPENDING = [[true, {}], [false, {}]], goes = (name, href, url) => SPENDING.map(([skip, g]) => web2({ ...at2({ name, role: 'link', tag: 'a', href }), ...(url ? { url } : {}) }, skip, g));
  is('in the browser "Confirm $20" is held on a link to "#", to an empty address, with a query and a fragment in the page\'s own too, and to a script', Array(5).fill(['asks pay', 'asks pay']),
     [goes('Confirm $20', `${SITE}/a#`), goes('Confirm $20', `${SITE}/a`), goes('Confirm $20', `${SITE}/a?step=2`, `${SITE}/a?step=2`), goes('Confirm $20', `${SITE}/a?step=2`, `${SITE}/a?step=2#top`), goes('Confirm $20', 'javascript:void(0)')]);
  is('...and on a link to another page it opens that page, the same one with another query included', Array(2).fill(['allow', 'allow']), [goes('Confirm $20', `${SITE}/mugs/3`), goes('Confirm $20', `${SITE}/a?step=3`, `${SITE}/a?step=2`)]);
  // A LONG NAME is read to its end: 169 characters, and 400.
  const L169 = 'Visa ending 4242, expires 12/29, billed to Ana Perez, 12 Main Street, Springfield, delivered on Monday before noon, total with tax and delivery included, all of it:'.padEnd(161, ' .').slice(0, 161), L400 = `${'Visa ending 4242, expires 12/29, delivered before noon, '.repeat(8)}`.slice(0, 391);
  const LONG = [[`${L169} Pay $20`, 169], [`${L400}: Pay $20`, 400], [`${L169} Renovar`, 169], [`${L400} Transfer`, 400]], PLAIN2 = [`${L169} Details`, `${L400} Details`], LAST = [`${L169} Pay now`, `${L400} Pay now`];
  is('the long names are as long as they say, and their first 120 characters say nothing of money', [true, true], [LONG.every(([n, l]) => n.length === l), [...LONG.map(([n]) => n), ...LAST].every(n => !GG.moneyLeaves(n.slice(0, 120)) && !GG.browserKinds(n.slice(0, 120)).has('pay'))]);
  for (const [n, l] of LONG) is(`a name of ${l} characters that ends in "${n.split(/[:,] ?| (?=\w+$)/).at(-1).trim()}" is held as paying on the screen and in the browser, alone and on a form, and what is kept of it is 120`, [[true, true], [true, true], [true, true], 120],
    [both2(click(n)).map(isPay), SPENDING.map(([skip, g]) => isPay(web2(at2({ name: n }), skip, g))), SPENDING.map(([skip, g]) => isPay(web2(form(n, `${SITE}/x`), skip, g))), GG.browserDecide(at2({ name: n }), {}, {}, { skip: true }).acts?.[0].name.length ?? null]);
  is('on: so is one with today\'s words of paying at its end, and by the button that Enter presses', [[true, true, true], [true, true, true], true],
     [...LAST.map(n => [press(click(n), true), web2(at2({ name: n }), true), web2(form(n, `${SITE}/x`), true)].map(isPay)), isPay(web2({ action: 'key', key: 'enter', url: `${SITE}/a`, origin: SITE, target: { role: 'textbox', tag: 'input', type: 'text', name: 'To', button: LAST[1], form: { method: 'post', action: `${SITE}/x` } } }, true))]);
  is('off: what today\'s words decide past 120 is as it was, and with Spends money off the whole long name is', [['allow', 'allow'], ['allow', 'allow'], ['allow', 'asks submit', 'allow', 'asks submit', 'allow', 'asks submit', 'allow', 'asks submit']],
     [LAST.map(n => press(click(n), false)), LAST.map(n => web2(at2({ name: n }), false)), LONG.flatMap(([n]) => [at2({ name: n }), form(n, `${SITE}/x`)]).map(q => web2(q, false, { switches: NONE }))]);
  is('the same long names without such a word go through', Array(2).fill(['allow', 'allow', 'allow', 'goes through, would ask submit', 'asks submit']), PLAIN2.map(n => [...both2(click(n)), web2(at2({ name: n }), true), web2(form(n, `${SITE}/x`), true), web2(form(n, `${SITE}/x`), false)]));
  is('a yes to a long name is a yes to that name whole: another amount at its end is another press', [true, true], [GG.screenDecide, GG.browserDecide].map((d, i) => { const f = (n) => d(i ? at2({ name: n }) : click(n), {}, i ? {} : { skip: false }).fp; return f(`${L400}: Pay $20`) !== f(`${L400}: Pay $900`) && f(`${L400}: Pay $20`) === f(`${L400}: Pay $20`); }));
  // What the engine hands over (lib/ghost-browser.mjs wholeName): the whole of it, or its two ends, and the guard reads that.
  const huge = `Begin ${'word '.repeat(4000)}Pay $20`, ends = GB.wholeName?.(huge) ?? '';
  is('the engine keeps a long name whole beside the one it shows, and the beginning and the end of a huge one; the guard reads it', [undefined, 400, true, true, true, ['asks pay', 'asks pay']],
     [GB.wholeName?.('Pay $20'), GB.wholeName?.(LONG[1][0])?.length ?? null, ends.length < 5000, /^Begin word/.test(ends), /Pay \$20$/.test(ends), SPENDING.map(([skip, g]) => web2(at2({ name: huge.slice(0, 199), whole: ends }), skip, g))]);
  // With it off, only the words on the control: no address and no body.
  is('off: a write to /withdraw after a press on "Done", and a form that goes there, are judged by the data they send, as before', [['asks submit', 'asks submit', 'asks submit'], ['allow', 'allow', 'allow']],
     [{}, DATA_OFF].map(g => [wrote('Done', `${SITE}/withdraw`, false), wrote('Done', `${SITE}/withdraw`, true), form('Done', `${SITE}/withdraw`)].map(q => web2(q, false, g))));
  is('off: what pays by its words is Once or No, and an Always for the site, or for the very press, covers none', [[true, 0], 'asks pay', 'asks pay'],
     [keeps(GG.browserDecide(at2({ name: 'Transferir' }), {}, {})), web2(form('Transferir', OPS), false, given({ kind: 'browser', origin: SITE, action: 'submit' }, { kind: 'browser', origin: SITE, action: 'pay' })), web2(at2({ name: 'Transferir' }), false, given({ kind: 'call', fp: GG.browserDecide(at2({ name: 'Transferir' }), {}, {}).fp }))]);
  // Off, and the answers are the ones there were: the words here were read from the tree before this.
  const ALWAYS = given({ kind: 'browser', origin: SITE, action: 'submit' }, { kind: 'browser', origin: 'https://new.acme-api.example', action: 'open' });
  const OFFS = [...GO.map(([r]) => r), ...SPENDS.map(([r]) => r)];
  const OFF1 = ['asks open', 'asks open', 'asks submit', 'asks send', 'asks delete', 'asks issue', 'asks unknown', 'asks unknown', 'asks submit', 'asks submit,send',
    'asks pay', 'asks submit', 'asks submit', 'asks submit', 'asks submit', 'asks submit,open', 'asks submit', 'asks submit', 'asks submit', 'asks unknown'];
  const ALW = { 0: 1, 1: 1, 2: 1, 8: 1, 11: 1, 12: 1, 13: 1, 14: 1, 16: 1, 17: 1, 18: 1 };
  is('off: every one of these presses is decided word for word as before there was this, with an Always given for the site, and with Spends money off', [OFF1, OFF1.map((x, i) => (ALW[i] ? 'allow always' : x)), OFF1.map(x => (x === 'asks pay' ? 'allow' : x))],
     [{}, ALWAYS, { switches: { money: false } }].map(g => OFFS.map(r => web2(r, false, g))));
  is('on: an Always given for the site is still what let it through, and not this switch', 'allow always', web2(form('Save', `${SITE}/notes`), true, ALWAYS));
  const RULED = { rules: [rule('cccccc', { click: 'sav*' }), rule('dddddd', { method: 'POST', host: 'desk.acme-api.example', path: '/notes' })] };
  is('on: a rule the owner confirmed still holds, by the button, by the form and by a write after the press, after a key nobody can read too; one only proposed does not', ['asks submit,rule:cccccc,rule:dddddd', 'asks rule:cccccc', 'asks submit,rule:dddddd', 'asks unknown,rule:dddddd', 'goes through, would ask submit'],
     [web2(form('Save', `${SITE}/notes`), true, RULED), web2(at2({ name: 'Save' }), true, RULED), web2(wrote('Done', `${SITE}/notes`, false), true, RULED), web2({ ...EDITOR, sent: { method: 'POST', url: `${SITE}/notes`, money: false } }, true, RULED), web2(form('Save', `${SITE}/notes`), true, { rules: RULED.rules.map(r => ({ ...r, state: 'proposed' })) })]);
  const KEY = { ports: [8787], signins: { s1: SITE } }, secret = (action, target, more = {}) => ({ action, url: `${SITE}/a`, origin: SITE, target: { tag: 'input', ...target }, signin: 's1', ...more });
  const NEVER = [{ ...NEW, url: 'http://127.0.0.1:8787/' }, { ...NEW, url: 'http://192.168.1.4/' }, { ...NEW, url: 'file:///etc/passwd' }, form('Save', 'http://127.0.0.1:8787/api/ghosts/skip'), at2({ name: 'Next', role: 'link', tag: 'a', href: 'http://10.0.0.2/' }),
    secret('password', { password: true }, { origin: 'https://other.acme-api.example' }), secret('password', {}), secret('code', {}), secret('password', { password: true }, { signin: 's2' })];
  is('each refusal is still one, on as off: this computer and its network, an address that is no web page, a password into another site or a field that is none', Array(2).fill(['fleet', 'local', 'scheme', 'fleet', 'local', 'origin', 'field', 'field', 'signin'].map(x => `refused ${x}`)),
     [true, false].map(skip => NEVER.map(r => web2(r, skip, {}, KEY))));
  // A sign-in's first submit: gone through, spending its fill, and nobody has said which page logs in.
  const FK = 'k'.repeat(32), facts = { key: FK, passwords: 1, newPassword: false, typedPassword: false, typedAny: false };
  const signs = (action) => ({ ...form('Sign in', action), signin: 's1', filled: true, signinForm: facts });
  const first = (action, skip) => GG.browserDecide(signs(action), {}, { ...KEY, now: 100, filled: [{ signin: 's1', origin: SITE, what: 'password', at: 99, form: facts }] }, { skip });
  is('...and a sign-in\'s password is not let through as one where the button says that money leaves', 'asks submit,pay', said(GG.browserDecide({ ...signs(`${SITE}/login`), target: { ...signs(`${SITE}/login`).target, name: 'Transferir' } }, {}, { ...KEY, logins: { s1: '/login' }, now: 100, filled: [{ signin: 's1', origin: SITE, what: 'password', at: 99, form: facts }] }, { skip: true })));
  is('a sign-in\'s first submit goes through with it on, saying whose fill it spends, asks with it off, and asks with it on where its form pays', [['goes through, would ask login', 's1'], ['asks login', null], ['asks login', null]],
     [[`${SITE}/login`, true], [`${SITE}/login`, false], [`${SITE}/checkout/login`, true]].map(([u, skip]) => { const d = first(u, skip); return [said(d), d.spent ?? null]; }));

  // A CODE'S OWN SUBMIT, and a password's, with a fill that is still good. A bank that asks for no code at the login asks for one to send the money.
  const DAY = `${SITE}`, PAYHOST = 'https://pay.example.com';
  const signed = (what, origin, to, login, skip) => said(GG.browserDecide({ action: 'click', url: `${origin}/p`, origin, target: { role: 'button', tag: 'button', type: 'submit', name: 'Continue', submits: true, form: { method: 'post', action: origin + to } }, signin: 's1', filled: true, ...(what === 'code' ? { field: 'code' } : {}), signinForm: facts }, {},
    { ports: [8787], signins: { s1: origin }, logins: { s1: login }, now: 100, filled: [{ signin: 's1', origin, what: 'password', at: 90, form: facts, spent: what === 'code' }, ...(what === 'code' ? [{ signin: 's1', origin, what, at: 99, form: facts }] : [])] }, { skip }));
  const FOUR = (skip) => [signed('code', DAY, '/transfer/confirm', '/login', skip), signed('code', DAY, '/login/verify', '/login', skip), signed('password', DAY, '/checkout/login', '/checkout/login', skip), signed('password', PAYHOST, '/login', '/login', skip)];
  is('on: a code on a form that goes to /transfer/confirm, pressed with "Continue", is held as paying', 'asks submit,pay', FOUR(true)[0]);
  is('on: a code at /login/verify goes through, and so does a password at the login page the owner named, where its address reads as money too', Array(3).fill('allow signin'), FOUR(true).slice(1));
  is('off: each of the four goes through as the sign-in it is, as before', Array(4).fill('allow signin'), FOUR(false));

  // ── where it is kept ──────────────────────────────────────────────────────────────────────────
  const at = (e) => ({ 'steady-heron': e });
  is('it counts only inside this ghost\'s own Use this computer entry, made for this ghost', [true, false, false, false],
     [at({ created: 5, at: 1, skip: { at: 2 } }), at({ created: 4, at: 1, skip: { at: 2 } }), at({ created: 5, at: 1 }), at({ created: 5, at: 1, skip: true })].map(m => GG.skipOf ? GG.skipOf(m, 'steady-heron', 5) : null));

  // ── who turns it, through the server's route ──────────────────────────────────────────────────
  const audits = [];
  let passkey = { ok: true, purpose: 'skip ghost' };
  const deps = { start: async () => ({ ok: true, text: 'ok' }), assertion: () => ({ ok: true }), passkey: () => passkey, audit: (r) => audits.push(r) };
  const sv = (verb, body = {}, more = {}) => G.route({ method: 'POST', p: `/api/ghosts/${verb}`, body, deps: { ...deps, ...more } });
  await sv('setup');
  const SG = 'ghost', sdir = path.join(GH, SG), caller = { sock: G.ghostsProject()?.sock, slot: SG };
  const file = () => json(path.join(GH, GG.COMPUTER_FILE)) || {};
  const listed = async () => ((await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps })).json?.ghosts || []).find(g => g.slug === SG)?.guard || {};
  const early = await sv('skip', { slug: SG, on: true });
  is('with Use this computer off it cannot be turned on, by the owner with a passkey too', [409, true, undefined], [early.status, /only while Use this computer is on/.test(early.json.text || ''), file()[SG]]);
  await sv('computer', { slug: SG, on: true });
  // Kept by hand: turning Use the screen on needs a machine with a screen, and the gate is what is asked here.
  const created = json(path.join(sdir, '.ghost.json'))?.created;
  fs.writeFileSync(path.join(GH, GG.SCREEN_FILE), JSON.stringify({ [SG]: { created, at: 1, by: 'local' } }));
  const check = async (p) => (await sv('screen-check', { dir: sdir, ...p })).json;
  const tool = async (command) => (await sv('guard-check', { dir: sdir, tool_name: 'Bash', tool_input: { command } })).json;
  is('Use this computer on, this one off: Emitir and an unreadable script ask, and the list says it is off', ['hold', 'hold', true, false],
     [(await check(click('Emitir'))).verdict, (await tool("powershell -Command 'iex $x'")).verdict, (await listed()).computer, (await listed()).skip]);
  // `open` AND A WEB PAGE ARE ASKED ABOUT BY THE SAME CHECK: the ghost's own tool (lib/ghost-screen.mjs
  // Screen), as on a Mac, over a stand-in helper and browser, asking the route above. What it opened,
  // and whether it used the person's mouse, is counted where each would happen.
  const web = () => {
    const did = { opened: [], mouse: 0 }, mine = { handle: 9, title: 'Acme Orders', process: 'Google Chrome', pid: 9 };
    const at = () => ({ url: did.opened.at(-1), title: 'Acme Orders' });
    const helper = { close() {}, request: async (op) => {
      if (op === 'hello') return { ok: true, platform: 'mac', interactive: true, recording: true };
      if (op === 'state') return { ok: true, front: { pid: 5 }, foreground: 5 };
      if (op === 'windows') return { ok: true, foreground: 5, windows: [{ handle: 5, title: 'Notes', process: 'Notes', pid: 5 }, ...(did.opened.length ? [mine] : [])] };
      if (op === 'page') return { ok: true, window: mine, page: at() };
      if (op === 'tree') return { ok: true, window: mine, page: at(), elements: [{ depth: 0, type: 'Window', name: mine.title }, { depth: 1, type: 'Text', name: 'Your message' }, { depth: 1, type: 'Button', name: 'Enviar', runtimeId: 'r1' }] };
      if (op === 'resolve') return { ok: true, window: mine, page: at(), point: [1, 1], target: { name: 'Enviar', type: 'Button', runtimeId: 'r1', automationId: '' } };
      if (op === 'bg') return { ok: true, result: 'none', why: 'not offered' };
      if (op === 'click') did.mouse++;
      return { ok: true };
    } };
    const opener = { choose: () => ({ one: { name: 'Chrome', app: 'Google Chrome', profile: 'work', domain: '' } }), start: async (_, url) => { did.opened.push(url); return null; }, remember() {} };
    const s = new S.Screen({ helper, check, opener, apps: async (pids) => new Map(pids.map(p => [p, { id: p === 9 ? 'com.google.Chrome' : 'com.example.notes', path: '' }])), sleep: async () => {}, signedIn: () => true, locked: () => false });
    return { did, open: (url) => s.call('open', { url }), call: (tool, a) => s.call(tool, { handle: 9, ...a }), close: () => s.close() };
  };
  const PLAIN = 'https://acme.example/orders', VOIDS = 'https://acme.example/orders?do=delete&id=7';
  const heldNow = () => (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state).length;
  {
    const w = web(), h0 = heldNow();
    const a = await w.open(PLAIN), b = await w.open(VOIDS);
    is('off: open is asked about like a press: an address goes through, and one that says it deletes waits on the owner and is not opened',
       [false, true, [PLAIN], 1], [a.isError === true, b.isError === true, w.did.opened, heldNow() - h0]);
    w.close();
  }
  for (const h of (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state)) await sv('hold-answer', { slug: SG, id: h.id, answer: 'no' });
  passkey = null;
  const bare = await sv('skip', { slug: SG, on: true });
  passkey = { ok: true, purpose: 'skip ghost' };
  const self = await sv('skip', { slug: SG, on: true }, { caller });
  is('without the owner it is refused: no passkey is 428, and a ghost is 403 whatever it brings; nothing is kept', [428, 'passkey', 403, false],
     [bare.status, bare.json.needs, self.status, !!file()[SG]?.skip]);
  is('...and no paired machine may: it is not one of the verbs that cross', [true, false], [G.VERBS.includes('skip'), G.PAIR_VERBS.has('skip')]);
  const n0 = audits.length;
  const on = await sv('skip', { slug: SG, on: true });
  is('the owner turns it on with a passkey: kept in that ghost\'s Use this computer entry, listed, audited, and its CLAUDE.md says so', [200, true, true, ['ghost_skip', 'Skip permissions: on', 'passkey:skip ghost'], true],
     [on.status, file()[SG]?.skip?.at > 0, (await listed()).skip, ((r) => [r?.verb, r?.output, r?.confirmed])(audits.slice(n0).find(r => r.verb === 'ghost_skip')),
       /turned on Skip permissions/.test(fs.readFileSync(path.join(sdir, 'CLAUDE.md'), 'utf8'))]);
  const n1 = audits.length;
  const sent = await check(click('Emitir')), ran = await tool("powershell -Command 'iex $x'"), plain = await check(click('Guardar'));
  is('on: a send and an unreadable script go through, each audited as this switch\'s; what never asked is audited as before', ['allow', 'allow', 'allow',
     [['ghost_skip_ran', 'went through under Skip permissions: Click "Emitir" in "Stand-in invoices" (issues, authorizes or sends)'],
       ['ghost_skip_ran', true], ['ghost_screen_check', 'Click "Guardar" in "Stand-in invoices"']]],
     [sent.verdict, ran.verdict, plain.verdict, audits.slice(n1).map((r, i) => [r.verb, i === 1 ? /^went through under Skip permissions: /.test(r.output || '') && !/iex/.test(r.output) : r.output])]);
  {
    // Nobody answers: asked again it is the same box, still waiting, and never a yes; a No leaves it held, and a Once is one press.
    const n = audits.length, h0 = heldNow(), id = () => (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state).at(-1)?.id;
    const first = await check(click('Pagar')), again = await check(click('Pagar')), one = heldNow() - h0;
    const paid = await tool('curl -s -X POST https://shop.acme-api.example/payments -d n=1');
    await sv('hold-answer', { slug: SG, id: id(), answer: 'no' });
    await sv('hold-answer', { slug: SG, id: id(), answer: 'no' });
    const after = await check(click('Pagar'));
    await sv('hold-answer', { slug: SG, id: id(), answer: 'once' });
    const once = await check(click('Pagar')), then = await check(click('Pagar'));
    is('on: a button that pays, and a request that does, wait for the owner: unanswered they stay held, one box each; a No holds, a Once is for one press; none is said to go through',
       ['hold', 'hold', 1, 'hold', 'hold', 'allow', 'hold', 0], [first.verdict, again.verdict, one, paid.verdict, after.verdict, once.verdict, then.verdict, audits.slice(n).filter(r => /_ran$/.test(r.verb)).length]);
    await sv('hold-answer', { slug: SG, id: id(), answer: 'no' });
    fs.writeFileSync(path.join(GH, GG.BROWSER_FILE), JSON.stringify({ [SG]: { created, at: 1, by: 'local' } }));
    const own = async (name) => (await sv('browser-check', { dir: sdir, action: 'click', url: 'https://shop.acme-api.example/basket', origin: 'https://shop.acme-api.example', target: { name, role: 'button', tag: 'button', type: 'button' } })).json?.verdict;
    is('on: in the ghost\'s own browser a button that pays is held too, and one that says nothing of it is not', ['hold', 'hold', 'allow'], [await own('Pay now'), await own('Finalizar compra'), await own('Show more')]);
    await sv('hold-answer', { slug: SG, id: id(), answer: 'no' }); await sv('hold-answer', { slug: SG, id: id(), answer: 'no' });
    // An Always asked of the server all the same (a card from before, a call made by hand).
    const always = async () => { const i = id(), r = await sv('hold-answer', { slug: SG, id: i, answer: 'always' }), waits = id() === i; if (waits) await sv('hold-answer', { slug: SG, id: i, answer: 'no' }); return [r.status, /it spends money, so it is asked every time/.test(r.json.text || ''), waits]; };
    const asked = [];
    for (const ask of [() => check(click('Pagar')), () => own('Pay now'), () => tool('curl -s -X POST https://shop.acme-api.example/payments -d n=1')]) { await ask(); asked.push(await always()); }
    is('an Always for what pays is refused by the server, which says why, and it still waits: on the screen, in its own browser, a request', [...Array(3).fill([409, true, true]), 0], [...asked, (json(path.join(sdir, '.ghost.json'))?.guard?.allows || []).length]);
    // And for every name of the list, each refused with its reason, on the screen and in the browser.
    const noAlways = [];
    for (const n of ALL) for (const ask of [() => check(click(n)), () => own(n)]) { const was = id(); await ask(); const made = id() !== was, r = await always(); if (!made || r[0] !== 409 || !r[1]) noAlways.push([n, made, r]); }
    is('...and for every name on the list, on the screen and in its own browser', [], noAlways);
    // HOW FAR A CODE'S SUBMIT CAN GO: with this switch on no password and no code is filled at all, since it stands on Use this computer.
    const at = 'https://desk.acme-api.example', local = { caller, client: { local: true } };
    const saved = await sv('signin-save', { slug: SG, signin: { label: 'Desk', origin: at, password: { source: 'ghostfleet', item: 'DESK_PW' } } });
    const signin = (await sv('browser-signins', { dir: sdir }, local)).json?.signins?.[0]?.id, fills = [];
    for (const what of ['password', 'code']) { const r = await sv('browser-fill', { dir: sdir, signin, what, ticket: 'a'.repeat(32), origin: at, target: { tag: 'input', password: true, otp: true } }, local); fills.push([r.status, /Use this computer/.test(r.json?.text || '')]); }
    is('with it on, a password and a code are both refused by the server, since Use this computer is on: the only fill still good is one from the minutes before', [200, true, [409, true], [409, true]], [saved.status, typeof signin === 'string', ...fills]);
    await sv('skip', { slug: SG, on: false });      // on, Send is not asked about there at all
    await own('Send');
    is('...and one for Send on that site is kept and counts, but not for a button that pays there', [[200, false, false], 'allow', 'hold', 'hold'], [await always(), await own('Send'), await own('Pay now'), await own('Pay and send')]);
    const noToAll = async () => { for (const h of (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state)) await sv('hold-answer', { slug: SG, id: h.id, answer: 'no' }); };
    await noToAll();
    await sv('skip', { slug: SG, on: true });
    // ITS OWN BROWSER, through the server: each that goes through has this switch's row, and an answer that is no Once.
    const AT = 'https://desk.acme-api.example', n3 = audits.length;
    const ask = async (req) => (await sv('browser-check', { dir: sdir, url: `${AT}/a`, origin: AT, ...req })).json || {};
    const on = (name, more = {}) => ({ action: 'click', target: { name, role: 'button', tag: 'button', type: 'button', ...more } });
    const posts = (action) => ({ submits: true, form: { method: 'post', action } });
    const went = [];
    for (const r of [{ action: 'open', url: 'https://new.acme-api.example/', origin: 'https://new.acme-api.example', target: {} }, on('Save', posts(`${AT}/notes`)), on('Delete'), on('')]) went.push(await ask(r));
    is('on: in its own browser a new site, a submit, a delete and a control with no name go through, each with its row: what it was, and why it would have been asked',
       [Array(4).fill(['allow', 'skip', true]), ['Open new.acme-api.example (a new site)', 'Click "save" on desk.acme-api.example (sends a form)', 'Click "delete" on desk.acme-api.example (deletes something)', 'Click a button with no name on desk.acme-api.example (can\'t be checked first)']
         .map(x => ['ghost_skip_ran', `went through under Skip permissions: ${x}`])],
       [went.map(r => [r.verdict, r.by, r.each]), audits.slice(n3).map(r => [r.verb, r.output])]);
    const n5 = audits.length, done = (more) => ({ ...on('Done'), sent: { method: 'POST', url: `${AT}/api/operations`, ...more } });
    await ask(done({ money: false, unread: true }));
    const file = await ask(done({ money: 'unread' }));
    is('on: the record says that a body could not be read, and so does the question about one the browser did not give', [['ghost_skip_ran', 'went through under Skip permissions: Click "done" on desk.acme-api.example, which sends a POST to desk.acme-api.example/api/operations (sends a form, what it sends could not be read)'], 'hold', true, [true, true]],
       [[audits[n5].verb, audits[n5].output], file.verdict, /what it sends could not be read/.test(file.reason || ''), ['en', 'es'].map(l => /"ghosts\.why\.body": "[^"]+"/.test(fs.readFileSync(path.join(SRC, `web/ui/words/${l}.js`), 'utf8')))]);
    await noToAll();
    await sv('guard', { slug: SG, switches: { money: false } });
    const offMoney = (await listed()).switches?.money, n4 = audits.length;
    const pays = [];
    for (const r of [on('Pay now'), on('Continue', posts(`${AT}/checkout/pay`)), on('Confirm', posts(`${AT}/api/orders`)), { ...on('Go on'), sent: { method: 'POST', url: `${AT}/api/orders`, money: true } }]) pays.push((await ask(r)).verdict);
    is('on: what pays there is held with the Spends money switch off, and none is said to go through', [false, Array(4).fill('hold'), 0], [offMoney, pays, audits.slice(n4).filter(r => r.verb === 'ghost_skip_ran').length]);
    await sv('guard', { slug: SG, switches: { money: true } });
    await noToAll();
    fs.rmSync(path.join(GH, GG.BROWSER_FILE), { force: true });
  }
  const h = await check({ ...mouse }), pw = await tool('powershell -Command \'iex $x; vaultcmd /list\'');
  is('on: the person\'s mouse is still held for the owner, and a password still refused', ['hold', 'deny'], [h.verdict, pw.verdict]);
  {
    const w = web(), n2 = audits.length, h0 = heldNow();
    const b = await w.open(VOIDS);
    const opened = audits.slice(n2).filter(r => r.verb === 'ghost_skip_ran').length;
    await w.call('tree');
    const c = await w.call('click', { name: 'Enviar' });
    is('on: that address is opened, audited as this switch\'s; and a Send in its page that only the person\'s mouse can press still waits on the owner, who is asked for the mouse',
       [false, [VOIDS], 1, true, 0, 1, ['hands']], [b.isError === true, w.did.opened, opened, c.isError === true, w.did.mouse, heldNow() - h0,
         [...new Set((json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state).at(-1)?.acts?.flatMap(a => a.reasons) || [])]]);
    w.close();
  }
  {
    // CONFIRM IN A WINDOW WHERE MONEY IS ABOUT TO LEAVE (test/helpers/ghost-window-check.mjs has the rest), through the ghost's own tool and the route above.
    const WIFI = 'La clave del wifi es garza', sent = [], n3 = audits.length, app = { title: 'Mi Banco', process: 'acme-bank', start: { done: 0 }, press: (_, s) => { s.done++; },
      view: () => [el('h', 'Text', 'Transferir'), el('sum', 'Text', '$250.00'), el('w', 'Text', WIFI), el('b', 'Button', 'Confirm')] };
    const desk = new Desk({ wins: [{ app }], sleep: async () => {} }), s = new S.Screen({ helper: desk, check: async (q) => { sent.push(q); return check(q); }, sleep: async () => {}, apps: async (pids) => new Map(pids.map(p => [p, { id: 'example.acme.bank', path: '' }])) });
    const go = async () => (await s.call('click', { handle: 4242, name: 'Confirm' })).isError === true, a = await go(), h = (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state).at(-1);
    const always = await sv('hold-answer', { slug: SG, id: h?.id, answer: 'always' }), once = await sv('hold-answer', { slug: SG, id: h?.id, answer: 'once' }), b = await go(), done = desk.wins[0].state.done, c = await go();
    is('on: Confirm beside a sum and "Transferir" waits for the owner, who cannot say Always; a Once presses it, once', [true, ['pay'], ['$250.00'], 409, 200, false, 1, true], [a, h?.acts?.[0].reasons, h?.acts?.[0].sums, always.status, once.status, b, done, c]);
    const own = audits.slice(n3).map(r => r.output).filter(o => /Confirm/.test(o || ''));
    is('...the audit names the button, the window and the amount, each time', [true, true], [own.length >= 4, own.every(o => /"Confirm" in "Mi Banco", with \$250\.00 on it/.test(o))]);
    is('...and what else that window shows is in neither the request, the audit nor the record', [true, [false, false, false]], [/\$250\.00/.test(JSON.stringify(sent)), [JSON.stringify(sent), JSON.stringify(audits.slice(n3)), fs.readFileSync(path.join(sdir, '.ghost.json'), 'utf8')].map(x => /garza/.test(x))]);
    for (const x of (json(path.join(sdir, '.ghost.json'))?.holds || []).filter(x => !x.state && x.acts?.[0]?.window === 'Mi Banco')) await sv('hold-answer', { slug: SG, id: x.id, answer: 'no' });
    s.close();
  }
  {
    // The owner's own rule about a site, as they confirm one: it names what open shows them.
    const f = path.join(sdir, '.ghost.json'), g0 = json(f);
    fs.writeFileSync(f, JSON.stringify({ ...g0, guard: { ...g0.guard, rules: [...(g0.guard?.rules || []), rule('eeeeee', { click: 'open https://acme.example/payroll*' })] } }));
    const w = web(), a = await w.open('https://acme.example/payroll/run'), b = await w.open(PLAIN);
    is('on: the owner\'s own rule about an address still asks, and only about that one', [true, false, [PLAIN]], [a.isError === true, b.isError === true, w.did.opened]);
    w.close();
    fs.writeFileSync(f, JSON.stringify({ ...json(f), guard: g0.guard }));
  }
  await sv('computer', { slug: SG, on: true });
  const kept = !!file()[SG]?.skip;
  await sv('computer', { slug: SG, on: false });
  const gone = [file()[SG] ?? null, (await listed()).skip];
  await sv('computer', { slug: SG, on: true });
  is('it goes off with Use this computer, and is still off when that is turned on again; turning that on while it is on keeps it', [true, [null, false], false, 'hold'],
     [kept, gone, !!file()[SG]?.skip, (await check(click('Enviar'))).verdict]);
  await sv('skip', { slug: SG, on: true });
  passkey = null;
  const offBy = await sv('skip', { slug: SG, on: false }, { caller }), still = !!file()[SG]?.skip;
  const off = await sv('skip', { slug: SG, on: false });
  is('off takes no passkey, and is the owner\'s too', [403, true, 200, false], [offBy.status, still, off.status, !!file()[SG]?.skip]);

  // The three asked before a press: off is what lets more through, so off takes the passkey.
  const loosen = await sv('guard', { slug: SG, screen: { issue: false } });
  const tighten = await sv('guard', { slug: SG, screen: { issue: true } });
  const four = await sv('guard', { slug: SG, switches: { message: false } });
  const before = (await listed()).screen;
  passkey = { ok: true, purpose: 'guard ghost' };
  const byGhost = await sv('guard', { slug: SG, screen: { issue: false } }, { caller });
  const done = await sv('guard', { slug: SG, screen: { issue: false } });
  is('a switch that asks before a press: off without a passkey is 428 and changes nothing, on needs none, the four are as they were; a ghost is 403; with one it is off',
     [428, 200, 200, { issue: true, void: true, unknown: true }, 403, 200, false],
     [loosen.status, tighten.status, four.status, before, byGhost.status, done.status, (await listed()).screen?.issue]);
  const md = (x) => M.claudeMd({ name: 'Steady Heron', screen: true, ...x });
  is('a ghost is told what is asked, what pays included, and only one with the switch on is told of it', [true, false, true, true, true],
     [/a press that issues, sends, pays, deletes or voids, or one/i.test(md({ computer: true })), /Skip permissions/.test(md({ computer: true })),
       /turned on Skip permissions,\s+so a press that issues, sends, deletes or voids is not asked first, and one that pays still is/.test(md({ computer: true, skip: true })),
       /Still asked: their mouse and keyboard, anything that pays,/.test(md({ computer: true, skip: true })), /Still asked: anything that pays,/.test(md({ computer: true }))]);
  const both = md({ computer: true, skip: true, browser: true }), part = (t) => t.slice(t.indexOf('## The browser'));
  is('a ghost with a browser of its own is told that it is not asked there either, but for what pays; with the switch off it is told as before, and a block from before this is known', [true, true, false, true, false, false, true],
     [/a press that sends or deletes, on the screen or in your own\s+browser, a new site there, and a script/.test(both), /The owner turned on Skip permissions, so a new\s+site and a press that sends a form[^.]*are not asked first[^.]*\. What pays is always held/.test(part(both)),
       /Skip permissions/.test(part(md({ computer: true, browser: true }))), /may be held for the owner/.test(part(md({ computer: true, browser: true }))), ...[both, md({ computer: true, skip: true })].map(t => M.oldSkips?.(t) ?? null),
       M.oldSkips?.(`${M.BLOCK_OPEN}\nThey also turned on Skip permissions: a press on the screen that sends or deletes, and a script\n\n## The browser\n${M.BLOCK_CLOSE}`) ?? null]);
  is('a ghost that uses the screen is told that Confirm waits beside a sum, and a block from before that is known; one without the screen is not', [true, true, [false, false, false], true],
     [...[{ computer: true, skip: true }, { computer: true }].map(x => /Confirm, Continue or OK,?[^.]*shows a sum and a\s+word of money leaving/.test(md(x))), [md({ computer: true, skip: true }), md({ computer: true }), md({ screen: false })].map(t => M.oldSums?.(t) ?? null),
       M.oldSums?.(md({ computer: true }).replace('Confirm, Continue or OK', '')) ?? null]);
  // What a block said before: a session that has it is given the new one (lib/ghosts.mjs decide), and it is done once.
  const WAS = ['They also turned on Skip permissions: a press on the screen that sends or deletes, and a script\nGhostfleet cannot read, go through too. Still asked: their mouse and keyboard, anything that reaches\nthe browsers\' sign-ins, and their own rules.',
    'Still asked: a press on the screen that sends or deletes, a script Ghostfleet cannot read, anything\nthat reaches the browsers\' sign-ins, and their own rules.'];
  is('a block from before this is known by what it says, and no other is: the new ones, one with neither switch, or the owner\'s own words outside it', [true, true, false, false, false, false],
     [...WAS.map(t => M.oldPays(`${M.BLOCK_OPEN}\n${t}\n${M.BLOCK_CLOSE}`)), ...[{ computer: true, skip: true }, { computer: true }, {}].map(x => M.oldPays(md(x))), M.oldPays(`${md({ computer: true })}\n${WAS[0]}`)]);
} catch (e) {
  is('the skip check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
}
console.log(rows.join('\n'));
