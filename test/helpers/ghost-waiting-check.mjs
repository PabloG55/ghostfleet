// REQUESTS WAITING ON THE OWNER (lib/ghosts.mjs holdOrOnce, lib/ghost-guard.mjs holdsKept), on a
// throwaway ghosts home, through lib/ghosts.mjs route() as fleet-serve calls it: any number may wait,
// none goes but by its own answer, and one waiting stops nothing else. Nothing here runs a command it
// asks about, and nothing is started or sent.
//
//   node ghost-waiting-check.mjs
//
// GW_SOURCE runs another tree's code against these rows (how each was watched go red).
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.GW_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gw-')));
// Its tmux servers are killed before the folder their sockets are in goes (reap.mjs rmDir).
process.on('exit', () => rmDir(tmp));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));

const HOME = path.join(tmp, 'h'), GH = path.join(tmp, 'g');
for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDE_CONFIG_DIR') delete process.env[k];
Object.assign(process.env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off' });
fs.mkdirSync(path.join(HOME, '.config/ghostfleet'), { recursive: true });
const mod = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const G = await mod('lib/ghosts.mjs');
const M = await mod('lib/ghosts-model.mjs');
const { ghostWaits } = await mod('web/ui/ghost-waits.js');

try {
  const notes = [];
  const deps = { start: async () => ({ ok: true, text: 'ok' }), assertion: () => ({ ok: true }), passkey: () => ({ ok: true }),
                 send: async (t, slug, text) => { notes.push(text); return { ok: true, text: 'sent' }; } };
  const post = async (verb, body = {}) => (await G.route({ method: 'POST', p: `/api/ghosts/${verb}`, body, deps })).json;
  const view = async () => (await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps })).json;
  await post('setup');
  const SG = 'ghost', sdir = path.join(GH, SG), file = path.join(sdir, '.ghost.json');
  const kept = () => JSON.parse(fs.readFileSync(file, 'utf8')).holds || [];
  const waiting = () => kept().filter(h => !h.state);
  const order = (n) => ({ dir: sdir, tool_name: 'Bash', tool_input: { command: `curl -X POST http://127.0.0.1:8899/orders/${n}` } });
  const ask = (n) => post('guard-check', order(n));
  const idOf = (n) => waiting().find(h => JSON.stringify(h.acts).includes(`/orders/${n}"`))?.id;
  const answer = (id, a) => post('hold-answer', { slug: SG, id, answer: a });

  const said = [];
  for (let i = 1; i <= 41; i++) said.push(await ask(i));
  const first = kept()[0];
  is('41 requests nobody answered: each is asked, and all 41 are still there, the first one too', [41, 41, 41, true],
     [said.filter(r => r.verdict === 'hold' && r.hold).length, kept().length, new Set(waiting().map(h => h.id)).size, JSON.stringify(first.acts).includes('/orders/1"')]);
  const listed = ghostWaits(await view()).filter(w => w.kind === 'hold');
  is('...and the list the Queue and Waiting on you are drawn from has the 41', [41, true], [listed.length, listed.some(w => w.hold.id === first.id)]);
  const again = await ask(1);
  is('the same request again is the same card, not a second one, and it is told so', ['hold', first.id, 41, true],
     [again.verdict, again.hold, waiting().length, /You already asked for this, and the same box/.test(again.reason || '')]);
  is('the ghost is told which one waits and how many do, that a message is no answer to it, and that it may go on',
     [true, true, true, true, false], [/Send a POST to 127\.0\.0\.1:8899\/orders\/41/.test(said[40].reason || ''), /41 of your requests are waiting on them/.test(said[40].reason || ''),
       /another message from them is not the answer, and never a yes/.test(said[40].reason || ''), /Go on with other work that does not need it, or ask for something else/.test(said[40].reason || ''),
       /end your turn now/i.test(said[40].reason || '')]);
  is('...and one alone is not counted', false, /of your requests are waiting/.test(said[0].reason || ''));
  const md = fs.readFileSync(path.join(sdir, 'CLAUDE.md'), 'utf8').replace(/\s+/g, ' ');
  is('its CLAUDE.md says the same: only that waits, any number may, and nothing else the owner writes is a yes', [true, true, true, false],
     [/Only that waits\. Go on with other work/.test(md), /any number may wait, each until they answer its box/.test(md), /anything else the owner writes is never a yes to what is waiting/.test(md),
       /end your turn without writing anything/.test(md)]);

  // Time drops none: the oldest, a year old, still asks and still takes its answer.
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  old.holds[0].at -= 365 * 86400;
  fs.writeFileSync(file, JSON.stringify(old));
  is('a year later it is still waiting', [41, first.id], [waiting().length, (await ask(1)).hold]);

  // Answered ones are what a ghost forgets, and never one that waits.
  const ids = []; for (let i = 1; i <= 41; i++) ids.push(idOf(i));
  for (const id of ids.slice(1)) await answer(id, 'once');
  is('forty allowed once, one after another: each is kept as answered, and the one left waits', [1, 40, first.id, 40],
     [waiting().length, kept().filter(h => h.state === 'once').length, waiting()[0]?.id, notes.filter(n => /allowed it once/.test(n)).length]);
  const ran = []; for (let i = 2; i <= 41; i++) ran.push((await ask(i)).verdict);
  is('...and every one of the forty runs, once', [40, 'hold'], [ran.filter(v => v === 'allow').length, (await ask(2)).verdict]);
  await answer(idOf(2), 'no');
  const more = []; for (let i = 101; i <= 145; i++) more.push((await ask(i)).verdict);
  const all = kept();
  is('45 more: all 46 wait, and what went is the first answered, past the last forty answered', [46, 40, true, false, true],
     [waiting().length, all.filter(h => h.state).length, all.some(h => h.id === first.id && !h.state), all.some(h => h.id === ids[1]), all.some(h => h.state === 'no')]);
  for (let i = 101; i <= 145; i++) await answer(idOf(i), 'once');
  const last = []; for (let i = 101; i <= 145; i++) last.push((await ask(i)).verdict);
  is('more than forty allowed once before any runs: every yes is still there when it does', 45, last.filter(v => v === 'allow').length);
  is('a ghost asks for something else while one waits: a different thing is asked, not refused', ['hold', true],
     [(await post('guard-check', { dir: sdir, tool_name: 'Bash', tool_input: { command: 'mail -s hi heron@acme-api.example' } })).verdict, waiting().some(h => h.id === first.id)]);
  is('the words for one asked again and for the first differ, and both name it', [true, true, true],
     [M.heldReason(first, []) !== M.heldReason(first, [], { again: true }), ...[{}, { again: true }].map(o => /orders\/1 /.test(M.heldReason(first, [], o)))]);

  // AN OLD BOX, ANSWERED AFTER THE OWNER WROTE AGAIN. The server never hears of that message, so what the
  // ghost is told has to leave room for it. Its switches are kept by hand: turning Use the screen on
  // needs a machine with a screen, and what is asked here is the answer's way to the ghost.
  const created = JSON.parse(fs.readFileSync(file, 'utf8')).created;
  for (const f of ['.ghostfleet-computer.json', '.ghostfleet-screen.json']) fs.writeFileSync(path.join(GH, f), JSON.stringify({ [SG]: { created, at: 1, by: 'local' } }));
  const hands = (name) => post('screen-check', { dir: sdir, action: 'hands', window: { title: 'Stand-in invoices', process: 'notepad' }, press: { action: 'click', target: { name, type: 'Button' } } });
  const aged = async (name) => {
    const h = (await hands(name)).hold;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    j.holds.find(x => x.id === h).at -= 14 * 3600;
    fs.writeFileSync(file, JSON.stringify(j));
    notes.length = 0;
    await answer(h, 'no');
    return { state: kept().find(x => x.id === h)?.state, note: notes.join('|') };
  };
  const saved = await aged('Save');
  is('a no to the mouse, hours later: kept, and told as a no to the mouse, with the job left as the latest message has it', ['no', true, true, false],
     [saved.state, /That no is to their mouse and keyboard, not to the job/.test(saved.note), /as the owner's latest message leaves it/.test(saved.note), /do not try another way/.test(saved.note)]);
  const again2 = await hands('Save');
  is('...and the same press again asks again, as the note says it would', ['hold', true], [again2.verdict, !!again2.hold && !/You already asked/.test(again2.reason || '')]);
  const sent = await aged('Send');
  is('...while a no to the mouse for a Send, or for a button under a rule made since, refuses the thing itself', [true, true, true],
     [sent.state === 'no', /do not try another way to do the same thing/.test(sent.note), await (async () => {
       const h = (await hands('Print')).hold, j = JSON.parse(fs.readFileSync(file, 'utf8'));
       j.guard = { ...(j.guard || {}), rules: [{ id: 'aaaaaa', words: 'ask before printing', at: 1, state: 'on', rule: { click: 'print*' } }] };
       fs.writeFileSync(file, JSON.stringify(j));
       notes.length = 0;
       await answer(h, 'no');
       return /do not try another way to do the same thing/.test(notes.join('|'));
     })()]);
} catch (e) {
  is('the waiting check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
}
console.log(rows.join('\n'));
