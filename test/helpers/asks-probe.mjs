// test/helpers/asks-probe.mjs — the permission card's live half, against a real fleet-serve and a
// real tmux server: what the card lists, an Approve that lands on the dialog it showed, and a tap
// whose dialog was replaced, refused with nothing typed.
//
//     node asks-probe.mjs <base> <enrolment-code> <sock> <fixtures-dir> <replay.sh>
//
// Prints one "name <US> want <US> got" row per check; test/run.sh compares them. The panes are made
// by the group (replay.sh prints a captured dialog, reads one line, and prints ANSWERED [<line>]);
// this replaces one of them mid-probe, which is the stale tap: the card read one dialog, and by the
// time the tap arrives the pane shows another.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Authenticator } from './serve-client.mjs';

const [base, code, sock, fixtures, replay] = process.argv.slice(2);
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const tmux = (...a) => { try { return execFileSync('tmux', ['-L', sock, ...a], { encoding: 'utf8' }); } catch { return ''; } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const paneHas = async (s, re) => { for (let i = 0; i < 30; i++) { if (re.test(tmux('capture-pane', '-p', '-t', s))) return true; await sleep(100); } return false; };

const a = new Authenticator({ rpId: new URL(base).hostname, origin: base });
const e = await a.enroll(base, code);
is('the probe enrols as the owner\'s phone', 200, e.status);
const asks = async () => { const r = await a.api(base, 'GET', '/api/asks'); return r.status === 200 ? r.json.asks : { status: r.status }; };

let l = await asks();
// Oldest first: d4's dialog was open before the daemon started, d1's came after.
is('the card lists the need-you panes showing a dialog, only them, oldest first', ['acme-api/d4', 'acme-api/d1'], Array.isArray(l) ? l.map(x => `${x.project}/${x.session}`) : l);
const d1 = Array.isArray(l) ? l.find(x => x.session === 'd1') : null;
is('...with the tool and the exact command',                    ['Bash command', true], d1 ? [d1.prompt.tool, /git log --oneline -1/.test(d1.prompt.command)] : null);
is('...and the answers the dialog offers',                      ['1', '2', '3'], d1 ? d1.prompt.options.map(o => o.n) : null);
is('without a token the list is not served',                    401, (await a.api(base, 'GET', '/api/asks', null, { headers: { authorization: '' } })).status);

// APPROVE: the tap the card makes, the fingerprint it was given.
const r1 = await a.verb(base, 'fleet_answer', { project: 'acme-api', session: 'd1', text: '1', no_enter: false, expect: d1 && d1.prompt.fingerprint });
is('Approve is answered 200',                                   [200, true], [r1.status, r1.json && r1.json.ok]);
is('...and the yes reached the dialog it showed',               true, await paneHas('d1', /ANSWERED \[1\]/));

// THE STALE TAP: the card showed d4's dialog; by the tap, the pane shows a different one.
const d4 = Array.isArray(l) ? l.find(x => x.session === 'd4') : null;
tmux('respawn-pane', '-k', '-t', 'd4', `${replay} ${path.join(fixtures, 'claude-permission-dashed.txt')}`);
await paneHas('d4', /Do you want to proceed/);
await sleep(300);
const r2 = await a.verb(base, 'fleet_answer', { project: 'acme-api', session: 'd4', text: '1', no_enter: false, expect: d4 && d4.prompt.fingerprint });
is('a tap on a dialog that was replaced is refused, 409',       [409, true], [r2.status, !!(r2.json && r2.json.changed)]);
is('...and nothing was typed into the new one',                 false, await paneHas('d4', /ANSWERED/));
// ...and the list, read again, shows what the pane shows now, with its own fingerprint.
l = await asks();
const d4b = Array.isArray(l) ? l.find(x => x.session === 'd4') : null;
is('the card read again shows the new dialog, a new fingerprint', true, !!(d4b && d4 && d4b.prompt.fingerprint !== d4.prompt.fingerprint));
is('...and the answered one is gone from it at once',            false, Array.isArray(l) && l.some(x => x.session === 'd1'));
