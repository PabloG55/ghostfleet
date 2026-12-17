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
//     or ringed, so the card leans toward neither. Nothing is chosen for the person.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<variant>-<width>-<lang>.png), if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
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

const srv = await serveDir(WEB);
let b = null;
try {
  for (const [w, h, mobile] of [[390, 844, true], [360, 780, true], [1280, 800, false]]) {
    b = await launch({ width: w, height: h, scale: 2, mobile });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
    for (const lang of ['en', 'es']) {
      const W = lang === 'es' ? es : en;
      for (const x of VARIANTS) {
        const n = `${w} ${lang}, a ${x.v}'s chat`;
        // A clean page each time: save() restores the last screen, and the language is read once,
        // at load.
        await b.call('Page.navigate', { url: srv.base + '/' });
        await until(() => document.readyState === 'complete');
        await b.evaluate((l) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', l); return true; }, lang);
        await b.call('Page.navigate', { url: srv.base + '/' });
        const lock = esc(W['lock.bypass']);
        await until((r) => [...document.querySelectorAll('.auth-card button')].some(e => new RegExp(r, 'i').test(e.textContent)), lock);
        await b.evaluate((r) => { [...document.querySelectorAll('.auth-card button')].find(e => new RegExp(r, 'i').test(e.textContent))?.click(); return true; }, lock);
        await until(() => !!document.querySelector('.app'));
        await b.evaluate((r) => { location.hash = r; return true; }, x.route);
        const opened = !!await until(() => !!document.querySelector('[role=dialog] .ask'));
        is(`${n}: the consent in the demo data opens a dialog by itself`, true, opened);
        if (!opened) continue;
        await b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
          .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
        const m = await b.evaluate(() => {
          const d = document.querySelector('[role=dialog]'), r = d.getBoundingClientRect(), ask = d.querySelector('.ask');
          const a = ask.querySelector('a[target=_blank]');
          const opts = [...ask.querySelectorAll('.opt')].map(o => {
            const s = getComputedStyle(o), q = o.getBoundingClientRect();
            return { look: [o.className, s.backgroundColor, s.color, s.borderTopWidth, s.borderTopStyle, s.borderTopColor, s.fontWeight, s.fontSize,
                            s.boxShadow, s.outlineStyle, Math.round(q.width), Math.round(q.height)].join(' '),
                     lit: document.activeElement === o || o.matches(':focus-visible') || o.getAttribute('aria-selected') === 'true',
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
        is(`${n}: ...over both answers, on screen`, ['No, exit', 'Yes, I accept', true],
           [...m.opts.map(o => o.label.replace(/^\d+\s*/, '')), m.opts.every(o => o.seen)]);
        is(`${n}: ...which carry the same weight, and neither is lit`, 'the same',
           m.opts.length === 2 && m.opts[0].look === m.opts[1].look && !m.opts.some(o => o.lit) ? 'the same' : m.opts.map(o => `${o.look}${o.lit ? ' (lit)' : ''}`).join(' | '));
        if (shots) {
          const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `${x.v}-${w}-${lang}.png`), Buffer.from(data, 'base64'));
        }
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
