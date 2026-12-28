// The provisioner as the Team server meets it, faked: the real socket protocol, and one gate for each
// space, which answers only to its own token. For the rows that run the REAL spaces.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const listen = (srv, ...a) => new Promise((r) => srv.listen(...a, r));

// One gate per space: it answers only to the token its provisioner gave it, and says whose it is.
// Its Claude login is `logins.get(id)`, connected unless a row says otherwise.
async function fakeGate(id, gateToken, seen, logins, ghosts, how) {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      if (how().hangs) return;                                  // the connection is taken, and that is all
      if (how().slowMs) await new Promise((r) => setTimeout(r, how().slowMs));
      seen.push({ space: id, method: req.method, url: req.url, auth: req.headers.authorization, cookie: req.headers.cookie, body });
      const out = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${gateToken}`) return out(401, { ok: false });
      if (req.url === '/gate/usage') return out(200, { days: {}, lastTurnAt: 0 });
      if (req.url === '/gate/login/status') return logins.get(id) === 'down' ? out(503, { ok: false }) : out(200, logins.get(id) || { state: 'connected', account: `${id}@acme.example` });
      out(200, { ok: true, space: id, url: req.url, ghosts: ghosts(id) });
    });
  });
  await listen(srv, 0, '127.0.0.1');
  return srv;
}

// The provisioner's socket protocol (provisioner/client.mjs): a verb and an id, a bearer token.
// A row sets `spaces.get(id).stuck` to say that its sandbox is dead: Docker calls it running, nothing in it
// answers, and every verb is refused with 503 until the field is gone (provisioner.mjs, end()).
//   `hangs`: its gate takes a call and never answers, until the space is stopped. `slowMs`: it answers that late.
//   `fails`: a verb Docker cannot do for it. `takes`: a verb and how many ms it needs.
export async function fakeProvisioner(t, { ghosts = (id) => [{ slug: `${id}-ghost` }] } = {}) {
  // A unix socket path has a length limit (104 bytes on macOS); keep it short.
  const dir = fs.mkdtempSync(path.join(os.tmpdir().length < 60 ? os.tmpdir() : '/tmp', 'gfr-'));
  const socket = path.join(dir, 'p.sock'), tokenFile = path.join(dir, 'p.token');
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  const spaces = new Map(), calls = [], seen = [], logins = new Map();
  let uid = 20001;
  const view = (id, s) => ({ id, state: s.state, uid: s.uid, gateToken: s.gateToken, archivedAt: s.archivedAt,
    address: s.state === 'running' && !s.stuck && !s.starting ? `127.0.0.1:${s.gate.address().port}` : null, ...(s.stuck ? { stuck: s.stuck } : {}) });
  const srv = http.createServer(async (req, res) => {
    const out = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${token}`) return out(401, { ok: false, text: 'no token' });
    const m = /^\/v1\/spaces(?:\/([a-z0-9-]{1,32})(?:\/(create|start|stop|archive|delete))?)?$/.exec(req.url);
    if (!m) return out(404, { ok: false, text: 'no such route' });
    const [, id, verb] = m;
    calls.push([verb || (id ? 'status' : 'list'), id || null]);
    if (!id) return out(200, { spaces: [...spaces].map(([i, s]) => ({ id: i, state: s.state, archivedAt: s.archivedAt, ...(s.stuck ? { stuck: s.stuck } : {}) })) });
    const s = spaces.get(id);
    if (verb === 'create') {
      if (s) return out(409, { ok: false, text: 'exists' });
      const gateToken = crypto.randomBytes(32).toString('hex');
      const n = { state: 'running', uid: uid++, gateToken, archivedAt: null, gate: await fakeGate(id, gateToken, seen, logins, ghosts, () => spaces.get(id) || {}) };
      spaces.set(id, n);
      return out(201, view(id, n));
    }
    if (!s) return out(404, { ok: false, text: 'no such space' });
    if (!verb) return out(200, view(id, s));
    if (s.stuck) return out(503, { ok: false, text: 'cannot be ended by Docker: its sandbox is dead' });
    if (s.takes?.[verb]) await new Promise((r) => setTimeout(r, s.takes[verb]));
    if (s.fails === verb) return out(500, { ok: false, text: `docker could not ${verb} it` });
    if (verb === 'stop') { s.state = 'stopped'; s.hangs = false; }
    if (verb === 'archive') { s.state = 'archived'; s.archivedAt = Math.floor(Date.now() / 1000); }
    if (verb === 'start') { s.state = 'running'; s.archivedAt = null; }
    if (verb === 'delete') { s.gate.close(); spaces.delete(id); return out(200, { id, state: 'absent' }); }
    out(200, view(id, s));
  });
  await listen(srv, socket);
  t.after(() => { srv.close(); for (const s of spaces.values()) { s.gate.close(); s.gate.closeAllConnections(); } fs.rmSync(dir, { recursive: true, force: true }); });
  return { env: { GFW_PROVISIONER_SOCKET: socket, GFW_PROVISIONER_TOKEN_FILE: tokenFile }, spaces, calls, seen, logins };
}
