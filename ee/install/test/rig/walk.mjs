// A person with a code and a phone, against the install the rig made: from the link to Connect Claude
// in a space of their own, the second person with the same code, and out again.
//   node walk.mjs in <host:port> <https origin> <code>    leaves the browser's session in $GFI_RIG_WALK
//   node walk.mjs out <host:port> <https origin>
// The rig's certificate is from a CA of its own, which this browser is told to take: what a browser
// makes of a certificate is not what is being looked at.
//   SHOTS=<dir> keeps a picture of each screen; RIG_LANG=en|es (es).
import fs from 'node:fs';
import { phoneOf } from '../../../team/test/helpers/phone.mjs';

const [verb, to, origin, code] = process.argv.slice(2), lang = process.env.RIG_LANG || 'es', KEEP = process.env.GFI_RIG_WALK;
const W = { en: { plan: 'I have a Claude plan', make: 'Create a passkey', cc: 'Open Claude sign-in', used: 'has already come in', del: 'Delete my account', yes: 'Delete everything', gone: 'Deleted' },
  es: { plan: 'Ya tengo un plan de Claude', make: 'Crear llave de acceso', cc: 'Conecta Claude', used: 'Ya entraron todas las personas', del: 'Eliminar mi cuenta', yes: 'Eliminar todo', gone: 'Eliminada' } }[lang];
const ends = [], t = { after: (fn) => ends.push(fn) }, t0 = Date.now(), say = (x) => console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} s  ${x}`);
const phone = (o) => phoneOf(t, { origin, to, lang, args: ['--ignore-certificate-errors'], ...o });
// Slower than the rows' own fifteen seconds: a space is made here, and Claude starts in it.
const wait = async (p, what, fn, ...a) => { for (let i = 0; i < 8; i++) { try { return await p.until(what, fn, ...a); } catch (e) { if (i === 7) throw e; } } };
let rc = 0;
try {
  const p = await phone();
  if (verb === 'in') {
    await p.open(`/code#${code}`);
    await p.tap(W.plan); await p.type('.auth-card input', 'Sam Rivera'); await p.shot('rig-name');
    await p.tap(W.make); say('the passkey is made');
    await wait(p, 'the first steps', () => document.querySelector('.fr-steps')); say('the space is up');
    // Claude's own address, out of the program that runs in this person's space.
    const at = await wait(p, 'Claude\'s sign-in', () => [...document.querySelectorAll('a.btn')].map((a) => a.href).find((h) => /^https:\/\/(claude\.(ai|com)|platform\.claude\.com|console\.anthropic\.com)\//.test(h)));
    say(`Connect Claude: ${new URL(at).origin}${new URL(at).pathname}`); await p.shot('rig-connect-claude');
    const q = await phone(); await q.open(`/code#${code}`); await q.says(W.used); await q.shot('rig-second-person'); say('the second person with that code is refused');
    const { cookies } = await p.b.call('Network.getCookies', { urls: [origin] });
    const { credentials } = await p.credentials();
    fs.writeFileSync(KEEP, JSON.stringify({ cookies, credentials }), { mode: 0o600 });
    if (p.threw.length || q.threw.length) throw new Error([...p.threw, ...q.threw].join(' | '));
  } else {
    const k = JSON.parse(fs.readFileSync(KEEP, 'utf8'));
    for (const c of k.cookies) await p.b.call('Network.setCookie', { name: c.name, value: c.value, url: origin, httpOnly: true, secure: true });
    await p.addCredentials(k.credentials);
    await p.open('/delete'); await p.tap(W.del); await p.shot('rig-delete'); await p.tap(W.yes);
    await wait(p, W.gone, (w) => document.body.innerText.includes(w), W.gone); await p.shot('rig-deleted'); say('the page says it is deleted');
  }
} catch (e) { console.log(`  FAIL  ${verb}: ${e.message}`); rc = 1; }
for (const f of ends) await f();
process.exit(rc);
