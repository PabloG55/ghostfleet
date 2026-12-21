// test/helpers/pr-watch-check.mjs — "tell me when PR N is merged / green / closed" (lib/pr-watch.mjs,
// bin/fleet-serve.mjs pushPayload). Rows: name<US>want<US>got.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const W = await import(pathToFileURL(path.join(root, 'lib/pr-watch.mjs')));
const S = await import(pathToFileURL(path.join(root, 'bin/fleet-serve.mjs')));
const row = (name, want, got) => console.log(`${name}\x1f${want}\x1f${got}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-watch-'));
const f = path.join(tmp, 'watches.json');

// ── the store ────────────────────────────────────────────────────────────────
const a = W.add({ repo: 'acme/acme-api', pr: 412, when: 'merged', inbox: path.join(tmp, 'cf-acme-api.inbox') }, f);
const b = W.add({ repo: 'acme/acme-api', pr: 412, when: 'merged', project: 'acme-api' }, f);
row('asking twice for the same PR and the same event is one watch', '1', String(W.read(f).length));
row('...and the second ask is told so', 'true', String(!!b.existed && b.id === a.id));
W.add({ repo: 'acme/acme-api', pr: 412, when: 'green' }, f);
W.add({ repo: 'acme/billing-svc', pr: 31, when: 'closed' }, f);
row('another event on the same PR is its own watch', '3', String(W.read(f).length));
// A restart is a new reader of the same file.
row('a watch is on disk, so a new process reads the same three', '412:merged,412:green,31:closed', W.read(f).map(w => `${w.pr}:${w.when}`).join(','));
let refused = '';
for (const bad of [{ repo: 'acme', pr: 1, when: 'merged' }, { repo: 'acme/acme-api', pr: 0, when: 'merged' }, { repo: 'acme/acme-api', pr: 4, when: 'reviewed' }, { repo: 'acme/a b', pr: 4, when: 'merged' }])
  try { W.add(bad, f); } catch { refused += 'x'; }
row('a repo that is not owner/name, a PR that is not a number, an event not in the list: refused', 'xxxx', refused);
row('...and none of them was written', '3', String(W.read(f).length));

// ── one call for every watch ─────────────────────────────────────────────────
const q = W.query(W.read(f));
row('two watches on one PR are asked about once', '2', String(q.keys.length));
row('...in one request, an alias each', '2', String((q.text.match(/\bp\d+: repository\(/g) || []).length));

// ── what fires ───────────────────────────────────────────────────────────────
const pr = (state, roll = null, merged = state === 'MERGED') => ({ state, merged, commits: { nodes: [{ commit: { statusCheckRollup: roll && { state: roll } } }] } });
const O = (when, p) => String(W.outcome(when, p));
row('merged: open is not yet',                    'null',   O('merged', pr('OPEN', 'SUCCESS')));
row('merged: fires on the merge',                 'merged', O('merged', pr('MERGED')));
row('merged: and on a close without one',         'closed', O('merged', pr('CLOSED')));
row('closed: fires on a merge too (no longer open)', 'merged', O('closed', pr('MERGED')));
row('green: pending is not yet',                  'null',   O('green', pr('OPEN', 'PENDING')));
row('green: no checks yet is not yet',            'null',   O('green', pr('OPEN')));
row('green: fires on success',                    'green',  O('green', pr('OPEN', 'SUCCESS')));
row('green: and on failure, said as red',         'red',    O('green', pr('OPEN', 'FAILURE')));
row('a PR GitHub could not find is not an answer', 'null',  O('merged', null));

// ── a pass ───────────────────────────────────────────────────────────────────
let calls = 0, answer = null;
const gh = async (text) => { calls++; if (answer instanceof Error) throw answer; return JSON.stringify(answer(text)); };
// Answered the way GitHub answers: by repository and number, whatever alias the query gave it.
const data = (byKey) => (text) => ({ data: Object.fromEntries([...text.matchAll(/(p\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ pullRequest\(number: (\d+)\)/g)]
  .map(([, alias, o, n, num]) => { const p = byKey[`${o}/${n}#${num}`]; return [alias, p ? { pullRequest: p } : null]; })) });
answer = data({ 'acme/acme-api#412': pr('OPEN', 'PENDING'), 'acme/billing-svc#31': pr('OPEN') });
let fired = await W.tick({ f, gh, now: 1000 });
row('all open: nothing fires', '0', String(fired.length));
row('...from one gh call', '1', String(calls));
row('...and every watch stays', '3', String(W.read(f).length));
answer = new Error('gh: HTTP 502');
fired = await W.tick({ f, gh, now: 1060 });
row('gh failing fires nothing and removes nothing', '0/3', `${fired.length}/${W.read(f).length}`);
answer = data({ 'acme/acme-api#412': pr('MERGED') });
fired = await W.tick({ f, gh, now: 1120 });
row('merged: both watches on that PR fire, from one call', 'merged:merged,green:merged', fired.map(x => `${x.watch.when}:${x.outcome}`).join(','));
row('...and leave the file, the other one kept', '31:closed', W.read(f).map(w => `${w.pr}:${w.when}`).join(','));
const inbox = fs.readFileSync(path.join(tmp, 'cf-acme-api.inbox'), 'utf8');
row('the watch that named an inbox writes one line there', '1000+120\twatch\tpr\tPR #412 merged · acme/acme-api', inbox.trim().replace(/^1120/, '1000+120'));
fired = await W.tick({ f, gh, now: 1180 });
row('the next pass does not fire it again', '0', String(fired.length));
W.remove(W.read(f).map(w => w.id), f);
calls = 0;
await W.tick({ f, gh, now: 1240 });
row('no watch: no gh at all', '0', String(calls));

// ── where its line goes ──────────────────────────────────────────────────────
const fd = path.join(tmp, 'fleet'); fs.mkdirSync(fd);
fs.writeFileSync(path.join(fd, 'cf-acme-api.w1.parent'), 'sub-1\n');
row('inbox from the lead: its own', path.join(fd, 'cf-acme-api.inbox'), W.inboxFor({ dir: fd, sock: 'cf-acme-api', slot: 'master' }));
row('inbox from a worker: the lead it reports to', path.join(fd, 'cf-acme-api.sub-1.inbox'), W.inboxFor({ dir: fd, sock: 'cf-acme-api', slot: 'w1' }));
row('inbox from a worker with no parent: the master', path.join(fd, 'cf-acme-api.inbox'), W.inboxFor({ dir: fd, sock: 'cf-acme-api', slot: 'w2' }));

// ── what reaches the lock screen ─────────────────────────────────────────────
const ev = { kind: 'watch', project: 'acme-api', session: '', pr: 412, when: 'merged', outcome: 'merged', repo: 'acme/acme-api' };
const strip = (p) => JSON.stringify({ ...p, at: 0 });
row('the payload: the number, the event and what it came to, the project', '{"v":1,"kind":"watch","n":1,"at":0,"watch":{"pr":412,"when":"merged","outcome":"merged","project":"acme-api"}}', strip(S.pushPayload([ev], 'named')));
row('...anonymous: no project', '{"v":1,"kind":"watch","n":1,"at":0,"watch":{"pr":412,"when":"merged","outcome":"merged"}}', strip(S.pushPayload([ev], 'anonymous')));
row('...an outcome off the list does not ride through', 'merged', S.pushPayload([{ ...ev, outcome: '<b>pwned</b>' }], 'named').watch.outcome);
row('...and the repository is nowhere in it', 'no', /acme\/acme-api/.test(JSON.stringify(S.pushPayload([ev], 'named'))) ? 'yes' : 'no');

fs.rmSync(tmp, { recursive: true, force: true });
