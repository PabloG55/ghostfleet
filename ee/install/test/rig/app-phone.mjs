// A phone made of code against a server that is up: it signs up as the phone app does ("I have no computer"),
// and when its space dies it asks for the restart, says each word it reads until it is up, and leaves.
//   node app-phone.mjs <https origin> <code>
// Somebody else stops the space, on the machine it runs on, once this says so. It is for the one thing the rig
// cannot show (hosted.sh hung): the relay's name is made up there, so no phone of the rig ever reads "up".
// NOTHING IS KEPT. The claim and the passkey live in this process, so it deletes its person at its end, after a
// failure and Ctrl-C too, and says so when that did not work. No code, claim or link is printed.
import crypto from 'node:crypto';
import { TestPhone } from '../../../../test/helpers/relay-phone.mjs';

const [origin, code] = process.argv.slice(2), NAME = 'Sam Rivera';
if (!/^https?:\/\/[^/]+$/.test(origin || '') || !code) { console.error('usage: app-phone.mjs <https origin> <code>'); process.exit(2); }
const claim = crypto.randomBytes(32).toString('base64url'), wait = (ms) => new Promise((r) => setTimeout(r, ms));
let t0 = Date.now(), came = false, rc = 0;
const sec = () => Math.round((Date.now() - t0) / 1000), say = (x) => console.log(`  ${String(sec()).padStart(4)} s  ${x}`);
const ask = async (verb, b = {}) => {
  const r = await fetch(`${origin}/api/app/${verb}`, { method: 'POST', headers: { 'X-GFW': '1' }, body: JSON.stringify({ v: 1, claim, ...b }), signal: AbortSignal.timeout(90000) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const word = (r) => [r.state || r.why || `status ${r.status}`, r.restarting && 'being restarted', r.stuck && 'stuck'].filter(Boolean).join(', ');
let leaving = null;
const leave = () => (leaving ||= (async () => {
  if (!came) return;
  const r = await ask('delete', { confirm: true }).catch((e) => ({ why: e.message }));
  if (r.ok) say(`it leaves: ${word(r)}`); else { rc = 1; say(`FAIL  it could not delete itself (${word(r)}): delete "${NAME}" in Administration`); }
})());
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, async () => { await leave(); process.exit(130); });

try {
  let r;
  for (;;) {
    r = await ask('start', { code, name: NAME, lang: 'en' });
    if (r.status < 300) came = true;
    if (r.status !== 202) break;
    if (sec() > 300) throw new Error('no space after five minutes');
    await wait((r.again || 3) * 1000);
  }
  if (r.state !== 'ready') throw new Error(`the sign-up says ${word(r)}`);
  say('ready: the space is up and on the relay');
  const L = TestPhone.parseLink(r.link), page = new URL(r.link).origin, phone = await TestPhone.create({ rpId: new URL(page).hostname, origin: page });
  const to = { relayUrl: L.relay.includes('://') ? L.relay : `${new URL(origin).protocol}//${L.relay}`, machine: L.machine, pin: L.pin };
  let tun = await phone.connect({ ...to, code: L.code });
  const p = await tun.pair('a phone made of code');
  if (p.t !== 'auth_ok') throw new Error(`the pairing says ${p.t}`);
  const well = async (ms) => (await tun.request('GET', '/api/ghosts', { ms })).status;
  say(`paired, and its ghosts answer: ${await well(15000)}`);

  console.log('\n  NOW stop the space on its machine. This waits, half an hour at most.\n');
  for (let silent = 0; silent < 2;) {
    if (sec() > 2400) throw new Error('nobody stopped the space');
    await wait(3000);
    try { await well(5000); silent = 0; } catch { silent++; }
  }
  t0 = Date.now(); say('it does not answer any more; from here the seconds count');
  r = await ask('restart', { confirm: true });
  say(`"Restart my space": ${r.status}, ${word(r)}`);
  if (r.status !== 202) throw new Error('the restart was refused');
  for (let last = ''; ;) {
    r = await ask('state').catch((e) => ({ why: e.message }));
    const w = word(r); if (w !== last) say(`the phone reads: ${last = w}`);
    if (r.state === 'ready') break;
    if (sec() > 1200) throw new Error('not up after twenty minutes');
    await wait(3000);
  }
  tun.close();
  // The key it pinned and its passkey live in the person's files: that both still fit says those are the same.
  tun = await phone.connect({ ...to, timeout: 20000 });
  const u = await tun.unlock();
  if (u.t !== 'auth_ok') throw new Error(`the phone is not let in again: ${u.t}`);
  say(`UP: the same phone is in again with its passkey, and its ghosts answer: ${await well(20000)}`);
  tun.close();
} catch (e) { rc = 1; say(`FAIL  ${e.message}`); }
await leave();
process.exit(rc);
