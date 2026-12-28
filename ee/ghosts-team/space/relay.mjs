// space/relay.mjs: a person's space on the relay, for the Team server (docs/ghosts-team.md §3).
// Under the ghostfleet Team License (ee/LICENSE).
//
//   status()     { joined, machine, up, phones: [{ id, name, paired }] }
//   join(code)   puts this space on a relay, once
//   pair(name)   a link that pairs one phone, good for five minutes; the one before it ends
//   revoke(id)   that phone is out
//
// `up` is whether the space's link to the relay is connected now. A space that runs is not yet
// one a phone can reach: a caller told "ready" on running alone sends the phone to a relay that
// still answers "not connected".
//
// IT RUNS `fleet-serve relay …`, NOT fleet-serve's HTTP routes. Those take local trust only until
// the first passkey is enrolled, which is right for a computer and wrong here: a person whose
// phone is lost has a passkey, and is exactly who needs a new link. The CLI is the terminal's
// word, and in a space the Team server's word is that (it signed the person in).
//
// THE LINK AND THE JOIN CODE ARE SECRETS while they last. Nothing here logs. What the CLI printed
// is read for one line and dropped; what it said on stderr picks one of this file's own words
// (`why`) and is dropped too; node's error for a failed child is never read, since it quotes the
// command line and one of these command lines carries the join code.
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as RS from '../../../lib/relay/state.mjs';

const refuse = (status, why) => Object.assign(new Error(why), { status, why });
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{15,2047}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function createRelay({ home, env = process.env, serve = path.join(home, '.local/libexec/ghostfleet/bin/fleet-serve.mjs'),
  config = path.join(home, '.config/ghostfleet/serve.json'), timeoutMs = 60000 } = {}) {
  const dir = RS.relayDirFor(config);
  // A ghost's own session may not pair or join (bin/fleet-serve.mjs ghostSession), and it is known
  // by its folder and its slot: this runs from the home and carries no slot.
  const runEnv = { ...env, HOME: home, GHOSTFLEET_SERVE_CONFIG: config };
  for (const k of ['CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete runEnv[k];
  const cli = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [serve, 'relay', ...args], { cwd: home, env: runEnv, timeout: timeoutMs, maxBuffer: 1 << 20 },
      (err, stdout, stderr) => resolve({ code: err ? (Number.isInteger(err.code) ? err.code : -1) : 0, out: String(stdout || ''), err: String(stderr || '') }));
  });
  const read = () => { try { return RS.readRelay(dir); } catch { throw refuse(500, 'broken'); } };
  const linkUp = () => {
    const s = RS.readStatus(dir);
    if (!s || s.state !== 'up' || !Number.isInteger(s.pid)) return false;
    // The file outlives the daemon that wrote it, so its word counts only while that one runs.
    try { process.kill(s.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };

  // One at a time: two links asked for at once would each end the other, and the caller that got
  // the older one would hand the person a link that is already dead.
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  return {
    status() {
      const r = read();
      if (!r) return { joined: false, machine: null, up: false, phones: [] };
      return { joined: true, machine: r.machine, up: linkUp(),
        phones: r.devices.map((d) => ({ id: d.id, name: String(d.name || ''), paired: !d.pending })) };
    },
    join: (code) => serial(async () => {
      const had = read();
      if (had) return { joined: true, machine: had.machine };
      if (typeof code !== 'string' || !CODE_RE.test(code)) throw refuse(400, 'code');
      const r = await cli('join', code);
      const now = read();
      if (now) return { joined: true, machine: now.machine };
      if (r.code === 2) throw refuse(400, 'code');
      throw /the relay refused that invite|refused to let this machine join/.test(r.err) ? refuse(409, 'used') : refuse(502, 'relay');
    }),
    pair: (name) => serial(async () => {
      if (!read()) throw refuse(409, 'not-joined');
      const n = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64) : '';
      const r = await cli('pair', ...(n ? ['--name', n] : []));
      const link = r.out.match(/^\s*(https?:\/\/\S+#\S+)\s*$/m)?.[1];
      const exp = read()?.pair?.exp;
      if (r.code !== 0 || !link || !Number.isInteger(exp)) throw refuse(500, 'failed');
      return { link, expires_at: exp };
    }),
    revoke: (id) => serial(async () => {
      if (typeof id !== 'string' || !DEVICE_RE.test(id)) throw refuse(400, 'id');
      const has = () => !!read()?.devices.some((d) => d.id === id);
      if (has()) await cli('revoke', id);
      if (has()) throw refuse(500, 'failed');
      return { ok: true };
    }),
  };
}
