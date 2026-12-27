// THE PERMISSION DIALOG'S CARDS, DRAWN FROM THE DEMO DATA (web/fixtures/asks.json), in a headless
// Chrome at 390x844 (a phone: a bottom sheet) and 1280x800 (a desk: a centred modal). Each card in
// it is the chat's own PromptCard, whose refusal line (.ask-said) keeps two empty lines in the chat
// so a line appearing there moves no answer under the finger. In the dialog that empty pair was a
// 56px hole between the last answer and "This runs on your computer", on every card. What it holds:
//   - in the dialog, the note sits right under the last answer, on every card;
//   - an answer the fixture refuses is still said in the dialog's card, under the answers;
//   - the chat's own card (a session's dialog, the bypass consent) still keeps its two lines empty.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (dialog-<width>.png), if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import EN from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, String(want), String(got)].join('\x1f'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const srv = await serveDir(WEB);
let b = null;
try {
  for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) {
    b = await launch({ width: w, height: h, scale: 2, mobile });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
    const still = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // A clean page each time, in English, past the lock; `refusal` makes the fixture refuse answers.
    const load = async (refusal = '') => {
      await b.call('Page.navigate', { url: srv.base + '/' });
      await until(() => document.readyState === 'complete');
      await b.evaluate((n) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en');
        if (n) localStorage.setItem('gf.fixture.answerRefusal', n); return true; }, refusal);
      await b.call('Page.navigate', { url: srv.base + '/' });
      const lock = esc(en['lock.bypass']);
      await until((r) => [...document.querySelectorAll('.auth-card button')].some(e => new RegExp(r, 'i').test(e.textContent)), lock);
      await b.evaluate((r) => { [...document.querySelectorAll('.auth-card button')].find(e => new RegExp(r, 'i').test(e.textContent))?.click(); return true; }, lock);
      await until(() => !!document.querySelector('.app'));
    };
    // The sea's folded line, tapped: resolves once the dialog shows its cards and is still.
    const openAsks = async () => {
      if (!await until(() => !!document.querySelector('.asks-fold'))) return false;
      await b.evaluate(() => { document.querySelector('.asks-fold').click(); return true; });
      const ok = !!await until(() => !!document.querySelector('[role=dialog] .asks-item .ask.permission .opt'));
      if (ok) await still();
      return ok;
    };
    const cards = () => b.evaluate(() => [...document.querySelectorAll('[role=dialog] .asks-item .ask.permission')].map(a => {
      const last = [...a.querySelectorAll('.ask-opts .opt')].at(-1), note = a.querySelector(':scope > p.muted.small'), said = a.querySelector('.ask-said');
      return { gap: last && note ? Math.round(note.getBoundingClientRect().top - last.getBoundingClientRect().bottom) : null,
               said: said ? said.textContent.trim() : null, saidH: said ? Math.round(said.getBoundingClientRect().height) : null };
    }));

    await load();
    const opened = await openAsks();
    is(`${w}: the folded line opens the permission dialog`, true, opened);
    if (opened) {
      const c = await cards();
      // The flex gap between them is 10px; the empty pair of lines made it 56.
      is(`${w}: in the dialog, the note sits right under the last answer on every card`, 'yes',
         c.length >= 1 && c.every(x => x.gap !== null && x.gap <= 12) ? 'yes' : `no: ${c.map(x => x.gap + 'px').join(', ') || 'no cards'}`);
      if (shots) { await sleep(300); const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `dialog-${w}.png`), Buffer.from(data, 'base64')); }
    }

    // A refused answer, in the dialog: the line is still there to say so.
    await load('other');
    if (await openAsks()) {
      // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
      await until(() => document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.getAttribute('aria-disabled') !== 'true');
      await b.evaluate(() => { document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.click(); return true; });
      const said = await until(() => { const s = document.querySelector('[role=dialog] .asks-item .ask-said'); const t = s?.textContent.trim();
        return t ? { t, h: Math.round(s.getBoundingClientRect().height) } : null; });
      is(`${w}: a refused answer in the dialog is said in its card, under the answers`, 'yes',
         said && said.h > 0 ? 'yes' : `no: ${said ? `a ${said.h}px line` : 'no line'}`);
    } else is(`${w}: a refused answer in the dialog is said in its card, under the answers`, 'yes', 'no: the dialog did not open');
    // One that may have been taken is not said as one that did not arrive, which asks for a second tap: that
    // tap could answer the next question.
    await load('unknown');
    const unsure = await openAsks() && await until(() => document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.getAttribute('aria-disabled') !== 'true')
      && await b.evaluate(() => { document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.click(); return true; })
      && await until(() => document.querySelector('[role=dialog] .asks-item .ask-said')?.textContent.trim() || null);
    is(`${w}: ...and one that nobody can say was taken is said as that`, EN['sess.answerUnknown'], unsure || 'no line');

    // The chat's own card keeps its two lines: the bypass consent a starting worker is stopped on.
    await load();
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/rate-limit'; return true; });
    const kept = await until(() => { const s = document.querySelector('[role=dialog] .ask .ask-said');
      return s && !s.closest('.asks-item') ? { t: s.textContent.trim(), h: Math.round(s.getBoundingClientRect().height) } : null; });
    is(`${w}: the chat's own card still keeps its refusal line's room, empty`, 'yes',
       kept && kept.t === '' && kept.h >= 30 ? 'yes' : `no: ${kept ? `${kept.h}px, "${kept.t}"` : 'no card'}`);

    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
