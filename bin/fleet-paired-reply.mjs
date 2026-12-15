#!/usr/bin/env node
// fleet-paired-reply.mjs <fleet-dir> <ticket> <socket> <session>      (the answer on stdin)
//
// AN ANSWER GOING BACK TO THE MACHINE THAT ASKED (lib/reply-tickets.mjs). A session on the paired
// machine asked a session here with reply_to; this machine's fleet-serve wrote down, under the
// ask's one-use ticket, which pairing to answer over and who asked; and that session's Stop hook
// starts this with the answer — the same excerpt a local relay carries — when its turn ends.
//
// It signs the answer with this machine's half of the pairing (lib/peers.mjs peerRequest) and
// posts it to the asking machine's POST /api/pair/reply, which checks the ticket and delivers it.
//
// WHEN THE ASKING MACHINE DOES NOT ANSWER — asleep, rebooting, off the network — it tries again,
// backing off, for a bounded window (10 minutes; CLAUDE_FLEET_PAIRED_REPLY_WINDOW seconds), then
// gives up quietly: the answer is still where it was written, for fleet_read on the address. An
// answer the asking machine REFUSED (a used, expired or unknown ticket) is not retried; nor is
// one this machine can no longer sign (unpaired since). Detached from the hook that starts it, so
// a machine that is down never holds a session's turn open.
//
// THIS MACHINE AUDITS THE ANSWER LEAVING, into the chained log its daemon writes (the path the
// daemon put in the record), with the ticket's id, how many tries and how it ended — never the
// text. The asking machine audits whether it delivered.
//
// Node builtins only.
import fs from 'node:fs';
import * as P from '../lib/peers.mjs';
import * as RT from '../lib/reply-tickets.mjs';
import { appendAudit } from '../lib/audit.mjs';

const [dir, ticket, sock, sess] = process.argv.slice(2);
if (!dir || !RT.TICKET_OK.test(ticket || '')) {
  process.stderr.write('usage: fleet-paired-reply.mjs <fleet-dir> <ticket> <socket> <session>   (the answer on stdin)\n');
  process.exit(2);
}
let raw = '';
try { raw = fs.readFileSync(0, 'utf8'); } catch {}
const text = RT.capReply(raw.replace(/\n$/, ''));

// TAKEN, so a second Stop for the same ask (a hook run twice) finds nothing owed.
const rec = RT.takePending(dir, ticket);
if (!rec) process.exit(0);

const now = () => Math.floor(Date.now() / 1000);
const audit = (row) => {
  if (typeof rec.audit !== 'string' || !rec.audit) return;
  try {
    appendAudit(rec.audit, { ts: now(), ip: 'local', via: 'tool', client: P.agentId({ sock, sess }), verb: 'reply', ticket,
                             project: rec.project || null, subject: rec.session || '-', host: rec.host || '-', ...row });
  } catch {}
};
const secs = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
const WINDOW = secs('CLAUDE_FLEET_PAIRED_REPLY_WINDOW', 600);
const FIRST = secs('CLAUDE_FLEET_PAIRED_REPLY_BACKOFF', 5);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

let peer = null;
try { peer = P.loadPeers(rec.peers).peers.find((x) => x.id === rec.peer) || null; } catch {}
if (!peer) {
  audit({ result: 'gave up', output: `${rec.host || 'the asking machine'} is no longer paired with this one, so the answer cannot be signed — it stays readable with fleet_read` });
  process.exit(0);
}

const said = (r) => String((r.json && (r.json.text || r.json.error)) || r.error || `HTTP ${r.status}`).slice(0, 300);
const started = Date.now();
let wait = FIRST, tries = 0;
for (;;) {
  tries++;
  let r;
  try {
    r = await P.peerRequest(peer, { method: 'POST', pathq: '/api/pair/reply', body: { ticket, to: rec.to, text },
                                    onBehalf: P.agentId({ sock, sess }), timeout: Math.min(15, WINDOW) * 1000 });
  } catch (e) { r = { status: 0, error: e.message }; }
  if (r.status === 200 && r.json && r.json.ok !== false) {
    audit({ result: 'delivered', output: `${Array.from(text).length} chars to ${rec.to} on ${peer.label}, try ${tries}` });
    break;
  }
  // Down, or busy: worth another try. Anything else is the asking machine's answer, and final.
  const transient = !r.status || r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504;
  if (!transient) {
    audit({ result: 'refused', output: `${peer.label} refused it: ${said(r)}` });
    break;
  }
  if ((Date.now() - started) / 1000 + wait > WINDOW) {
    audit({ result: 'gave up', output: `${peer.label} did not answer in ${Math.round((Date.now() - started) / 1000)}s over ${tries} tries (${said(r)}) — the answer stays readable with fleet_read` });
    break;
  }
  await sleep(wait);
  wait = Math.min(wait * 2, 120);
}
process.exit(0);
