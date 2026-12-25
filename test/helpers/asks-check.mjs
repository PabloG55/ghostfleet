// test/helpers/asks-check.mjs — THE PERMISSION DIALOGS ON THE PHONE as a table: which panes are an
// ask, which are read, one push per dialog, what the push may carry, who it reaches, and that no
// session's tools can reach the list or the answer.
//
//     node test/helpers/asks-check.mjs [root]     one "name <US> want <US> got" row each
//
// Both directions on purpose. A reader that calls every need-you an ask passes every "the dialog is
// listed" row, and one that lists nothing passes every "this is not one" row; a debounce that never
// fires passes "no second push", and one that always fires passes "a new dialog rings". The live half
// (a real daemon, a real tmux pane, the answer and the stale tap) is the bash group beside this one.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const fx = (f) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', f), 'utf8');

const PA = await import(pathToFileURL(path.join(ROOT, 'lib', 'permission-asks.mjs')).href);
const { promptSummary } = await import(pathToFileURL(path.join(ROOT, 'lib', 'permission-dialog.mjs')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'bin', 'fleet-serve.mjs')).href);

// ── which panes are an ask ──
const ask = (f) => !!PA.askOf(promptSummary(fx(f)));
is('a Bash permission dialog is an ask',                      true,  ask('claude-permission-bash.txt'));
is('...and the same dialog at 56 columns',                    true,  ask('claude-permission-bash-56col.txt'));
is('...and the dashed 2.1.295 shape at 30 columns',           true,  ask('claude-permission-dashed-30col.txt'));
is('an MCP sign-in is not: no key may answer it from here',   false, ask('claude-permission-mcp-signin.txt'));
is('a question picker is not: it is the lead\'s to answer',   false, ask('claude-question-multi.txt'));
is('a usage-limit notice is not',                             false, ask('claude-limit-hit.txt'));
is('an idle session is not',                                  false, ask('claude-idle.txt'));
is('a codex update prompt is not',                            false, ask('codex-update.txt'));
is('the ask carries the fingerprint fleet-answer compares',   promptSummary(fx('claude-permission-bash.txt')).fingerprint,
   PA.askOf(promptSummary(fx('claude-permission-bash.txt'))).fingerprint);

// ── the tool, as a word from an enum ──
is('Bash command -> command',  'command', PA.toolKind('Bash command'));
is('Edit file -> edit',        'edit',    PA.toolKind('Edit file'));
is('Create file -> edit',      'edit',    PA.toolKind('Create file'));
is('Fetch -> fetch',           'fetch',   PA.toolKind('Fetch'));
is('an MCP tool -> mcp',       'mcp',     PA.toolKind('acme-db - query (MCP)'));
is('anything else -> tool',    'tool',    PA.toolKind('Something new'));

// ── which panes are read, and how often ──
const panes = new Map([['cf-acme-api/d1', fx('claude-permission-bash.txt')], ['cf-acme-api/d2', fx('claude-limit-hit.txt')],
                       ['cf-acme-api/d3', fx('claude-permission-bash.txt')], ['cf-toolbox/d4', fx('claude-permission-bash.txt')]]);
const calls = [];
const capture = async (sock, slot) => { calls.push(`${sock}/${slot}`); return panes.get(`${sock}/${slot}`) ?? null; };
const projectOf = new Map([['cf-acme-api', 'acme-api']]);     // toolbox is not shown to this caller
const cache = new Map();
const scan = [{ sock: 'cf-acme-api', slot: 'd1', status: 'need-you', ts: 100 }, { sock: 'cf-acme-api', slot: 'd2', status: 'need-you', ts: 100 },
              { sock: 'cf-acme-api', slot: 'd3', status: 'working', ts: 100 }, { sock: 'cf-toolbox', slot: 'd4', status: 'need-you', ts: 100 }];
let got = await PA.collectAsks(scan, { projectOf, capture, cache, now: 1000 });
is('a need-you showing a dialog is listed, nothing else',     ['acme-api/d1'], got.map(a => `${a.project}/${a.session}`));
is('...a working session\'s pane is never captured',          false, calls.includes('cf-acme-api/d3'));
is('...nor one in a project this caller is not shown',        false, calls.includes('cf-toolbox/d4'));
is('...and the dialog is carried whole, its command included', true, /git log --oneline -1/.test(got[0].prompt.command));
calls.length = 0;
got = await PA.collectAsks(scan, { projectOf, capture, cache, now: 1005 });
is('the next scan, same record, inside the reread: no capture', 0, calls.length);
is('...and the ask is still listed, from the cache',           1, got.length);
got = await PA.collectAsks(scan.map(r => (r.slot === 'd1' ? { ...r, ts: 101 } : r)), { projectOf, capture, cache, now: 1006 });
is('a record that changed is read again',                      true, calls.includes('cf-acme-api/d1'));
calls.length = 0;
got = await PA.collectAsks(scan.map(r => (r.slot === 'd1' ? { ...r, ts: 101 } : r)), { projectOf, capture, cache, now: 1006 + PA.REREAD });
is('...and after the reread interval, without one',            true, calls.includes('cf-acme-api/d1'));
is('...and `since` is when the dialog was first seen',         1000, got[0].since);

