// CLAUDE'S BYPASS CONSENT, DRAWN FROM THE DEMO DATA (web/fixtures), in a headless Chrome. Two
// sessions in the fixtures are stopped on it, each as a captured pane with the prompt the server's
// detector reads from that pane: a worker that is still starting (acme-api/rate-limit), where a
// real one meets the consent at launch, and a ghost (amber-otter). Nothing in the page is stubbed,
// so this is the card a person sees on the demo backend, not one a row put on screen.
// What it holds, at 390 and 360 (a phone) and 1280x800 (a desk), in English and Spanish:
//   - each fixture's prompt is still what lib/permission-dialog.mjs reads from its pane, so the
//     demo cannot drift from the real screen;
//   - the card opens by itself, as a bottom sheet on a phone and a centred modal on a desk;
//   - it says what the choice means, in the page's language and not the scraped link; a ghost's
//     names the ghost, a worker's names Claude;
//   - "Read more about this" is a link to Claude's own page about it;
//   - the two answers have the same weight: one class, one style, one size, and neither is focused
//     or ringed, so the card leans toward neither. Nothing is chosen for the person;
//   - the answers are in the page's language («No, salir», «Sí, acepto»), and tapping yes still
//     sends the option's number, 2, against the prompt's fingerprint: the label is display only.
// And, through a stub that is inert unless a pass switches it on, the two ways a translated label
// could lie: a menu that is NOT the consent, with the same two labels, keeps Claude's words; and a
// consent whose options come in the other order translates each label where it is, so «Sí, acepto»
// is on the option Claude calls "Yes, I accept" and sends that option's number, 1.
// And the answer itself: both answers can be pressed when the card opens (on a fresh machine they
// stayed busy behind a start that was waiting for them: bin/fleet-serve.mjs answerLane), and an
// answer that was refused comes back as a line in the page's language, with the card still open
// and both answers offered again: a menu that did not move to it (the daemon's `unmoved`), or any
// other refusal. The fixture refuses one when gf.fixture.answerRefusal says how (web/api.js).
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<variant>-<width>-<lang>.png), if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import { promptSummary } from '../../lib/permission-dialog.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DOCS = 'https://code.claude.com/docs/en/security';

const ghostName = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures/ghosts.json'), 'utf8')).ghosts.find(g => g.slug === 'amber-otter')?.name;
const VARIANTS = [
  { v: 'worker', file: 'pane-acme-api-rate-limit.json', route: '#/p/acme-api/s/rate-limit', says: (W) => W['sess.bypass.agent'] },
  { v: 'ghost', file: 'pane-ghosts-amber-otter.json', route: '#/ghosts/amber-otter', says: (W) => W['sess.bypass.ghost'].replace('{name}', ghostName) },
];
for (const x of VARIANTS) {
  const f = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', x.file), 'utf8'));
  is(`${x.file}: its prompt is what the detector reads from its pane`, promptSummary(f.pane), f.prompt);
  is(`...and that is the bypass consent`, 'bypass', f.prompt?.screen ?? null);
}

// Switched on per pass by localStorage 'bcc.stub', which every clean page clears: 'plain' takes the
// screen name out of the worker's prompt (a menu that is not the consent, same labels), 'swapped'
// puts its two options in the other order. Off, the page fetches the fixture untouched.
const STUB = `(() => {
  const mode = localStorage.getItem('bcc.stub');
  if (!mode) return;
  const real = window.fetch;
  window.fetch = async function (input, init) {
    const r = await real.call(this, input, init);
    if (!/pane-acme-api-rate-limit\\.json/.test(String(input && input.url || input)) || !r.ok) return r;
    const j = await r.clone().json();
    if (mode === 'plain') { delete j.prompt.screen; j.prompt.fingerprint = 'not-the-consent'; }
    if (mode === 'swapped') { j.prompt.options = [{ n: '1', label: 'Yes, I accept' }, { n: '2', label: 'No, exit' }]; j.prompt.fingerprint = 'consent-swapped'; }
    return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  };
})();`;

