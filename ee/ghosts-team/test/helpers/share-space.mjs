#!/usr/bin/env node
// One person's space, for the share rows (share.test.mjs): what the gate forwards to, answering
// the Ghosts routes as fleet-serve answers them, over the REAL lib/ghosts.mjs, the REAL automations
// engine and real files, in the scratch HOME this process was started with.
//
// fleet-serve's /api/ghosts is `ghosts.route()` with the request's own trust (bin/fleet-serve.mjs,
// the ghosts route): a gate's request is a loopback request with Host and Origin localhost:<port>,
// which is local trust, so its passkey question is answered `local`. This is that call, with the
// same deps, and with that trust decided the same way, so a request that does not look like the
// gate's is refused here as it would be there. What is a stub: starting a session (written to
// started.jsonl, since a space's claude is not what these rows are about), and the grid (no cards).
// The audit rows fleet-serve would write go to audit.jsonl in the space's HOME.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const home = process.env.HOME;
const lib = new URL('../../../../lib/', import.meta.url);
const ghosts = await import(new URL('ghosts.mjs', lib).href);
const { createAutomations } = await import(new URL('automations.mjs', lib).href);
const auto = createAutomations({ perform: async () => ({ ok: true, text: 'not run' }), fleet: async () => [], audit: () => {}, log: () => {} });
const started = path.join(home, 'started.jsonl'), audit = path.join(home, 'audit.jsonl');
let queue = Promise.resolve();
const serialize = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };
let port = 0;

const srv = http.createServer(async (req, res) => {
  let buf = '';
  for await (const c of req) buf += c;
  const send = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/health') return send(200, { ok: true });
  const local = req.headers.host === `localhost:${port}` && (req.method === 'GET' || req.headers.origin === `http://localhost:${port}`);
  if (!local) return send(403, { ok: false, text: 'not a local request' });
  let body = {};
  try { body = buf ? JSON.parse(buf) : {}; } catch { return send(400, { ok: false, text: 'body is not JSON' }); }
  const r = await ghosts.route({ method: req.method, p: url.pathname, body, deps: {
    auto, client: { id: 'local', local: true }, caller: null, serialize,
    grid: async () => ({ json: { cards: [] } }),
    assertion: () => ({ purpose: 'local', local: true }),
    start: async (t, slug) => { fs.appendFileSync(started, `${JSON.stringify({ slug })}\n`); return { ok: true, text: `started '${slug}'` }; },
    audit: (row) => fs.appendFileSync(audit, `${JSON.stringify(row)}\n`),
  } });
  if (!r) return send(404, { ok: false, text: 'not here' });
  send(r.status, r.json);
});
srv.listen(0, '127.0.0.1', () => { port = srv.address().port; process.stdout.write(`${JSON.stringify({ port })}\n`); });
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { srv.close(); process.exit(0); });
