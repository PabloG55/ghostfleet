// BITWARDEN, through its own CLI, in an app-data folder of its own under the fleet dir (so the
// owner's own `bw` session is never touched, and this one is never theirs): log in with the
// account's API key, unlock with the master password, read with `bw get`, and lock again. Each
// of the three is a ghostfleet secret (SOURCE_BITWARDEN_…), and each reaches bw in the
// environment of the one step that needs it, never in argv. A self-hosted server is set only when
// the owner set one.
const fail = (status, text) => Object.assign(new Error(text), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One at a time: two fills at once would both log in to the same app-data folder.
let chain = Promise.resolve();
const oneAtATime = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

export default {
  id: 'bitwarden',
  label: 'Bitwarden',
  fields: ['clientid', 'clientsecret', 'password'],
  command: 'bw',
  // An item's id: a search term would fill whichever item matched first.
  validItem: (item) => typeof item === 'string' && UUID.test(item),
  resolve(item, config, { secret, want, run }) {
    if (!UUID.test(item)) throw fail(409, 'that is not a Bitwarden item id');
    // A seed is not handed out by bw: its current code is, and a code is what the fill types.
    const what = { password: 'password', username: 'username', seed: 'totp' }[want];
    if (!what) throw fail(500, 'not a field Bitwarden reads');
    return oneAtATime(async () => {
      const base = { BITWARDENCLI_APPDATA_DIR: run.home, BW_NOINTERACTION: 'true' };
      let st = {};
      try { st = JSON.parse(await run(['status'], base)) || {}; } catch (e) { if (e.status) throw e; }
      const server = config.server || null;
      if (st.status && st.status !== 'unauthenticated' && server && String(st.serverUrl || '').replace(/\/+$/, '') !== server.replace(/\/+$/, '')) {
        await run(['logout'], base);
        st = { status: 'unauthenticated' };
      }
      if (!st.status || st.status === 'unauthenticated') {
        if (server) await run(['config', 'server', server], base);
        await run(['login', '--apikey'], { ...base, BW_CLIENTID: secret('clientid'), BW_CLIENTSECRET: secret('clientsecret') });
      }
      const session = await run(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { ...base, BW_PASSWORD: secret('password') });
      if (!/^[A-Za-z0-9+/=_-]{16,1024}$/.test(session)) throw fail(502, 'the Bitwarden command did not unlock');
      const env = { ...base, BW_SESSION: session };
      try {
        const get = () => run(['get', what, item], env);
        // An item made after the last sync is not in the local copy yet: sync once, then ask again.
        try { return await get(); } catch { await run(['sync'], env); return await get(); }
      } finally {
        try { await run(['lock'], env); } catch {}
      }
    });
  },
};
