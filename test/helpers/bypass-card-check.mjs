// CLAUDE'S BYPASS CONSENT, DRAWN FROM THE DEMO DATA (web/fixtures), in a headless Chrome. Two
// sessions in the fixtures are stopped on it, each as a captured pane with the prompt the server's
// detector reads from that pane: a worker that is still starting (acme-api/rate-limit), where a
// real one meets the consent at launch, and a ghost (amber-otter). Nothing in the page is stubbed,
// so this is the card a person sees on the demo backend, not one a row put on screen.
// What it holds, at 390 (a phone) and 1280x800 (a desk), in English and Spanish, and at 360, the narrowest phone, the three
// chats in Spanish, the longest words. A new ghost's consent, put away and asked again, is played twice: at 1280 in
// English, and at 360 in Spanish, where a notice has the least room beside the answers:
//   - each fixture's prompt is still what lib/permission-dialog.mjs reads from its pane, so the
//     demo cannot drift from the real screen;
//   - the card opens by itself, as a bottom sheet on a phone and a centred modal on a desk;
//   - it says what the choice means, in the page's language and not the scraped link; a ghost's
//     names the ghost, a worker's names Claude;
//   - "Read more about this" is a link to Claude's own page about it;
//   - the two answers have the same weight: one class, one style, one size, and neither is focused
//     or ringed, so the card leans toward neither. Nothing is chosen for the person;
//   - what a Yes makes the person answer for is said in the page's language too, right above Claude's words;
//   - Claude's own warning stands under that, whole, as Claude wrote it, on screen and marked as English;
//   - the answers are in the page's language («No, salir», «Sí, acepto») with Claude's own under them
//     where they differ, and tapping yes still sends the option's number, 2, against the prompt's
//     fingerprint: the label is display only;
//   - a ghost's says what a No does and how it is started later, and ends there: a refused answer's line takes the
//     same place, and is brought into sight in a card taller than the screen;
//   - in a person's space on a Team server a ghost's says three things more, and each is asked of the
//     guard itself here (lib/ghost-guard.mjs decide), as a ghost just made has it: that it works in its
//     folder unasked, and that it stops before it pays, writes to somebody or opens a new site.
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
import { launch, serveDir, sleep, bypassWorker } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import { promptSummary } from '../../lib/permission-dialog.mjs';
import { decide, contextOf } from '../../lib/ghost-guard.mjs';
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
  { v: 'space', file: 'pane-ghosts-amber-otter.json', route: '#/ghosts/amber-otter', stub: 'space', says: (W) => W['sess.bypass.space'].replace('{name}', ghostName),
    more: (W) => [W['sess.bypass.space.alone'], W['sess.bypass.space.asks'].replace('{name}', ghostName)] },
];
// What the space's card says of the ghost, asked of what decides it: a ghost just made, with no switch touched.
{
  const dir = '/home/space/ghosts/amber-otter', ctx = contextOf({ dir, home: '/home/space/ghosts', cwd: dir, runtime: '/home/space/.local/libexec/ghostfleet', ports: ['8787'] });
  const asks = (tool, input) => { const d = decide(tool, input, undefined, ctx); return d.verdict === 'hold' ? d.acts.flatMap(a => a.reasons || []) : [d.verdict]; };
  is('a new ghost works in its folder unasked', ['allow', 'allow', 'allow'], [asks('Write', { file_path: `${dir}/a.md`, content: 'x' }), asks('Bash', { command: 'mkdir -p out && cp a.md out/' }), asks('WebSearch', { query: 'tides' })].flat());
  is('...and stops before it pays', true, asks('mcp__shop__create_payment', { amount: 5 }).includes('money') && asks('Bash', { command: 'curl -X POST https://api.example.com/v1/payments -d amount=5' }).includes('money'));
  is('...before it writes to somebody', true, asks('mcp__mail__send_email', { to: 'a@example.com' }).includes('message') && asks('Bash', { command: 'mail -s hi a@example.com < a.md' }).includes('message'));
  is('...and before it opens a new site', ['host', 'host'], [asks('WebFetch', { url: 'https://example.com', prompt: 'x' }), asks('Bash', { command: 'curl -s https://example.com' })].flat());
}
// In a space the prompt says so, and nowhere else.
{
  const pane = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures/pane-ghosts-amber-otter.json'), 'utf8')).pane, was = process.env.GHOSTFLEET_SPACE;
  process.env.GHOSTFLEET_SPACE = '1'; const there = promptSummary(pane); if (was === undefined) delete process.env.GHOSTFLEET_SPACE; else process.env.GHOSTFLEET_SPACE = was;
  is('the consent read in a space says that it is one, and is the same question', [true, promptSummary(pane).fingerprint], [there.space === true, there.fingerprint]);
}
for (const x of VARIANTS) {
  const f = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', x.file), 'utf8'));
  is(`${x.file}: its prompt is what the detector reads from its pane`, promptSummary(f.pane), f.prompt);
  is(`...and that is the bypass consent`, 'bypass', f.prompt?.screen ?? null);
}