const srv = await serveDir(WEB);
let b = null;
try {
  for (const [w, h, mobile] of [[390, 844, true], [360, 780, true], [1280, 800, false]]) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile }));
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
    // A clean page each time: save() restores the last screen, and the language is read once, at
    // load. Resolves once the chat's dialog is open and still.
    const open = async (W, lang, route, stub = '', refusal = '') => {
      await b.call('Page.navigate', { url: srv.base + '/' });
      await until(() => document.readyState === 'complete');
      await b.evaluate((l, s, n) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', l); if (s) localStorage.setItem('bcc.stub', s);
        if (n) localStorage.setItem('gf.fixture.answerRefusal', n); return true; }, lang, stub, refusal);
      await b.call('Page.navigate', { url: srv.base + '/' });
      const lock = esc(W['lock.bypass']);
      await until((r) => [...document.querySelectorAll('.auth-card button')].some(e => new RegExp(r, 'i').test(e.textContent)), lock);
      await b.evaluate((r) => { [...document.querySelectorAll('.auth-card button')].find(e => new RegExp(r, 'i').test(e.textContent))?.click(); return true; }, lock);
      await until(() => !!document.querySelector('.app'));
      await b.evaluate((r) => { location.hash = r; return true; }, route);
      const opened = !!await until(() => !!document.querySelector('[role=dialog] .ask'));
      if (opened) await b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
      return opened;
    };
    const labels = () => b.evaluate(() => [...document.querySelectorAll('[role=dialog] .ask .opt')].map(o => o.textContent.trim().replace(/^\d+\s*/, '')));
    // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
    const ready = () => until(() => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')]; return o.length > 0 && o.every(x => x.getAttribute('aria-disabled') !== 'true'); });
    // Taps the answer that reads `label` and returns what the app sent: [text, no_enter, expect].
    // The demo backend records every call it would have made (web/api.js auditLog), newest first.
    const tap = async (label) => {
      await ready();
      const hit = await b.evaluate((l) => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.textContent.trim().replace(/^\d+\s*/, '') === l); o?.click(); return !!o; }, label);
      if (!hit) return `no answer reads ${label}`;
      return await until(async () => { const a = (await import(location.origin + '/api.js')).auditLog().find(r => r.tool === 'fleet_answer')?.args;
        return a ? [a.text, a.no_enter, a.expect] : null; }) || 'nothing was sent';
    };
    for (const lang of ['en', 'es']) {
      const W = lang === 'es' ? es : en;
      for (const x of VARIANTS) {
        const n = `${w} ${lang}, a ${x.v}'s chat`;
        const opened = await open(W, lang, x.route);
        is(`${n}: the consent in the demo data opens a dialog by itself`, true, opened);
        if (!opened) continue;
        const fp = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', x.file), 'utf8')).prompt?.fingerprint;
        const m = await b.evaluate(() => {
          const d = document.querySelector('[role=dialog]'), r = d.getBoundingClientRect(), ask = d.querySelector('.ask');
          const a = ask.querySelector('a[target=_blank]');
          const opts = [...ask.querySelectorAll('.opt')].map(o => {
            const s = getComputedStyle(o), q = o.getBoundingClientRect();
            return { look: [o.className, s.backgroundColor, s.color, s.borderTopWidth, s.borderTopStyle, s.borderTopColor, s.fontWeight, s.fontSize,
                            s.boxShadow, s.outlineStyle, Math.round(q.width), Math.round(q.height)].join(' '),
                     lit: document.activeElement === o || o.matches(':focus-visible') || o.getAttribute('aria-selected') === 'true', on: !o.disabled,
                     seen: q.top >= 0 && q.bottom <= innerHeight && q.left >= 0 && q.right <= innerWidth, label: o.textContent.trim() };
          });
          return { sheet: Math.abs(r.bottom - innerHeight) < 2 && Math.abs(r.width - innerWidth) < 2,
                   centred: Math.abs(r.x + r.width / 2 - innerWidth / 2) < 2 && Math.abs(r.y + r.height / 2 - innerHeight / 2) < 2,
                   says: ask.querySelector('.ask-q')?.textContent.trim() || '', url: /https?:\/\//.test(ask.innerText),
                   link: a ? [a.textContent.trim(), a.getAttribute('href')] : null, opts };
        });
        is(mobile ? `${n}: ...as a bottom sheet` : `${n}: ...as a centred modal`, true, mobile ? m.sheet : m.centred);
        is(`${n}: ...saying what it means, in the page's language, and not the scraped link`, [x.says(W), false], [m.says, m.url]);
        is(`${n}: ...with the link to read more`, [W['sess.bypass.more'], DOCS], m.link);
        is(`${n}: ...over both answers, in the page's language and on screen`, [W['sess.bypass.no'], W['sess.bypass.yes'], true],
           [...m.opts.map(o => o.label.replace(/^\d+\s*/, '')), m.opts.every(o => o.seen)]);
        is(`${n}: ...both of which can be pressed`, [true, true], m.opts.map(o => o.on));
        is(`${n}: ...which carry the same weight, and neither is lit`, 'the same',
           m.opts.length === 2 && m.opts[0].look === m.opts[1].look && !m.opts.some(o => o.lit) ? 'the same' : m.opts.map(o => `${o.look}${o.lit ? ' (lit)' : ''}`).join(' | '));
        if (shots) {
          const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `${x.v}-${w}-${lang}.png`), Buffer.from(data, 'base64'));
        }
        is(`${n}: ...and tapping ${W['sess.bypass.yes']} sends option 2, by its number`, ['2', true, fp], await tap(W['sess.bypass.yes']));
      }
    }
    // Where a translated label could lie, in Spanish, where it would show.
    const ne = `${w} es`;
    const plain = await open(es, 'es', VARIANTS[0].route, 'plain');
    is(`${ne}: a menu that is not the consent, with the same labels, opens`, true, plain);
    if (plain) is(`${ne}: ...and keeps Claude's own words`, [DOCS, 'No, exit', 'Yes, I accept'],
                  [await b.evaluate(() => document.querySelector('[role=dialog] .ask-q')?.textContent.trim() || ''), ...await labels()]);
    const swapped = await open(es, 'es', VARIANTS[0].route, 'swapped');
    is(`${ne}: the consent with its options in the other order opens`, true, swapped);
    if (swapped) {
      is(`${ne}: ...each label translated where it is`, [es['sess.bypass.yes'], es['sess.bypass.no']], await labels());
      is(`${ne}: ...and ${es['sess.bypass.yes']} sends that option's number, 1`, ['1', true, 'consent-swapped'], await tap(es['sess.bypass.yes']));
    }
    // A REFUSED ANSWER, in Spanish, where English would show: the line is the page's, never
    // fleet-answer's sentence; the card stays open on the same consent; both answers come back.
    for (const [refusal, key] of [['unmoved', 'sess.answerUnmoved'], ['unknown', 'sess.answerUnknown'], ['lost', 'sess.answerUnknown'], ['page', 'sess.answerUnknown'], ['refused', 'sess.answerRefused']]) {
      const rn = `${ne}, an answer the fixture refuses (${refusal})`;
      const up = await open(es, 'es', VARIANTS[1].route, '', refusal);
      is(`${rn}: the consent opens`, true, up);
      if (!up) continue;
      // Where everything in the card stands, before and after: the line has its room already.
      const place = () => b.evaluate(() => [...document.querySelectorAll('[role=dialog], [role=dialog] .ask-q, [role=dialog] .ask a, [role=dialog] .ask .opt')]
        .map(e => Math.round(e.getBoundingClientRect().top)).join(' '));
      const before = await place();
      await ready();
      await b.evaluate((l) => { [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.textContent.trim().replace(/^\d+\s*/, '') === l)?.click(); return true; }, es['sess.bypass.yes']);
      // The first line that appears, and where: in the card, or in a toast (which goes by itself).
      const line = await until(() => { const c = document.querySelector('[role=dialog] .ask .ask-said')?.textContent.trim();
        const toast = [...document.querySelectorAll('.toast')].map(x => x.textContent.trim()).filter(Boolean).join(' | ');
        return c ? `in the card: ${c}` : toast ? `in a toast: ${toast}` : null; });
      const after = await until(() => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')]; return o.length === 2 && o.every(x => !x.disabled) ? o.length : 0; });
      is(`${rn}: says it in the card, in the page's words`, `in the card: ${es[key]}`, line || 'no line');
      is(`${rn}: ...with none of fleet-answer's words`, false, /fleet-answer|Enter was NOT|is not selected|no pane/i.test(line || ''));
      is(`${rn}: ...and the card is still open, both answers offered again`, 2, after || 0);
      is(`${rn}: ...and nothing in it moved`, before, await place());
      if (shots) {
        await sleep(300);
        const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shots, `refused-${refusal}-${w}-es.png`), Buffer.from(data, 'base64'));
      }
    }
    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
