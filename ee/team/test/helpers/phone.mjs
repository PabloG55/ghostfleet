// A browser of a phone's size with a finger and a passkey of its own (Chrome's virtual authenticator),
// for the rows that walk a page as a person does, and for the installer's rig. `origin` is what the
// page believes it is at; `to` is where that is, host:port.
import fs from 'node:fs';
import path from 'node:path';
import { launch, sleep } from '../../../../lib/browser.mjs';

export async function phoneOf(t, { origin, to, lang = 'en', width = 390, height = 844, passkeys = true, before = '', args = [], shots = process.env.SHOTS || '' }) {
  const { hostname, port, protocol } = new URL(origin);
  const b = await launch({ width, height, scale: 2, mobile: true, cspRow: false, args: [`--host-resolver-rules=MAP ${hostname}:${port || (protocol === 'https:' ? 443 : 80)} ${to}`, `--lang=${lang}`, ...args] });
  t.after(() => b.close());
  const threw = [];
  b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') threw.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text); });
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await b.call('Emulation.setLocaleOverride', { locale: lang === 'es' ? 'es-EC' : 'en-US' });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    Object.defineProperty(navigator, 'languages', { get: () => ${JSON.stringify(lang === 'es' ? ['es-EC', 'es'] : ['en-US', 'en'])} });
    Object.defineProperty(navigator, 'language', { get: () => ${JSON.stringify(lang === 'es' ? 'es-EC' : 'en-US')} });
    navigator.share = async (d) => { window.__shared = d; };
    ${passkeys ? '' : 'delete window.PublicKeyCredential;'}
    ${before}` });
  await b.call('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await b.call('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  let n = 0;
  // Where a walk stops to be looked at, picture or not, nothing may be wider than the phone. The page scrolls inside
  // .main, so the document's own width stays right however far something sticks out of it.
  const shot = async (name) => {
    const wide = await b.evaluate(() => [document.documentElement, ...document.querySelectorAll('.main, .modal-body')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => `${e.className || e.tagName}: ${e.scrollWidth} of ${e.clientWidth}`).join(', '));
    if (wide) throw new Error(`${name} is wider than the phone (${wide})`);
    if (!shots) return;
    await sleep(350);
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${lang}-${String(++n).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
  };
  const until = async (what, fn, ...args) => {
    for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...args).catch(() => null); if (v) return v; await sleep(100); }
    throw new Error(`waited 15s for ${what}; the page says: ${await b.evaluate(() => document.body.innerText.slice(0, 400))} ${threw.join(' | ')}`);
  };
  const says = (words) => until(`"${words}"`, (w) => document.body.innerText.includes(w), words);
  // A finger on the middle of it, after it has been scrolled to: a button under the fold is one a person has to find.
  // A sheet slides up as it opens, so the place is read until it stays the same.
  const tap = async (words) => {
    let was = null;
    const at = await (async () => { for (;;) { const now = await find(words); if (was && now.x === was.x && now.y === was.y) return now; was = now; await sleep(80); } })();
    await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(120);
    return at;
  };
  const find = (words) => until(`a button "${words}"`, (w) => {
    const el = [...document.querySelectorAll('button, a')].filter(x => (x.innerText || '').trim() === w && !x.disabled && x.getClientRects().length).at(-1);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
  }, words);
  const type = async (sel, text) => {
    await until(sel, (q) => { const el = document.querySelector(q); if (!el) return false; el.focus(); el.select?.(); return true; }, sel);
    await b.call('Input.insertText', { text });
    await sleep(60);
  };
  const open = (p) => b.call('Page.navigate', { url: `${origin}${p}` });
  const where = () => b.evaluate(() => location.href);
  // The passkeys this phone made, to give to the same phone opened again.
  const credentials = () => b.call('WebAuthn.getCredentials', { authenticatorId });
  const addCredentials = async (list) => { for (const credential of list) await b.call('WebAuthn.addCredential', { authenticatorId, credential }); };
  return { b, shot, credentials, addCredentials, until, says, tap, type, open, where, threw, text: () => b.evaluate(() => document.body.innerText) };
}