// Switched on per pass by localStorage 'bcc.stub', which every clean page clears: 'plain' takes the
// screen name out of the worker's prompt (a menu that is not the consent, same labels), 'swapped'
// puts its two options in the other order. 'space': the ghost's prompt as a space's server sends it.
// Off, the page fetches the fixture untouched.
const STUB = `(() => {
  const mode = localStorage.getItem('bcc.stub');
  if (!mode) return;
  const real = window.fetch;
  window.fetch = async function (input, init) {
    const r = await real.call(this, input, init);
    // 'round': the ghost as a new one, that stands on the consent, or stopped by its owner's No (window.__no).
    if (mode === 'round' && /ghosts\\.json/.test(String(input && input.url || input)) && r.ok) {
      const j = await r.clone().json(), g = j.ghosts.find(x => x.slug === 'amber-otter'); window.__card ??= g.card;
      g.setup = { step: 'done', from: g.name, name: null, color: 'yellow', role: 'Reads the tide table', at: [1, 2, 3, 4], ...(window.__told ? {} : { begins: true }) };
      Object.assign(g, window.__no ? { card: null, status: 'stopped', opening: { at: 5, why: 'consent', state: 'no' } } : { card: window.__card, status: 'need-you', opening: window.__told ? null : { at: 5, why: 'consent', state: 'asking' } });
      window.__read = (window.__read || 0) + 1;
      return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (mode === 'space' && /pane-ghosts-amber-otter\\.json/.test(String(input && input.url || input)) && r.ok) {
      const j = await r.clone().json(); j.prompt.space = true;
      return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!/pane-acme-api-rate-limit\\.json/.test(String(input && input.url || input)) || !r.ok) return r;
    const j = await r.clone().json();
    if (mode === 'plain') { delete j.prompt.screen; j.prompt.fingerprint = 'not-the-consent'; }
    if (mode === 'swapped') { j.prompt.options = [{ n: '1', label: 'Yes, I accept' }, { n: '2', label: 'No, exit' }]; j.prompt.fingerprint = 'consent-swapped'; }
    return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  };
})();`;

