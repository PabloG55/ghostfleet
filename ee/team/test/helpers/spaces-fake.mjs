// The provisioner, faked and recording (docs/ghosts-team.md §1): what the people rows run against
// instead of spaces.mjs. Every call is written down in order, so a row can say "stop, then
// archive" about what the server actually asked for.
//
// In-process: createSpacesFake({ clock }) and read `.calls`. In a server process (through
// spaces-preload.mjs) it is createSpaces(), and the calls go to TEST_SPACES_LOG, one JSON line
// each.
//
// The gate's /gate/usage answer carries, besides its numbers, things the admin must never be
// shown (JUNK below): a ghost's name, a message, a key. A row that finds any of them in the
// admin's answer has found a leak.
//
// /gate/login/* runs the REAL space/login.mjs, with the stub claude (TEST_STUB_CLAUDE) in a tmux
// under the row's own TMUX_TMPDIR, so Connect Claude is driven end to end from the Team route to
// the pane and back. Without TEST_STUB_CLAUDE the login gate answers 503.
//
// /gate/relay* (ee/ghosts-team/space/relay.mjs) answers out of a file, TEST_RELAY_FILE: { [id]:
// { joined, machine, up, phones, links } }. A row "pairs" a phone by writing one into it, as the
// space's own list would have it, and reads there which links were given and which phones put out.
import fs from 'node:fs';
import path from 'node:path';

export const JUNK = { ghost: 'Steady Heron', message: 'JUNK-MESSAGE-the-quarterly-numbers', key: 'sk-ant-JUNKJUNKJUNKJUNKJUNKJUNK' };

