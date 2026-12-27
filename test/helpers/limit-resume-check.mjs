// test/helpers/limit-resume-check.mjs — a worker stopped on a usage limit is sent `continue` once
// its reset has passed (lib/limit-resume.mjs), and an expired login is one push per profile
// (bin/fleet-serve.mjs loginEventsFrom). Rows: name<US>want<US>got.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const L = await import(pathToFileURL(path.join(root, 'lib/limit-resume.mjs')));
const S = await import(pathToFileURL(path.join(root, 'bin/fleet-serve.mjs')));
const row = (name, want, got) => console.log(`${name}\x1f${want}\x1f${got}`);
const FX = path.join(root, 'test/fixtures');
const fx = (f) => fs.readFileSync(path.join(FX, f), 'utf8');

// 22:00 in New York on the day the captures' "resets 10:20pm (America/New_York)" falls: the limit
// was said twenty minutes before its reset.
const SAID = Date.UTC(2026, 11, 20, 3, 0) / 1000;            // 2026-12-19 22:00 EST
const RESET = Date.UTC(2026, 11, 20, 3, 20) / 1000;          // 2026-12-19 22:20 EST

// ── the detector, both directions, over every capture there is ─────────────
// MENUS: 2.1.354 with its own menu open where the composer was. Three widths, a plan with one answer more, and
// a 5-hour limit, 66 s past its reset.
const MENUS = { 'claude-limit-menu.txt': '7d', 'claude-limit-menu-60col.txt': '7d', 'claude-limit-menu-30col.txt': '7d', 'claude-limit-menu-credits.txt': '7d', 'claude-limit-menu-past-reset.txt': '5h' };
const LIMITS = { ...MENUS, 'claude-limit-hit.txt': '5h', 'claude-limit-hit-30col.txt': '5h', 'claude-limit-weekly.txt': '7d', 'claude-limit-weekly-30col.txt': '7d',
  // 2.1.354's name for the same window. Before it was known here the stop was seen and its limit was not named.
  'claude-limit-5-hour-stopped-120col.txt': '5h', 'claude-limit-5-hour-stopped-30col.txt': '5h' };
for (const [f, lim] of Object.entries(LIMITS)) {
  const r = L.limitStop(fx(f), SAID);
  row(`stopped on a limit: ${f}`, lim, r ? r.limit : 'none');
}
row('...the session limit resets at the time it says, read from when it was said', String(RESET), String((L.limitStop(fx('claude-limit-hit-30col.txt'), SAID) || {}).resets));
row('...and the same at full width, where the gap after ⎿ is a no-break space', String(RESET), String((L.limitStop(fx('claude-limit-hit.txt'), SAID) || {}).resets));
let others = 0, loud = [];
for (const f of fs.readdirSync(FX).filter(f => f.endsWith('.txt') && !(f in LIMITS))) {
  others++;
  if (L.limitStop(fx(f), SAID)) loud.push(f);
}
row('silent on every other capture (idle, working, dialogs, sign-ins, quoting, other agents)', 'none', loud.join(',') || 'none');
row('...and there are enough of them to mean something', 'yes', others >= 150 ? 'yes' : `only ${others}`);
row('...among them one where Claude has set itself to continue: no second one beside it', 'none', ['claude-limit-continues-itself.txt', 'claude-limit-menu-by-hand.txt'].map(f => (L.limitStop(fx(f), SAID) ? 'matched' : '')).join('') || 'none');
row('...the one that QUOTES the sentence among them', 'none', L.limitStop(fx('claude-idle-quoting-limit.txt'), SAID) ? 'matched' : 'none');
row('...and the one that quotes it in its new words', 'none', L.limitStop(fx('claude-idle-quoting-5-hour-limit.txt'), SAID) ? 'matched' : 'none');
// Claude's default since 2.1.354: it goes on by itself at the reset, and says so under the limit. A `continue` from here would be a second one.
row('...and the one that Claude itself continues at the reset', 'none', L.limitStop(fx('claude-limit-5-hour-120col.txt'), SAID) ? 'matched' : 'none');
row('...and the expired login (it needs a person at /login, not a clock)', 'none', L.limitStop(fx('claude-account-time-limit-synthetic.txt'), SAID) ? 'matched' : 'none');

// Built from the real capture, one change each, so each says what that change alone does.
const real = fx('claude-limit-hit-30col.txt');
const lines = real.split('\n');
const comp = lines.findIndex(l => /^❯/.test(l));
const withLines = (at, add) => [...lines.slice(0, at), ...add, ...lines.slice(at)].join('\n');
row('a limit from an EARLIER turn, with a later turn under it, is not this stop', 'none',
  L.limitStop(withLines(comp - 1, ['❯ continue', '', '⏺ Picked it back up; the', '  tests pass now.', '']), SAID) ? 'matched' : 'none');
row('text typed into the composer is the owner\'s, so nothing is sent over it', 'none',
  L.limitStop(real.replace(/^❯ *$/m, '❯ wait, first check the logs'), SAID) ? 'matched' : 'none');
