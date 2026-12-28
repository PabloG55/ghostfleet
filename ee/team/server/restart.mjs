// server/restart.mjs: "Restart my space", for the person whose space does not answer (docs/ghosts-team.md
// §4). Asked for on the page that waits for the space, and by the phone app (app-door.mjs).
// Under the ghostfleet Team License (ee/LICENSE).
//
// The server ends a space that hangs by itself, but only after a quarter of an hour without an answer: one
// that is busy is silent too, and must not lose its work. The person knows which of the two it is, and need
// not wait for that. It is a stop and then a start, and nothing that touches the files.
//
// REFUSED IS NOT FAILED. Of a space whose sandbox is dead Docker says nothing, so the stop answers 503, and
// so does everything after it. Asking was right all the same: that stop is what has the space written down as
// dead, root ends it within a minute or two, and the provisioner starts it again. So it is being restarted,
// and that is what the person is told for LONG seconds. After that it is a failure, and is called one.
//
// WHOSE SPACE is who asks. Nothing here takes a name from a request.
// Once in ten minutes for each person. Kept in memory: a server that was itself started again meanwhile lets
// somebody ask once more, which costs a restart they wanted.
export const AGAIN = 600, LONG = 300, RETRY = 30;

export function createRestart({ store, spaces, now, audited, leaving = () => false, quickMs = 6000,
  delay = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  // id -> { at, working, going, failed }
  //   working  the stop and the start are under way: whatever the space answers now is on its way out
  //   going    it was asked for, and the space has not answered since
  //   failed   it could not be asked for at all, so it does not count as the one in ten minutes
  const asked = new Map();
  const of = (id) => {
    const r = asked.get(id);
    if (!r) return null;
    const wait = r.at + (r.failed ? RETRY : AGAIN) - now();
    if (wait <= 0 && !r.working) { asked.delete(id); return null; }
    return { working: r.working, going: r.going, failed: r.failed, since: now() - r.at, late: now() - r.at >= LONG, wait: Math.max(wait, 1) };
  };
  // It answers again. The ten minutes go on.
  const done = (id) => { const r = asked.get(id); if (r && !r.working) r.going = false; };

  async function work(u, r) {
    // Somebody who is deleted meanwhile leaves no line with their name behind them.
    const here = () => { const x = store.find(u.id); return x && !leaving(u.id) ? x : null; };
    const note = (result, output) => here() && audited({ user: u.id, verb: 'space_restart', subject: u.name, result, ...(output ? { output } : {}) });
    try {
      await spaces.stop(u.id);
      // Closed or deleted while it was being stopped: it stays stopped.
      if (!here() || here().disabled) { r.going = false; return note('refused', 'the account was closed meanwhile'); }
      await spaces.start(u.id);
      note('ran');
    } catch (e) {
      if (e.state === 'stuck') return note('ran', 'its sandbox is dead: it starts once root has ended it');
      Object.assign(r, { going: false, failed: true, at: now() });
      note('refused', String(e.message).slice(0, 200));
      throw e;
    } finally { r.working = false; }
  }

  // → { wait } it was asked for less than ten minutes ago | { failed: true } | {} it is under way.
  // Answered within a few seconds: Docker takes up to a minute to give up on a dead one, and a phone that
  // loses its connection meanwhile must not be left with nothing. Whoever asked goes on with `of`.
  async function ask(u) {
    const was = of(u.id);
    if (was) return { wait: was.wait };
    const r = { at: now(), working: true, going: true, failed: false };
    asked.set(u.id, r);
    const no = await Promise.race([work(u, r).then(() => false, () => true), delay(quickMs)]);
    return no ? { failed: true } : {};
  }
  return { ask, of, done, forget: (id) => asked.delete(id) };
}
