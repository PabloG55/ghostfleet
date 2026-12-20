// test/helpers/since-check.mjs — SINCE YOU LEFT as a table: the return rule, the presence file,
// the card, and the daemon's push decision, each with its other side.
//
//     node test/helpers/since-check.mjs [root]     one "name <US> want <US> got" row each
//
// Both directions on purpose. A return rule that always says "back" passes every row about a
// card appearing, and one that never does passes every row about it staying away; a card that
// dropped the window passes every "it is there" row. The live half (a real daemon, a fake push
// service, the route) is the bash group beside this one.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'since-check.'));
process.env.HOME = path.join(T, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
const S = await import(pathToFileURL(path.join(ROOT, 'lib', 'since-you-left.mjs')).href);
const { sinceStep } = await import(pathToFileURL(path.join(ROOT, 'bin', 'fleet-serve.mjs')).href);

const now = 1_800_000_000, away = 1800;
// ── the return rule ──
is('nothing ever typed: no card',            false, S.returnStep({ last: 0, now, away }).back);
is('typed 31 minutes ago: a return',          { back: true, since: now - 1860 }, S.returnStep({ last: now - 1860, now, away }));
is('typed 29 minutes ago: not one',           false, S.returnStep({ last: now - 1740, now, away }).back);
is('exactly the threshold counts as away',    true,  S.returnStep({ last: now - away, now, away }).back);

// ── the presence file: once per absence, per surface ──
const env = { ...process.env, FLEET_PRESENCE_FILE: path.join(T, 'presence.json'), CLAUDE_FLEET_AWAY: String(away) };
fs.writeFileSync(env.FLEET_PRESENCE_FILE, JSON.stringify({ web: { typed: now - 7200 }, grid: { typed: now - 7200 } }));
const r1 = S.checkReturn('web', { now, env });
is('the web after two hours: a return since the last keystroke', { back: true, since: now - 7200 }, r1);
is('...and asked again in the same absence, no second card',      false, S.checkReturn('web', { now: now + 5, env }).back);
is('...while the grid, a surface of its own, still gets one',     true,  S.checkReturn('grid', { now: now + 5, env }).back);
fs.writeFileSync(env.FLEET_PRESENCE_FILE, JSON.stringify({ grid: { typed: now - 7200 } }));
is('a keystroke into a fleet pane a minute ago is the grid present', false, S.checkReturn('grid', { now, extra: now - 60, env }).back);
is('...and one two hours ago is not',                              true,  S.checkReturn('grid', { now, extra: now - 7000, env }).back);
fs.writeFileSync(env.FLEET_PRESENCE_FILE, '{}');
S.markTyped('web', now, env); S.markTyped('web', now + 5, env);
is('a keystroke is stamped, and one 5s later is throttled',        now,      S.readPresence(env).web.typed);
S.markTyped('web', now + 11, env);
is('...one 11s later is not',                                      now + 11, S.readPresence(env).web.typed);
is('an unknown surface writes nothing',                            null,     S.markTyped('fax', now, env));
is('a corrupt file reads as empty, not as a crash',                {},       (fs.writeFileSync(env.FLEET_PRESENCE_FILE, '{nope'), S.readPresence(env)));

// ── the owner's idle, across surfaces and tmux ──
is('never seen anywhere: infinitely idle',  Infinity, S.ownerIdle({ p: {}, now }));
is('the newest surface wins',               100,      S.ownerIdle({ p: { web: { typed: now - 100 }, grid: { typed: now - 5000 } }, now }));
is('...and tmux beats both when newer',     10,       S.ownerIdle({ p: { web: { typed: now - 100 } }, tmux: now - 10, now }));
is('a LOOK is not typing: a card shown is not presence', 5000, S.ownerIdle({ p: { grid: { typed: now - 5000, looked: now - 1 } }, now }));
is('client_activity: the newest of the tab-separated rows', 1700000500, S.parseClientActivity('123\t1700000000\n456\t1700000500\n'));
is('...and a vis-escaped row (tmux 3.5 and older) reads as nothing, not as a number', 0, S.parseClientActivity('123\\0111700000000\n'));

// ── the card ──
const since = now - 7200;
const digest = { projects: [
  { name: 'acme-api', sessions: [
      { name: 'rate-limit', status: 'need-you', detail: 'Bash(npm publish --dry-run)' },
      { name: 'cache-keys', status: 'need-you', detail: "You've hit your session limit" },
      { name: 'docs-pass', status: 'lost' },
      { name: 'api-fix', status: 'idle' }],
    events: [
      { event: 'done', session: 'api-fix', ts: since - 60, detail: 'before the absence' },
      { event: 'done', session: 'api-fix', ts: since + 60, detail: 'opened PR #12' },
      { event: 'done', session: 'api-fix', ts: since + 600, detail: 'PR #12 green' },
      { event: 'done', session: 'scratch', ts: since + 300, detail: 'notes written' },
      { event: 'undelivered', session: 'master', ts: since + 100 }] }] };
const card = S.buildCard({ since, now, digest,
  waiting: [{ project: 'toolbox', id: '3', text: 'Ship before the release?', state: 'question' }],
  holds: [{ repo: 'acme/billing-svc', pr: 31, words: 'check the invoices' }],
  merges: [{ t: since + 900, project: 'acme-api', repo: 'acme/acme-api', number: 12, branch: 'api-fix' },
           { t: since + 800, project: 'acme-api', repo: 'acme/acme-api', number: 12, branch: 'api-fix' },
           { t: since - 10, project: 'acme-api', repo: 'acme/acme-api', number: 9, branch: 'old' }] });
is('the order: waits on you, blocked, merged, finished',
   ['waiting', 'waiting', 'waiting', 'blocked', 'blocked', 'blocked', 'merged', 'finished'], card.lines.map(l => l.kind));
is('the counts, with one line past the cap of 8', { counts: { waiting: 3, blocked: 3, merged: 1, finished: 2 }, waits: 3, more: 1 },
   { counts: card.counts, waits: card.waits, more: card.more });
const all = S.buildCard({ since, now, digest, max: 99,
  merges: [{ t: since + 900, project: 'acme-api', repo: 'acme/acme-api', number: 12 }, { t: since - 10, project: 'acme-api', repo: 'acme/acme-api', number: 9 }] });
const fin = all.lines.filter(l => l.kind === 'finished');
is('finished: the newest DONE per session in the window, newest first',
   ['acme-api/api-fix finished: PR #12 green', 'acme-api/scratch finished: notes written'], fin.map(l => l.text));
is('...and a DONE from before the absence is not in it', 0, all.lines.filter(l => /before the absence/.test(l.text)).length);
is('a merge before the absence is not in it, and one PR merged twice is one line', ['acme/acme-api#12'],
   all.lines.filter(l => l.kind === 'merged').map(l => `${l.repo}#${l.pr}`));
is('a usage limit is blocked, not waiting on the owner', 'blocked', all.lines.find(l => l.session === 'cache-keys')?.kind);
is('a permission prompt waits on the owner, and links to its chat', ['waiting', '#/p/acme-api/s/rate-limit'],
   (l => [l?.kind, l?.href])(all.lines.find(l => l.session === 'rate-limit')));
is('a ledger item links to the waiting list',      '#/queue', card.lines[0].href);
is('a held PR links to the PR',                    'https://github.com/acme/billing-svc/pull/31', card.lines[1].href);
is('a nothing-happened absence still says so',     'Since you left (2h ago): nothing happened', S.buildCard({ since, now }).head);
is('the text form marks each kind',                ['!', '×', '⇡', '✓'],
   [...new Set(S.renderText(all).split('\n').slice(1).map(l => l.trim()[0]).filter(Boolean))].filter(c => c !== '…'));

// ── the daemon's push decision (fleet-serve sinceStep) ──
const st = (o) => sinceStep({ idle: 7200, away, waits: 2, pushed: 0, now, readAt: 0, quiet: 30, ...o });
is('away, something waits, never told: send',       true,          st({}).send);
is('...present (idle under the threshold): not',   'here',         st({ idle: 60 }).why);
is('...never seen at all: not',                    'here',         st({ idle: Infinity }).why);
is('...nothing waits: not',                        'nothing waits', st({ waits: 0 }).why);
is('...told already in THIS absence: not again',   'told',         st({ pushed: now - 3600 }).why);
is('...told in the LAST absence: this one is news', true,          st({ pushed: now - 9000 }).send);
is('...the phone has the app open: no push, but the absence counts as told', { send: false, mark: true, why: 'looking' },
   st({ readAt: now - 5 }));
is('...an app last open before the absence began is not looking', true, st({ readAt: now - 9000 }).send);

fs.rmSync(T, { recursive: true, force: true });
console.log(rows.join('\n'));
