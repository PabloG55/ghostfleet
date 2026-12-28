#!/usr/bin/env node
// test/helpers/push-workers-check.mjs — "Notify me about workers too", the daemon's half, as a table.
//
//     node test/helpers/push-workers-check.mjs [root]     one "name <US> want <US> got" row each
//
// Through the real exports of bin/fleet-serve.mjs (isWorkerEvent, fleetWorker, deviceSends,
// pushDeviceId) and a real fleet dir holding the <sock>.<child>.parent tags fleet-spawn writes. The
// tags are offered to fleetWorker as the daemon once offered them, and must change nothing: a
// sub-lead is a worker to this switch, and a rule that let a tagged name through again is what these
// rows catch. Every rule is asked in both directions: a filter that dropped everything would pass
// every "OFF drops a worker" row, and one that dropped nothing would pass every "still arrives" row.
//   `root` defaults to this checkout. The device id is asked of BOTH halves: web/src/push.js's
// deviceId is lifted out of the file and run here, because the phone finds its own row by it and a
// client that hashed differently would read every device as off.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'push-workers.'));
process.env.HOME = path.join(T, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
const { isWorkerEvent, fleetWorker, deviceSends, workersOn, pushDeviceId } = await import(pathToFileURL(path.join(ROOT, 'bin', 'fleet-serve.mjs')).href);
const { parentsFor } = await import(pathToFileURL(path.join(ROOT, 'lib', 'fleet-scan.mjs')).href);

// ── the fleet: acme-api with a sub-lead (api-lead) and its child (api-7), a plain worker (api-2) ──
// Two profiles' fleet dirs, the tag in the second.
const D1 = path.join(T, 'work'), D2 = path.join(T, 'personal');
fs.mkdirSync(D1); fs.mkdirSync(D2);
fs.writeFileSync(path.join(D2, 'cf-acme-api.api-7.parent'), 'api-lead\n');
// ...and one on ANOTHER socket naming a session called api-2.
fs.writeFileSync(path.join(D1, 'cf-toolbox.tb-1.parent'), 'api-2\n');
const GHOSTS = 'cf-ghosts';
const worker = fleetWorker({ ghostSock: GHOSTS, parents: (sock) => new Set([D1, D2].flatMap(d => [...parentsFor(d, sock).values()])) });

const ev = {
  workerAnswer: { kind: 'answer', project: 'acme-api', session: 'api-2', sock: 'cf-acme-api' },
  workerNeed: { kind: 'needs-you', project: 'acme-api', session: 'api-2', sock: 'cf-acme-api' },
  subWorkerNeed: { kind: 'needs-you', project: 'acme-api', session: 'api-7', sock: 'cf-acme-api' },
  undeliveredWorker: { kind: 'needs-you', project: 'acme-api', session: 'api-2', sock: 'cf-acme-api', undelivered: true },
  masterAnswer: { kind: 'answer', project: 'acme-api', session: 'master', sock: 'cf-acme-api' },
  masterNeed: { kind: 'needs-you', project: 'acme-api', session: 'master', sock: 'cf-acme-api' },
  subLeadAnswer: { kind: 'answer', project: 'acme-api', session: 'api-lead', sock: 'cf-acme-api' },
  subLeadNeed: { kind: 'needs-you', project: 'acme-api', session: 'api-lead', sock: 'cf-acme-api' },
  undeliveredMaster: { kind: 'needs-you', project: 'acme-api', session: 'master', sock: 'cf-acme-api', undelivered: true },
  undeliveredSubLead: { kind: 'needs-you', project: 'acme-api', session: 'api-lead', sock: 'cf-acme-api', undelivered: true },
  ghostAnswer: { kind: 'answer', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  ghostNeed: { kind: 'needs-you', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  ghostHold: { kind: 'needs-you', ghostHold: 'h1', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  ghostCrash: { kind: 'needs-you', ghostCrash: 'scratch@1', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  ghostSignin: { kind: 'needs-you', ghostSignin: 'scratch@2', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  ghostOpening: { kind: 'needs-you', ghostOpening: 'scratch@3', project: 'ghosts', session: 'scratch', sock: GHOSTS },
  secret: { kind: 'needs-you', secret: true, sock: '', session: '', id: '/s1' },
  login: { kind: 'needs-you', login: true, server: 'billing-svc', project: 'acme-api', session: 'api-2', sock: 'cf-acme-api' },
  account: { kind: 'account', project: '', session: '', account: { event: 'switched' } },
  waiting: { kind: 'waiting', project: 'acme-api', session: 'master', sock: 'cf-acme-api' },
};
const tag = (list) => list.map(e => Object.keys(ev).find(k => ev[k] === e)).join(' ');

// ── which events are about a worker ─────────────────────────────────────────────────────────────
for (const k of ['workerAnswer', 'workerNeed', 'subWorkerNeed', 'undeliveredWorker', 'subLeadAnswer', 'subLeadNeed', 'undeliveredSubLead'])
  is(`${k} is about a worker`, true, isWorkerEvent(ev[k], worker));
for (const k of ['masterAnswer', 'masterNeed', 'undeliveredMaster', 'ghostAnswer', 'ghostNeed',
                 'ghostHold', 'ghostCrash', 'ghostSignin', 'ghostOpening', 'secret', 'login', 'account', 'waiting'])
  is(`${k} is not about a worker`, false, isWorkerEvent(ev[k], worker));
is('a session another one reports to is a worker all the same', [true, true], [worker('cf-acme-api', 'api-lead'), worker('cf-toolbox', 'api-2')]);
is('the master is not one, on any socket', [false, false], [worker('cf-acme-api', 'master'), worker('cf-scratch', 'master')]);
is('a ghost is not one, and its name on another socket is', [false, true], [worker(GHOSTS, 'scratch'), worker('cf-acme-api', 'scratch')]);
is('with no ghosts project, only a master is not a worker', [false, true], ['master', 'scratch'].map(s => fleetWorker({ parents: () => new Set() })(GHOSTS, s)));

// ── what one device gets, by its switch ─────────────────────────────────────────────────────────
const all = Object.values(ev);
const one = (sub, events = all) => {
  const p = deviceSends([sub], events, { now: 1000, debounce: 30, last: new Map(), worker });
  return p.due.length ? tag(p.due[0].events) : '(nothing)';
};
const kept = 'masterAnswer masterNeed undeliveredMaster ghostAnswer ghostNeed ghostHold ghostCrash ghostSignin ghostOpening secret login account waiting';
is('OFF: a worker\'s answer and need-you send nothing', '(nothing)', one({ endpoint: 'e1', workers: false }, [ev.workerAnswer, ev.workerNeed, ev.subWorkerNeed, ev.undeliveredWorker]));
is('OFF: a sub-lead\'s answer, need-you and undelivered wake send nothing', '(nothing)', one({ endpoint: 'e1', workers: false }, [ev.subLeadAnswer, ev.subLeadNeed, ev.undeliveredSubLead]));
is('OFF: a master, a ghost, a secret, a login, an account and a waiting item still arrive', kept, one({ endpoint: 'e1', workers: false }));
is('ON: everything, as before the switch', tag(all), one({ endpoint: 'e1', workers: true }));
is('a subscription saved before the switch (no field) is OFF', kept, one({ endpoint: 'e1' }));
is('...and so is anything but true', kept, one({ endpoint: 'e1', workers: 'yes' }));
is('workersOn says the same', [true, false, false, false], [{ workers: true }, { workers: false }, {}, { workers: 1 }].map(workersOn));

// ── two devices, one burst ──────────────────────────────────────────────────────────────────────
const ON = { endpoint: 'https://push.example/on', workers: true }, OFF = { endpoint: 'https://push.example/off' };
const last = new Map();
let p = deviceSends([ON, OFF], [ev.workerAnswer, ev.masterAnswer], { now: 1000, debounce: 30, last, worker });
is('two devices in one burst: each gets its own list', ['workerAnswer masterAnswer', 'masterAnswer'],
   p.due.map(x => tag(x.events)));
// A burst of workers only: the device that wants them is due, the one that does not is not there.
p = deviceSends([ON, OFF], [ev.workerAnswer, ev.workerNeed], { now: 1000, debounce: 30, last, worker });
is('a worker-only burst: only the device that wants workers is due', [ON.endpoint], p.due.map(x => x.s.endpoint));
last.set(ON.endpoint, 1000);                      // pushTick stamps the device it sent to, and only it
// ...and five seconds later a master answers: the OFF device spent no window and is sent it now; the
// ON device is inside its own window, so this is its straggler, as one device's always was.
p = deviceSends([ON, OFF], [ev.masterAnswer], { now: 1005, debounce: 30, last, worker });
is('an empty list does not consume the debounce: the master reaches the OFF device 5s later', [OFF.endpoint], p.due.map(x => x.s.endpoint));
is('...and that is not "waiting": one device can take it now', false, p.waiting);
last.set(OFF.endpoint, 1005);
p = deviceSends([ON, OFF], [ev.masterAnswer], { now: 1010, debounce: 30, last, worker });
is('every device with something inside its window: waiting, nothing due', [true, 0], [p.waiting, p.due.length]);
p = deviceSends([ON, OFF], [ev.workerAnswer], { now: 1010, debounce: 30, last: new Map([[ON.endpoint, 1000]]), worker });
is('a worker-only tick inside the ON device\'s window holds nothing for the OFF one', [true, 0], [p.waiting, p.due.length]);
p = deviceSends([OFF], [ev.workerAnswer], { now: 1010, debounce: 30, last: new Map(), worker });
is('nothing for anybody: neither due nor waiting', [false, 0], [p.waiting, p.due.length]);
p = deviceSends([ON, OFF], [ev.masterAnswer], { now: 1031, debounce: 30, last: new Map([[ON.endpoint, 1000], [OFF.endpoint, 1005]]), worker });
is('a window ends per device', [ON.endpoint], p.due.map(x => x.s.endpoint));

// ── the phone finds its own row by the same id the daemon gives it ─────────────────────────────
const src = fs.readFileSync(path.join(ROOT, 'web', 'src', 'push.js'), 'utf8');
const m = /export async function deviceId\(endpoint\) \{[\s\S]*?\n\}/.exec(src);
is('web/src/push.js has a deviceId to lift', true, !!m);
if (m) {
  const deviceId = new Function(`return (${m[0].replace(/^export /, '')})`)();
  const eps = ['https://web.push.apple.com/QGxB-example/token', 'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABexample', 'https://fcm.googleapis.com/fcm/send/abc:def'];
  const web = await Promise.all(eps.map(deviceId));
  is('the client\'s device id is the daemon\'s, for every push service', eps.map(pushDeviceId), web);
  is('...16 characters, and different per endpoint', [16, 3], [web[0].length, new Set(web).size]);
}

fs.rmSync(T, { recursive: true, force: true });
console.log(rows.join('\n'));