// yieldMs: every call waits that long on a timer before it answers, as a real provisioner does while
// Docker works. Without it each call resolves in the same tick, so two requests to the server can
// never interleave inside one and a check-then-write race cannot show (TEST_SPACES_YIELD_MS).
export function createSpacesFake({ clock = () => Date.now(), log = null, loginFor = null, fail = new Set(), yieldMs = 0 } = {}) {
  const pause = () => (yieldMs > 0 ? new Promise((r) => setTimeout(r, yieldMs)) : null);
  const sec = () => { const v = clock(); return Math.floor((v instanceof Date ? v.getTime() : Number(v)) / 1000); };
  const all = new Map();
  const calls = [];
  const note = (op, id, extra = {}) => {
    const row = { op, id, ...extra };
    calls.push(row);
    if (log) fs.appendFileSync(log, JSON.stringify(row) + '\n');
  };
  // Anything a call carried besides the id, so a row can say what reached a space and not only that
  // something was asked. The login code is the one body never written down (login.mjs's rule).
  const more = (rest) => (rest.length ? { args: rest } : {});
  const must = (id) => { const s = all.get(id); if (!s) throw Object.assign(new Error('no such space'), { status: 404 }); return s; };
  const out = (s, id) => (s ? { state: s.state, uid: 20001, archivedAt: s.archivedAt ?? null, ...(stuck(id) ? { stuck: Date.now() } : {}) } : { state: 'absent' });
  // TEST_SPACES_FAIL_FILE: the verbs that fail right now, one a line, so that a row can put them right again.
  const failing = (op) => { try { return fs.readFileSync(process.env.TEST_SPACES_FAIL_FILE, 'utf8').split('\n').includes(op); } catch { return false; } };
  // The same file puts a space to sleep, once for each `sleep <id>` line that is new in it.
  const slept = new Set();
  const nap = (id) => { let n = 0; try { n = fs.readFileSync(process.env.TEST_SPACES_FAIL_FILE, 'utf8').split('\n').filter((l) => l === `sleep ${id}`).length; } catch {} const s = all.get(id); for (let i = 0; i < n; i++) if (s && !slept.has(`${id} ${i}`)) { slept.add(`${id} ${i}`); s.state = 'stopped'; } };
  // And `stuck <id>`: its sandbox is dead for as long as the line is there. Said to run, and it refuses every verb.
  // Whoever asks how it stands is written down then, so that a row can wait until a timer has asked.
  const stuck = (id) => { try { return !!id && fs.readFileSync(process.env.TEST_SPACES_FAIL_FILE, 'utf8').split('\n').includes(`stuck ${id}`); } catch { return false; } };
  const maybeFail = (op, id) => { if (stuck(id)) throw Object.assign(new Error('its sandbox is dead'), { status: 503, state: 'stuck' }); if (fail.has(op) || failing(op)) throw Object.assign(new Error(`${op} failed`), { status: 502 }); };
  const logins = new Map();

  return {
    calls, all,
    async create(id, ...rest) { await pause(); note('create', id, more(rest)); maybeFail('create'); if (all.has(id)) throw Object.assign(new Error('exists'), { status: 409 }); const s = { state: 'running', archivedAt: null }; all.set(id, s); return out(s); },
    async start(id, ...rest) { await pause(); note('start', id, more(rest)); maybeFail('start', id); const s = must(id); s.state = 'running'; s.archivedAt = null; return out(s); },
    async stop(id, ...rest) { await pause(); note('stop', id, more(rest)); maybeFail('stop', id); const s = must(id); s.state = 'stopped'; return out(s); },
    async archive(id, ...rest) { await pause(); note('archive', id, more(rest)); maybeFail('archive', id); const s = must(id); s.state = 'archived'; s.archivedAt = sec(); return out(s); },
    async remove(id, ...rest) { await pause(); note('remove', id, more(rest)); maybeFail('remove', id); all.delete(id); return { state: 'absent' }; },
    async status(id) { await pause(); nap(id); if (stuck(id)) note('status', id); return out(all.get(id), id); },
    async list() { await pause(); return [...all].map(([id, s]) => ({ id, ...out(s, id) })); },
    async gate(id, p, { method = 'GET', body } = {}) {
      note('gate', id, { path: p, ...(body && Object.keys(body).length && p !== '/gate/login/code' ? { body } : {}) });
      const s = all.get(id);
      if (s && stuck(id)) maybeFail('gate', id);
      if (!s || s.state !== 'running') return { status: 503, json: { ok: false } };
      if (p === '/gate/usage') {
        const today = new Date(sec() * 1000).toISOString().slice(0, 10);
        return { status: 200, json: { days: { [today]: 1200, '2001-01-01': 999999 }, lastTurnAt: sec() - 60,
          ghosts: [{ name: JUNK.ghost, lastMessage: JUNK.message }], apiKey: JUNK.key, files: ['notes/plan.md'] } };
      }
      if (p.startsWith('/gate/login/')) {
        if (!loginFor) return { status: 503, json: { ok: false } };
        if (!logins.has(id)) logins.set(id, await loginFor(id));
        const l = logins.get(id);
        if (p === '/gate/login/start' && method === 'POST') return { status: 200, json: await l.start() };
        if (p === '/gate/login/code' && method === 'POST') return { status: 200, json: await l.code(String(body?.code)) };
        if (p === '/gate/login/status') return { status: 200, json: await l.status() };
      }
      if (p.startsWith('/gate/relay') && process.env.TEST_RELAY_FILE) {
        const file = process.env.TEST_RELAY_FILE, read = () => fs.readFileSync(file, 'utf8');
        const blank = () => ({ joined: false, machine: null, up: false, phones: [], links: [] }), r = JSON.parse(read())[id] || blank();
        const say = (status, json) => ({ status, json });
        // Only a change is written, onto what the file says at that moment, and whole or not at all: the rows read it and
        // change it from a process of their own. When every answer wrote back what it had read, a plain question lost
        // a row's change made in between: a space that was let go stayed stuck for good, in 1 of 42 runs.
        const change = (fn) => {
          for (;;) {
            const was = read(), db = JSON.parse(was), got = fn(db[id] ||= blank());
            fs.writeFileSync(`${file}.s`, JSON.stringify(db));
            if (read() === was) { fs.renameSync(`${file}.s`, file); return got; }
          }
        };
        if (r.silent) return say(502, null);
        if (p === '/gate/relay') return say(200, { joined: r.joined, machine: r.machine, up: r.up, phones: r.phones });
        if (p === '/gate/relay/join') {
          if (r.refuse) return say(r.refuse, { ok: false, why: 'relay' });
          return say(200, change((x) => { Object.assign(x, { joined: true, machine: `m-${id}`.padEnd(22, '0'), up: !x.slow, joinedWith: body.code }); return { joined: true, machine: x.machine }; }));
        }
        if (!r.joined) return say(409, { ok: false, why: 'not-joined' });
        if (p === '/gate/relay/pair') return say(200, change((x) => { const link = `https://connect.acme.example/#${id}-${x.links.length + 1}`; x.links.push({ link, name: body.name }); return { link, expires_at: sec() + 300 }; }));
        if (p === '/gate/relay/revoke') {
          if (r.stuck) return say(500, { ok: false });
          return say(200, change((x) => { x.phones = x.phones.filter((y) => y.id !== body.id); (x.out ||= []).push(body.id); return { ok: true }; }));
        }
      }
      return { status: 404, json: { ok: false } };
    },
    async closeLogins() { for (const l of logins.values()) await l.close(); },
  };
}

// The server process's spaces.mjs, as spaces-preload.mjs hands it over.
export function createSpaces({ clock } = {}) {
  const stub = process.env.TEST_STUB_CLAUDE;
  const loginFor = stub ? async (id) => {
    const { createLogin } = await import('../../../ghosts-team/space/login.mjs');
    const home = path.join(process.env.TEST_SPACE_HOMES, id);
    fs.mkdirSync(home, { recursive: true });
    const pass = ['STUB_CLAUDE_RECORD', 'STUB_CLAUDE_FORM', 'TEST_TMUX_LOG', 'TEST_REAL_TMUX'].filter(k => process.env[k]);
    return createLogin({ home, claude: stub, tmux: process.env.TEST_LOGIN_TMUX || 'tmux', pollMs: 100, startWaitMs: 5000, clearAfterMs: 200,
      env: { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TEST_TMUX_TMPDIR, LANG: 'C.UTF-8', ...Object.fromEntries(pass.map(k => [k, process.env[k]])) } });
  } : null;
  return createSpacesFake({ clock, log: process.env.TEST_SPACES_LOG || null, loginFor, yieldMs: Number(process.env.TEST_SPACES_YIELD_MS) || 0 });
}