const WAS = 'export async function ghostVerb(', API = fs.readFileSync(path.join(WEB, 'api.js'), 'utf8').replace(WAS, 'export const ghostVerb = (...a) => (window.__verb || ghostVerb0)(...a);\nasync function ghostVerb0(');
is('api.js: the page can answer Start itself', false, API.includes(WAS));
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
    const labels = () => b.evaluate(() => [...document.querySelectorAll('[role=dialog] .ask .opt')].map(o => o.querySelector('b').textContent.trim()));
    // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
    const ready = () => until(() => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')]; return o.length > 0 && o.every(x => x.getAttribute('aria-disabled') !== 'true'); });
    // Taps the answer that reads `label` and returns what the app sent: [text, no_enter, expect].
    // The demo backend records every call it would have made (web/api.js auditLog), newest first.
    const tap = async (label) => {
      await ready();
      const hit = await b.evaluate((l) => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.querySelector('b').textContent.trim() === l); o?.click(); return !!o; }, label);
      if (!hit) return `no answer reads ${label}`;
      return await until(async () => { const a = (await import(location.origin + '/api.js')).auditLog().find(r => r.tool === 'fleet_answer')?.args;
        return a ? [a.text, a.no_enter, a.expect] : null; }) || 'nothing was sent';
    };
    const narrow = w === 360;
    for (const lang of narrow ? ['es'] : ['en', 'es']) {
      const W = lang === 'es' ? es : en;
      for (const x of VARIANTS) {
        const n = `${w} ${lang}, a ${x.v}'s chat`;
        const opened = await open(W, lang, x.route, x.stub);
        const means = `${n}: the consent in the demo data opens a dialog by itself, saying what it means, in the page's language, and not the scraped link`;
        if (!opened) { is(means, [true, x.says(W), false], [false]); continue; }
        const read = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', x.file), 'utf8')).prompt, fp = read?.fingerprint;
        const m = await b.evaluate(() => {
          const d = document.querySelector('[role=dialog]'), r = d.getBoundingClientRect(), ask = d.querySelector('.ask');
          const a = ask.querySelector('a[target=_blank]');
          const opts = [...ask.querySelectorAll('.opt')].map(o => {
            const s = getComputedStyle(o), q = o.getBoundingClientRect();
            return { look: [o.className, s.backgroundColor, s.color, s.borderTopWidth, s.borderTopStyle, s.borderTopColor, s.fontWeight, s.fontSize,
                            s.boxShadow, s.outlineStyle, Math.round(q.width), Math.round(q.height)].join(' '),
                     lit: document.activeElement === o || o.matches(':focus-visible') || o.getAttribute('aria-selected') === 'true', on: !o.disabled,
                     seen: q.top >= 0 && q.bottom <= innerHeight && q.left >= 0 && q.right <= innerWidth, label: o.querySelector('b').textContent.trim(),
                     claude: o.querySelector('small[lang=en]')?.textContent.trim() || '' };
          });
          return { sheet: Math.abs(r.bottom - innerHeight) < 2 && Math.abs(r.width - innerWidth) < 2,
                   centred: Math.abs(r.x + r.width / 2 - innerWidth / 2) < 2 && Math.abs(r.y + r.height / 2 - innerHeight / 2) < 2,
                   says: ask.querySelector('.ask-q')?.textContent.trim() || '', url: /https?:\/\//.test(ask.innerText),
                   link: a ? [a.textContent.trim(), a.getAttribute('href')] : null, opts,
                   claude: [...ask.querySelectorAll('blockquote[lang=en] p')].map(p => p.textContent), about: [...ask.querySelectorAll(':scope > .ask-q ~ p:not(.small, .ask-said, .ask-yours)')].map(p => p.textContent),
                   later: ask.querySelector('.ask-opts ~ .ask-foot > p.small')?.textContent || '',
                   yours: (() => { const y = ask.querySelector('.ask-yours'), q = ask.querySelector('blockquote'); if (!y || !q) return null;
                     return [y.textContent, y.nextElementSibling === q.parentElement, getComputedStyle(y).color !== getComputedStyle(ask.querySelector('.ask-says')).color]; })(),
                   // From the last line that says something to the end of the card, less the card's own padding.
                   strip: (() => { const w = document.createTreeWalker(ask, NodeFilter.SHOW_TEXT); let end = 0;
                     while (w.nextNode()) { if (!w.currentNode.data.trim()) continue; const g = document.createRange(); g.selectNodeContents(w.currentNode); end = Math.max(end, g.getBoundingClientRect().bottom); }
                     return Math.round(ask.getBoundingClientRect().bottom - parseFloat(getComputedStyle(ask).paddingBottom) - end); })(),
                   behind: document.querySelector('.ghost-head .ghost-st')?.textContent.trim() || '',
                   quote: (() => { const q = ask.querySelector('blockquote')?.getBoundingClientRect(); return !!q && q.height > 40 && q.top >= 0 && q.bottom <= innerHeight; })() };
        });
        is(means, [true, x.says(W), false], [opened, m.says, m.url]);
        is(mobile ? `${n}: ...as a bottom sheet` : `${n}: ...as a centred modal`, true, mobile ? m.sheet : m.centred);
        is(`${n}: ...with Claude's own warning under it, whole and on screen`, [read.says, true], [m.claude, m.quote]);
        is(`${n}: ...what is around it, in a space and nowhere else`, x.more ? x.more(W) : [], m.about);
        is(`${n}: ...and what a No does, where a ghost is asked about`, x.v === 'worker' ? '' : W['sess.bypass.later'].replace('{name}', ghostName), m.later);
        is(`${n}: ...and above Claude's words, what a Yes makes the person answer for, not dim`, [W['sess.bypass.yours'], true, true], m.yours);
        if (x.v !== 'worker') is(`${n}: ...and the card ends where its words end`, 'yes', m.strip >= 0 && m.strip <= 6 ? 'yes' : `${m.strip}px of nothing`);
        if (x.v !== 'worker') is(`${n}: ...and the ghost behind it is said to wait for its owner`, W['ghosts.waiting'], m.behind);
        is(`${n}: ...with the link to read more`, [W['sess.bypass.more'], DOCS], m.link);
        is(`${n}: ...over both answers, in the page's language and on screen, both of which can be pressed`, [W['sess.bypass.no'], W['sess.bypass.yes'], true, [true, true]],
           [...m.opts.map(o => o.label), m.opts.every(o => o.seen), m.opts.map(o => o.on)]);
        is(`${n}: ...and in Claude's, where those are other words`, lang === 'en' ? ['', ''] : ['No, exit', 'Yes, I accept'], m.opts.map(o => o.claude));
        is(`${n}: ...which carry the same weight, and neither is lit`, 'the same',
           m.opts.length === 2 && m.opts[0].look === m.opts[1].look && !m.opts.some(o => o.lit) ? 'the same' : m.opts.map(o => `${o.look}${o.lit ? ' (lit)' : ''}`).join(' | '));
        if (shots) {
          await ready();
          const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `${x.v}-${w}-${lang}.png`), Buffer.from(data, 'base64'));
        }
        is(`${n}: ...and tapping ${W['sess.bypass.yes']} sends option 2, by its number`, ['2', true, fp], await tap(W['sess.bypass.yes']));
      }
    }
    if (!narrow) {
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
        await b.evaluate((l) => { [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.querySelector('b').textContent.trim() === l)?.click(); return true; }, es['sess.bypass.yes']);
        // The first line that appears, and where: in the card, or in a toast (which goes by itself).
        const line = await until(() => { const c = document.querySelector('[role=dialog] .ask .ask-said')?.textContent.trim();
          const toast = [...document.querySelectorAll('.toast')].map(x => x.textContent.trim()).filter(Boolean).join(' | ');
          return c ? `in the card: ${c}` : toast ? `in a toast: ${toast}` : null; });
        const after = await until(() => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')]; return o.length === 2 && o.every(x => !x.disabled) ? o.length : 0; });
        is(`${rn}: says it in the card, in the page's words`, `in the card: ${es[key]}`, line || 'no line');
        is(`${rn}: ...with none of fleet-answer's words`, false, /fleet-answer|Enter was NOT|is not selected|no pane/i.test(line || ''));
        is(`${rn}: ...and the card is still open, both answers offered again`, 2, after || 0);
        is(`${rn}: ...and nothing in it moved`, before, await place());
        is(`${rn}: ...in the place of what a No does`, 'hidden', await b.evaluate(() => { const p = document.querySelector('[role=dialog] .ask-foot > p.small'); return p ? getComputedStyle(p).visibility : 'not there'; }));
        if (shots) {
          await sleep(300);
          const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `refused-${refusal}-${w}-es.png`), Buffer.from(data, 'base64'));
        }
      }
    }
    // The longest card, a space's in Spanish: on a small phone its end is below the edge, and the line is there.
    // At 360 too: with the card never scrolled to that line, this row at that width is the only one that goes red.
    if (await open(es, 'es', VARIANTS[2].route, 'space', 'unmoved')) {
      await ready();
      await b.evaluate((l) => { [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.querySelector('b').textContent.trim() === l)?.click(); return true; }, es['sess.bypass.yes']);
      await until(() => !!document.querySelector('[role=dialog] .ask .ask-said')?.textContent.trim()); await sleep(200);
      is(`${w} es, a space's card with a refused answer: the line that says so is on screen, and the answers with it`, [true, true], await b.evaluate(() => {
        const seen = (e) => { const q = e.getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight; };
        return [seen(document.querySelector('[role=dialog] .ask .ask-said')), [...document.querySelectorAll('[role=dialog] .ask .opt')].every(seen)]; }));
    } else is(`${w} es, a space's card with a refused answer opens`, true, false);
    // ANSWERED NO, AND STARTED AGAIN: the same question to the letter, asked anew. The page had shown that one, so it
    // stayed under a button. Put away and still asked, it does stay there, whatever is read meanwhile.
    // Start is the page's own button, and the one call the demo backend does not take: answered by the page here
    // (window.__verb), as the server answers when the start ended on the question.
    b.onEvent((m, p) => { if (m === 'Fetch.requestPaused') b.call('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }],
      body: Buffer.from(API).toString('base64') }).catch(() => {}); });
    await bypassWorker(b); await b.call('Network.setCacheDisabled', { cacheDisabled: true });
    await b.call('Fetch.enable', { patterns: [{ urlPattern: '*/api.js*' }] });
    for (const lang of narrow ? ['es'] : mobile ? [] : ['en']) {
      const W = lang === 'es' ? es : en, n = `${w} ${lang}, a new ghost`;
      const start = async () => !!await until((s) => { const x = [...document.querySelectorAll('.ghost-stopped button')].find(o => o.textContent.trim() === s && !o.disabled); x?.click(); return !!x; }, W['ghosts.start']);
      const noticed = () => b.evaluate(() => [...document.querySelectorAll('.toast')].some(x => x.textContent.includes('NOTICE')));
      const dialog = () => b.evaluate(() => !!document.querySelector('[role=dialog] .ask'));
      // THE PAGE IS ASKED TO READ AT ONCE, as it does when it is looked at again with its last answer older than its
      // period (ui.jsx usePoll, 4 s for the ghosts): for the length of that one event its clock is 5 s on.
      const look = () => b.evaluate(() => { const real = Date.now; Date.now = () => real.call(Date) + 5000; try { document.dispatchEvent(new Event('visibilitychange')); } finally { Date.now = real; } return true; });
      const soon = async (fn, ...a) => { for (let i = 0; i < 150; i++) { await look(); const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
      const reads = async () => { const at = await b.evaluate(() => window.__read || 0); return !!await soon((was) => (window.__read || 0) > was + 1, at); };
      const last = () => b.evaluate(() => [...document.querySelectorAll('[data-k="intro-3"]')].map(x => x.textContent).join(' '));
      is(`${n}: the consent opens by itself`, true, await open(W, lang, '#/ghosts/amber-otter', 'round'));
      is(`${n}: ...and behind it, it says that it starts once that is answered`, [true, false], [(await last()).includes(W['ghosts.intro.afterAnswer']), (await last()).includes(W['ghosts.intro.doneTask'])]);
      await ready(); await b.evaluate(() => { document.querySelector('[role=dialog] .modal-close, [role=dialog] [data-close], [role=dialog] button[aria-label]')?.click(); return true; });
      await until(() => !document.querySelector('[role=dialog] .ask'));
      is(`${n}: put away, it stays away while the same one is asked`, [true, false], [await reads(), await dialog()]);
      await b.evaluate(() => { window.__no = true; return true; });
      const stopped = await soon((s) => document.querySelector('.ghost-stopped')?.textContent.includes(s), W['ghosts.saidNo']);
      is(`${n}: its owner's No: stopped, and it says why`, [true, false], [!!stopped, await dialog()]);
      // The start that ended on the question comes back when the row says so (window.__answer).
      await b.evaluate(() => { window.__verb = (verb) => (verb !== 'start' ? Promise.reject(new Error('not here')) : new Promise(res => { window.__answer = () => { window.__no = false; res({ ok: true, started: false, text: 'NOTICE', ghost: { opening: { at: 6, why: 'consent', state: 'asking' } } }); }; })); return true; });
      const left = await start() && await until(() => !!window.__answer); await b.evaluate(() => { location.hash = '#/p/acme-api'; return true; });
      await until(() => !document.querySelector('.ghost-chat')); await b.evaluate(() => { window.__answer(); window.__answer = null; window.__no = true; return true; });
      is(`${n}: started, and its page left before it came to the question: its owner is told`, [true, true], [!!left, !!await until(() => [...document.querySelectorAll('.toast')].some(x => x.textContent.includes('NOTICE')))]);
      await until(() => !document.querySelector('.toast')); await b.evaluate(() => { location.hash = '#/ghosts/amber-otter'; return true; });
      const again = await start() && await until(() => !!window.__answer); await b.evaluate(() => { window.__answer(); return true; });
      is(`${n}: started again, the same question opens by itself again`, [true, true], [!!again, !!await until(() => !!document.querySelector('[role=dialog] .ask'))]);
      let over = await noticed(); for (let i = 0; i < 10; i++) { await sleep(100); over ||= await noticed(); }
      is(`${n}: ...and no notice about it lies over its answers`, false, over);
      await b.evaluate(() => { window.__told = true; return true; });
      is(`${n}: told what it was made for, it says that it is on it`, true, !!await soon((s) => [...document.querySelectorAll('[data-k="intro-3"]')].some(x => x.textContent.includes(s)), W['ghosts.intro.doneTask']));
    }
    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
