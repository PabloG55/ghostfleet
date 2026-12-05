// server/spaces-demo.mjs — the provisioner, pretended, for `--demo` with GFW_SPACES=1: the same
// interface as spaces.mjs (docs/ghosts-team.md §1), in memory, so the company screens can be
// tried and photographed on a laptop with no Docker and no containers.
//
// A new space takes a few seconds to come up, so "Setting up your space…" is seen; usage is a
// fixed sample per person; Connect Claude walks through its states and connects whatever code
// is pasted. Nothing here starts a process or opens a socket.
import crypto from 'node:crypto';

const DAY = 86400 * 1000;
const seed = (id) => crypto.createHash('sha256').update(String(id)).digest().readUInt32BE(0);

export function createSpacesDemo({ clock = () => Date.now(), readyAfterMs = 3500 } = {}) {
  const ms = () => { const v = clock(); return v instanceof Date ? v.getTime() : Number(v); };
  const all = new Map();      // id -> { state, created, archivedAt, login }
  const view = (id, s) => {
    if (!s) return { state: 'absent' };
    if (s.state === 'creating' && ms() - s.created >= readyAfterMs) s.state = 'running';
    return { state: s.state, uid: 20000 + (seed(id) % 1000), archivedAt: s.archivedAt ?? null };
  };
  const must = (id) => { const s = all.get(id); if (!s) throw Object.assign(new Error('no such space'), { status: 404 }); return s; };

  function usage(id) {
    const n = seed(id), days = {};
    for (let d = 0; d < 20; d++) {
      const day = new Date(ms() - d * DAY).toISOString().slice(0, 10);
      days[day] = ((n >> (d % 24)) % 90 + 10) * 1000;
    }
    return { days, lastTurnAt: Math.floor((ms() - (n % 7200) * 1000) / 1000) };
  }
  function login(s, path, body) {
    const l = s.login || (s.login = { state: 'idle' });
    if (l.state === 'checking' && ms() - l.at >= 1500) Object.assign(l, { state: 'connected', account: l.account });
    if (path === '/gate/login/start') {
      Object.assign(l, { state: 'waiting-code', url: `https://claude.ai/oauth/authorize?z-${crypto.randomBytes(32).toString('base64url').slice(0, 43)}`, error: undefined });
    } else if (path === '/gate/login/code') {
      if (l.state !== 'waiting-code') return { status: 200, json: { state: l.state, error: 'not waiting for a code' } };
      if (!/^[A-Za-z0-9_-]+#[A-Za-z0-9_-]+$/.test(String(body?.code || '').trim()))
        return { status: 200, json: { state: 'waiting-code', url: l.url, error: 'that is not the code Claude shows (it has a # in the middle)' } };
      Object.assign(l, { state: 'checking', at: ms(), account: 'you@acme.example', url: undefined });
    }
    return { status: 200, json: { state: l.state, ...(l.url && l.state === 'waiting-code' ? { url: l.url } : {}), ...(l.state === 'connected' ? { account: l.account } : {}), ...(l.error ? { error: l.error } : {}) } };
  }

  return {
    async create(id) {
      if (all.has(id)) throw Object.assign(new Error('space exists'), { status: 409 });
      const s = { state: 'creating', created: ms(), archivedAt: null };
      all.set(id, s); return view(id, s);
    },
    async start(id) { const s = must(id); s.state = 'running'; s.archivedAt = null; return view(id, s); },
    async stop(id) { const s = must(id); s.state = 'stopped'; return view(id, s); },
    async archive(id) { const s = must(id); s.state = 'archived'; s.archivedAt = Math.floor(ms() / 1000); return view(id, s); },
    async remove(id) { all.delete(id); return { state: 'absent' }; },
    async status(id) { return view(id, all.get(id)); },
    // The relay (spaces.mjs route()) has nothing to relay to here: every request goes on to the
    // routes that follow it, which in --demo answer from fixtures or not at all.
    async route() { return false; },
    async list() { return [...all].map(([id, s]) => ({ id, ...view(id, s) })); },
    async gate(id, path, { method = 'GET', body } = {}) {
      const s = all.get(id);
      if (!s || view(id, s).state !== 'running') return { status: 503, json: { ok: false } };
      if (path === '/gate/usage') return { status: 200, json: usage(id) };
      if (path.startsWith('/gate/login/')) return login(s, path, body);
      return { status: 404, json: { ok: false } };
    },
  };
}