row('a working spinner in place of the finished-turn line', 'none',
  L.limitStop(real.replace(/^✻ Sautéed for 11m 4s · 1 shell$/m, '✻ Flowing… (12s · esc to'), SAID) ? 'matched' : 'none');
row('a limit nested deeper (inside a tool\'s own output) is a quote', 'none',
  L.limitStop(real.replace(/^ {2}⎿ {2}You/m, '    ⎿  You'), SAID) ? 'matched' : 'none');
row('words of the agent\'s own after the limit line make it not the last word', 'none',
  L.limitStop(real.replace(/^( {5}usage limit\.)$/m, '$1\n  That was the old one.'), SAID) ? 'matched' : 'none');

// ── what to do about one session ─────────────────────────────────────────────
const base = { slot: 'api-fix', rec: { status: 'need-you', ts: SAID }, pane: real, parked: '', sched: 0, seen: 0, sent: () => false, room: { ok: true } };
const act = (over) => { const d = L.decide({ ...base, ...over }); return d.act; };
row('before the reset: wait',                         'wait', act({ now: RESET - 60 }));
row('after the reset: send',                          'send', act({ now: RESET + 60 }));
row('...but not twice for the same limit',            'skip', act({ now: RESET + 60, sent: (r) => r === RESET }));
row('...and a NEW limit after it is news again',      'send', act({ now: RESET + 60, sent: (r) => r === RESET - 18000 }));
row('a parked worker is the governor\'s (or the owner\'s)', 'skip', act({ now: RESET + 60, parked: 'governor-accounts' }));
row('a working session is left alone',                'skip', act({ now: RESET + 60, rec: { status: 'working', ts: SAID } }));
row('the lead is the owner\'s conversation',          'skip', act({ now: RESET + 60, slot: 'master' }));
row('a message the owner scheduled wins',             'skip', act({ now: RESET + 60, sched: RESET + 600 }));
row('...one that already fired does not',             'send', act({ now: RESET + 60, sched: RESET - 600 }));
row('no room on the account yet: wait',               'wait', act({ now: RESET + 60, room: { ok: false, why: 'account b has no room yet' } }));
// The reset is a bare clock time: read against THIS tick, 25 minutes past it, it is tomorrow's.
row('a bare reset is read from when it was SAID (the record)', 'send', act({ now: RESET + 1500, rec: { status: 'ready', ts: SAID } }));
row('...or from the first tick that saw it',          'send', act({ now: RESET + 1500, rec: { status: 'ready' }, seen: SAID }));
row('...not from now, which puts it a day out',       'wait', act({ now: RESET + 1500, rec: { status: 'ready' }, seen: 0 }));
row('a limit whose reset cannot be read is not guessed at', 'skip',
  L.decide({ ...base, pane: real.replace(/ · resets 10:20pm/, '').replace(/ {5}\(America\/New_York\)\n/, ''), now: RESET + 60 }).act);

// ── one pass over a fleet dir, on disk ───────────────────────────────────────
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-resume-'));
const rec = (slot, status = 'ready') => fs.writeFileSync(path.join(dir, `id-${slot}.json`), JSON.stringify({ session_id: `id-${slot}`, sock: 'cf-acme-api', slot, status, ts: SAID }));
['api-fix', 'docs-pass', 'master'].forEach(s => rec(s));
const panes = { 'api-fix': real, 'docs-pass': fx('claude-idle-quoting-limit.txt'), master: real };
const sent = [];
const run = (now, extra = {}) => L.tick({ dir, now, capture: (_, slot) => panes[slot], send: (sock, slot) => { sent.push(`${sock}/${slot}`); return true; }, room: { ok: true }, ...extra });
run(RESET - 600);
row('tick before the reset sends nothing', '', sent.join(','));
row('...and keeps when the limit was first seen', 'yes', fs.existsSync(path.join(dir, 'cf-acme-api.api-fix.limit.seen')) ? 'yes' : 'no');
run(RESET + 120);
row('tick after it sends to the stopped worker only', 'cf-acme-api/api-fix', sent.join(','));
row('...and says so in the lead\'s inbox', 'yes', /\tapi-fix\tresumed\tresumed after its session limit reset/.test(fs.readFileSync(path.join(dir, 'cf-acme-api.inbox'), 'utf8')) ? 'yes' : 'no');
run(RESET + 240); run(RESET + 360);
row('the next ticks do not send it again', '1', String(sent.length));
// A second runner that read the disk before this one claimed. The room is asked after "was it sent"
// has been read and before the claim, so the other runner claims exactly in that gap.
fs.rmSync(path.join(dir, `cf-acme-api.api-fix.limit.resumed.${RESET}`));
const claimFile = path.join(dir, `cf-acme-api.api-fix.limit.resumed.${RESET}`);
const raced = { get ok() { try { fs.writeFileSync(claimFile, 'other\n', { flag: 'wx' }); } catch {} return true; } };
const out = run(RESET + 400, { room: raced });
row('two runners on one limit: the claim is exclusive', '1', String(sent.length));
row('...and the loser says why', 'yes', out.some(l => /another runner/.test(l)) ? 'yes' : 'no');
// A MESSAGE SCHEDULED FROM THE GRID is the one that goes, and `continue` does not go beside it. The marker is
// written by the grid's own function, for the two had two names for one file and each was right about its own:
// the rule above held in the table and never on disk.
fs.rmSync(claimFile);
const grid = fs.readFileSync(path.join(root, 'bin/fleet-grid.mjs'), 'utf8');
const lifted = grid.slice(grid.indexOf('function schedMarker('), grid.indexOf('// ── text helpers')).replace('fileURLToPath(import.meta.url)', '"/x/y"');
const M = await import(pathToFileURL(path.join(root, 'lib/sched-marker.mjs'))).catch(() => ({}));
const G = new Function('fs', 'path', 'spawn', 'FLEET_DIR', 'SOCK', 'parseWhen', 'schedFile', 'readSchedFile', `${lifted}; return { schedule, schedMarker };`)(
  fs, path, () => ({ pid: process.pid, unref() {} }), dir, 'cf-acme-api', Number, M.schedFile, M.readSched);
