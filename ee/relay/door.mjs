#!/usr/bin/env node
// ee/relay/door.mjs — the relay's second door, for the Team server on the same box
// (docs/ghosts-team.md §5, "From the app"). Under the ghostfleet Team License (ee/LICENSE).
//
//   POST /v1/invite  { "label": "space-…" }     → { "code": "<join code>" }   one machine, 15 minutes
//   POST /v1/remove  { "label": "space-…" }     → { "ok": true }   it and its invites; also when there is none
//   POST /v1/hold    { "label": "space-…" }     → { "ok": true }   no link of that space, until
//   POST /v1/open    { "label": "space-…" }     → { "ok": true }   it may link again
//
// A person who signs up on their phone gets a space, and that space joins the relay as any
// computer does: by an invite. An admin prints those with relay-admin; nobody is at a console
// when somebody signs up, so the Team server asks here.
//
// A PROCESS OF ITS OWN, AND NOT A ROUTE IN server.mjs. Anyone on the internet can open a socket to
// the relay, and its unit is held to that: IP to loopback, no unix socket at all. This one is the
// other way round. It listens on ONE unix socket, speaks no IP, and nobody outside the box can
// reach it. The two meet in the relay's list of machines, which the relay reads again within a
// second of a change, as it does for relay-admin.
//
// TWO LOCKS, as the provisioner has: the socket's directory lets in only the Team server's group,
// and a token is asked for after that. What it can do is little: put a SPACE on this relay, take
// one off, or hold it for a while. It cannot list them, and it answers no question about them.
//
// ONLY SPACES, AND EACH BY ITS OWN NAME. The same relay carries computers that joined from their own
// screen, and none of them is this door's. A space is named by the label it was invited under, which is
// the caller's word, and never by its machine's id, which only the space itself could tell: that is its
// person's to change. And one that was deleted before it joined has an invite and no machine.
//
// HOLDING ONE. A phone reaches its space over the relay and asks the Team server nothing. A space that
// slept while its person lost a phone wakes with that phone still in it, so the relay takes no link of
// it until the Team server has put the phone out. That is `held` in the relay's list, beside the
// `disabled` of whoever runs the relay, so that opening one never undoes the other. By the label
// alone: it was given with the invite, and is not the space's to change.
//
// NOTHING IT MAKES IS LOGGED: the relay's own log gets the verb and the label, as for relay-admin.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { isMain } from '../../lib/is-main.mjs';
import * as S from './store.mjs';
import { LIMITS } from './server.mjs';
import { makeInvite } from './admin.mjs';
import { DEFAULT_CLIENT_ORIGIN } from '../../lib/relay/join-code.mjs';

const TOKEN_RE = /^[a-f0-9]{64}$/, SPACE_RE = /^space-[a-z0-9][a-z0-9-]{0,40}$/;
const TTL = 15 * 60 * 1000, MAX_BODY = 512;

export function createDoor({ data, url, client = DEFAULT_CLIENT_ORIGIN, token, now = () => Date.now() }) {
  if (!TOKEN_RE.test(String(token || '').trim())) throw new Error('the token file does not hold a 64-hex-character token');
  if (!url) throw new Error('no relay URL (GFR_URL): an invite names the relay it is for');
  const want = Buffer.from(String(token).trim());
  const log = new S.Log(data, { days: LIMITS.logDays });
  const hold = (on) => ({ label }) => {
    if (typeof label !== 'string' || !SPACE_RE.test(label)) return [400, { ok: false, why: 'label' }];
    const n = S.updateDb(data, (db) => {
      const its = Object.values(db.machines).filter((m) => m.label === label && !!m.held !== on);
      for (const m of its) if (on) m.held = new Date(now()).toISOString(); else delete m.held;
      return its.length;
    }).value;
    if (n) log.write('admin', { verb: on ? 'hold' : 'open', label });
    return [200, { ok: true }];
  };
  const verbs = {
    hold: hold(true), open: hold(false),
    invite({ label }) {
      if (typeof label !== 'string' || !SPACE_RE.test(label)) return [400, { ok: false, why: 'label' }];
      const { join } = makeInvite(data, { label, url, client, ttl: TTL, now });
      log.write('admin', { verb: 'invite', label });
      return [200, { code: join }];
    },
    remove({ label }) {
      if (typeof label !== 'string' || !SPACE_RE.test(label)) return [400, { ok: false, why: 'label' }];
      const its = S.updateDb(data, (db) => {
        db.invites = db.invites.filter((i) => i.label !== label);
        const ids = Object.keys(db.machines).filter((id) => db.machines[id].label === label);
        for (const id of ids) delete db.machines[id];
        return ids;
      }).value;
      for (const machine of its) log.write('admin', { verb: 'remove', machine });
      return [200, { ok: true }];
    },
  };
  return http.createServer((req, res) => {
    const say = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(json)); };
    const got = Buffer.from(/^Bearer (.+)$/.exec(String(req.headers.authorization || ''))?.[1] || '');
    const verb = /^\/v1\/(invite|remove|hold|open)$/.exec(req.url)?.[1];
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { if (buf.length <= MAX_BODY) buf += c; });
    // Refused only once it was read: answered before, the caller is still writing and hears a broken
    // pipe where the reason should be.
    req.on('end', () => {
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return say(401, { ok: false, why: 'token' });
      if (!verb || req.method !== 'POST') return say(404, { ok: false, why: 'path' });
      if (buf.length > MAX_BODY) return say(413, { ok: false, why: 'body' });
      let b; try { b = JSON.parse(buf); } catch { return say(400, { ok: false, why: 'body' }); }
      try { say(...verbs[verb](b && typeof b === 'object' ? b : {})); }
      catch (e) { process.stderr.write(`relay door: ${verb}: ${e.message}\n`); say(500, { ok: false, why: 'failed' }); }
    });
  });
}

// A socket a stopped run left behind is replaced; anything else at that path is not ours to delete.
export async function listen(server, socket) {
  try {
    if (!fs.lstatSync(socket).isSocket()) throw new Error(`${socket} exists and is not a socket; refusing to replace it`);
    fs.unlinkSync(socket);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  await new Promise((ok, no) => { server.once('error', no); server.listen(socket, ok); });
  // Whoever may enter its directory may ask; the directory's group is the first lock (above).
  fs.chmodSync(socket, 0o666);
}

if (isMain(import.meta.url)) {
  const env = process.env;
  try {
    const socket = env.GFR_DOOR_SOCKET, file = env.GFR_DOOR_TOKEN_FILE;
    if (!socket || !file || !env.GFR_DATA) throw new Error('needs GFR_DOOR_SOCKET, GFR_DOOR_TOKEN_FILE, GFR_DATA and GFR_URL');
    const server = createDoor({ data: env.GFR_DATA, url: env.GFR_URL, client: env.GFR_CLIENT || undefined, token: fs.readFileSync(file, 'utf8') });
    await listen(server, socket);
    process.stdout.write(`relay door: listening on ${socket}\n`);
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => process.exit(0)); server.closeAllConnections?.(); });
  } catch (e) { process.stderr.write(`relay door: ${e.message}\n`); process.exit(1); }
}