// ── one push per dialog ──
const A = (s, fp, t = 'Bash command') => ({ project: 'acme-api', sock: 'cf-acme-api', session: s, prompt: { fingerprint: fp, tool: t } });
const seen = new Map();
is('the first scan is a baseline: no push for a dialog already open', 0, PA.askEvents([A('d1', 'f1')], seen).length);
is('a dialog that appears after it: one push',                  1, PA.askEvents([A('d1', 'f1'), A('d2', 'f2')], seen).length);
is('...the same dialogs on the next scan: none',                0, PA.askEvents([A('d1', 'f1'), A('d2', 'f2')], seen).length);
is('...and on the scan after: still none',                      0, PA.askEvents([A('d1', 'f1'), A('d2', 'f2')], seen).length);
is('a NEW dialog on the same session is news again',            1, PA.askEvents([A('d1', 'f1'), A('d2', 'f3')], seen).length);
PA.askEvents([A('d1', 'f1')], seen);                            // d2 answered: gone from the list
is('...and one answered, then asked again, rings again',        1, PA.askEvents([A('d1', 'f1'), A('d2', 'f3')], seen).length);
const ev = PA.askEvents([A('d1', 'f1'), A('d2', 'f3'), A('d5', 'f5', 'Edit file')], seen)[0];
is('the event names the session and the tool as a word',        { kind: 'permission', project: 'acme-api', session: 'd5', tool: 'edit' },
   { kind: ev.kind, project: ev.project, session: ev.session, tool: ev.tool });

// ── what the push carries ──
const pl = S.pushPayload([ev], 'named');
is('the payload: kind permission, opens the first page',        { kind: 'permission', open: 'asks', n: 1 }, { kind: pl.kind, open: pl.open, n: pl.n });
is('...the session named, its tool as the enum word',           [{ project: 'acme-api', session: 'd5', kind: 'permission', tool: 'edit' }], pl.sessions);
is('...and a tool that is not an enum word is dropped, not sent', undefined,
   S.pushPayload([{ ...ev, tool: 'rm -rf ~/src/acme-api' }], 'named').sessions[0].tool);
is('...anonymous: no names, still the kind',                    { kind: 'permission', sessions: undefined }, (({ kind, sessions }) => ({ kind, sessions }))(S.pushPayload([ev], 'anonymous')));
is('...and with an answer beside it, not opened on the asks',   undefined, S.pushPayload([ev, { kind: 'answer', project: 'acme-api', session: 'master', sock: 'cf-acme-api' }], 'named').open);

// ── who it reaches: a worker's is its lead's first, and is sent when the lead was not told ──
// Whether the lead was told is lead-told-check.mjs, the hook and the daemon over one table.
const worker = () => true;
is('a worker\'s need-you is a worker event (the switch filters it)', true,  S.isWorkerEvent({ kind: 'needs-you', sock: 'cf-acme-api', session: 'd5' }, worker));
is('...and so is its permission dialog',                              true,  S.isWorkerEvent(ev, worker));
is('...but not the copy made when its lead was not told of it',       false, S.isWorkerEvent({ ...ev, untold: true }, worker));
is('...and a master\'s or a ghost\'s dialog is no worker\'s',         false, S.isWorkerEvent(ev, () => false));
const subs = [{ endpoint: 'a', workers: false }, { endpoint: 'b', workers: true }];
const need = { kind: 'needs-you', project: 'acme-api', session: 'd5', sock: 'cf-acme-api' };
const gets = (events) => S.deviceSends(subs, events, { now: 100, debounce: 30, last: new Map(), worker }).due.map(x => `${x.s.endpoint}:${x.events.map(e => e.kind).join(',')}`);
is('a dialog its lead has: only the device with workers on',          ['b:permission,needs-you'], gets([ev, need]));
is('a dialog its lead was not told of: each device once',             ['a:permission', 'b:permission,needs-you'], gets([ev, need, { ...ev, untold: true }]));
is('...and the mark never travels',                                   false, 'untold' in S.pushPayload([{ ...ev, untold: true }], 'named').sessions[0]);

// ── no session's tools reach the list or the answer ──
is('a paired machine\'s session may not read the list',              true, !!S.agentRefuses('GET', '/api/asks', null, { agents: true, label: 'vm', key: 'vm' }));
is('...nor answer a dialog, even with its agents switch on',         true, !!S.agentRefuses('POST', '/api/verb', { tool: 'fleet_answer' }, { agents: true, label: 'vm', key: 'vm' }));

for (const r of rows) console.log(r);