sent.length = 0; G.schedule('api-fix', RESET + 900, 'and run the suite');
run(RESET + 420);
row('at its limit with a message scheduled from the grid: no `continue` beside it', '', sent.join(','));
const mark = G.schedMarker('api-fix'), held = JSON.parse(fs.readFileSync(mark, 'utf8'));
fs.writeFileSync(mark, JSON.stringify({ ...held, at: RESET + 60, held: true })); run(RESET + 440);
row('...nor beside one past its time that waits behind a question', '', sent.join(','));
fs.writeFileSync(mark, JSON.stringify({ ...held, at: RESET + 60 })); run(RESET + 460);
row('...and one that has gone out holds nothing back', 'cf-acme-api/api-fix', sent.join(','));
fs.rmSync(mark);
// CLAUDE'S OWN MENU stands over the composer. It is put away, the composer read again, and only an empty one is sent to.
const weekly = 'claude-limit-menu.txt', WSAID = Date.UTC(2026, 11, 27, 11, 15) / 1000, WRESET = Date.UTC(2026, 11, 30, 11, 15) / 1000;
const boxed = (words) => `  ⎿  You've hit your weekly limit · resets Dec 30 at 6:15am (America/New_York)\n\n${'─'.repeat(60)}\n❯ ${words}\n${'─'.repeat(60)}\n  ? for shortcuts`;
const atMenu = (now, behind) => { sent.length = 0; let closed = 0; fs.rmSync(path.join(dir, `cf-acme-api.api-fix.limit.resumed.${WRESET}`), { force: true });
  panes['api-fix'] = fx(weekly); const said = run(now, { clear: () => { closed++; panes['api-fix'] = behind; } }); return [closed, sent.join(','), said.filter(l => /api-fix/.test(l)).join('').replace(/^[^:]*: /, '').replace(/ — .*/, '')].join(' / '); };
fs.writeFileSync(path.join(dir, 'id-api-fix.json'), JSON.stringify({ session_id: 'id-api-fix', sock: 'cf-acme-api', slot: 'api-fix', status: 'ready', ts: WSAID }));
row('at its menu before the reset: no key and no word', '0 /  / wait', atMenu(WRESET - 600, boxed('')));
row('...after it the menu is put away and it is sent `continue`', '1 / cf-acme-api/api-fix / sent "continue"', atMenu(WRESET + 60, boxed('')));
row('...but not over words the owner left in the box behind the menu', '1 /  / skip', atMenu(WRESET + 60, boxed('wait, first check')));
row('...nor where the menu stays', '1 /  / skip', atMenu(WRESET + 60, fx(weekly)));
panes['api-fix'] = fx('claude-idle-quoting-limit.txt');
run(RESET + 500);
row('a pane that no longer shows the limit drops the episode', 'none',
  fs.readdirSync(dir).filter(n => n.startsWith('cf-acme-api.api-fix.limit.')).join(',') || 'none');
fs.rmSync(dir, { recursive: true, force: true });

// ── an expired login: one push per profile ───────────────────────────────────
const item = (session, profile, sock = 'cf-acme-api') => ({ kind: 'account', status: 'needs-login', server: 'Claude account', project: 'acme-api', sock, session, profile, expires: 0 });
const seen = new Set();
const three = [item('api-fix', 'work'), item('docs-pass', 'work'), item('api-2', 'work')];
row('three sessions of one profile signed out: one push', '1', String(S.loginEventsFrom(three, seen).length));
row('...and none on the next scan', '0', String(S.loginEventsFrom(three, seen).length));
row('another profile is its own push', '1', String(S.loginEventsFrom([...three, item('w1', 'personal', 'cf-toolbox')], seen).length));
row('a paired machine\'s profile of the same name is its own', '1', String(S.loginEventsFrom([...three, item('w1', 'personal', 'cf-toolbox'), item('w1', 'work', 'vm/cf-acme-api')], seen).length));
S.loginEventsFrom([], seen);
row('signed in again, then out again: news again', '1', String(S.loginEventsFrom(three, seen).length));
row('a session a ghost already said is left to the ghost', '0', String(S.loginEventsFrom([item('api-fix', 'other')], new Set(), new Set(['cf-acme-api/account:api-fix'])).length));
