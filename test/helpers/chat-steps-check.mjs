// WHAT AN AGENT IS DOING, STEP BY STEP (web/ui/steps.js, session.jsx Thinking and StepsSheet,
// bin/fleet-read's `steps` and `live`). Two halves, one row per line, name \x1f want \x1f got:
//
//   1. THE WORDS, from the module the chat draws with. A ghost's step is plain words that carry no
//      command, no path and no tool input beyond a web search's own words and a page's host,
//      asked of every kind of tool there is and one nobody has worded; the detector is shown to
//      catch the worker's line for the very same calls, so a test that cannot see a leak is not
//      what passes here. A worker's step is the call as the pane heads it, command and all.
//   2. THE SCREEN, the real client in a real browser over web/fixtures, at 390 and 360 with touch
//      and at 1280, in English and Spanish: the live line beside the ship says the step and its
//      number (a worker's call, a ghost's plain words); the row is as tall with a long step, a
//      short one and none, the long one stays one line, and the message above it does not move;
//      the "N steps" link is on every answer that had steps and on no other, in the header row it
//      already had, in a ghost's chat, a worker's and a lead's; and it opens the list as a sheet,
//      numbered, in that chat's voice.
//
// The fixtures are read for what they say rather than restated here, so the answers that carry
// steps are the ones the demo data gives steps to, wherever it puts them next.
//
// argv: [web dir] [shots dir]. With a shots dir, it photographs each screen it checks.
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { setLangSource, translate } from '../../web/ui/i18n.js';
import { plainStep, realStep, stepLabel, liveLine, LABEL_MAX } from '../../web/ui/steps.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const W = { en, es };

// ── 1. the words ──────────────────────────────────────────────────────────────────────────────
// Every kind steps.js knows, a connector, one of fleet's own tools, and a tool nobody has worded.
const CALLS = [
  { tool: 'Bash', arg: 'rm -rf /home/owner/ghosts/amber-otter/drafts' },
  { tool: 'Bash', arg: 'curl -s https://api.example.com/v1/invoices?key=abc123' },
  { tool: 'Read', arg: '/home/owner/ghosts/amber-otter/notes.md' },
  { tool: 'Edit', arg: 'src/http/backoff.ts' },
  { tool: 'Write', arg: 'SUMMARY.md' },
  { tool: 'Grep', arg: 'Retry-After' },
  { tool: 'Glob', arg: 'docs/**/*.md' },
  { tool: 'Task', arg: 'Find every reader of the old backoff column' },
  { tool: 'Agent', arg: 'Draft the weekly summary routine' },
  { tool: 'TodoWrite', arg: 'Draft the reply to the venue' },
  { tool: 'Skill', arg: 'pdf' },
  { tool: 'AskUserQuestion', arg: 'Which venue should I book?' },
  { tool: 'mcp__claude_ai_acme_docs__search', arg: 'head count Saturday' },
  { tool: 'mcp__ghostfleet__fleet_send', arg: 'master please merge' },
  { tool: 'WebFetch', arg: 'https://www.example.com/events/saturday?ref=mail' },
  { tool: 'WebSearch', arg: 'weather this Saturday' },
  { tool: 'Frobnicate', arg: '/etc/hosts' },
];
// What a ghost may be shown of a call: a search's words, a page's host, a connector's name.
const allowed = (c) => c.tool === 'WebSearch' ? c.arg
  : c.tool === 'WebFetch' ? new URL(c.arg).hostname.replace(/^www\./, '')
  : (/^mcp__(.+?)__/.exec(c.tool)?.[1] || '').replace(/^claude_ai_/, '').replace(/_/g, ' ');
// A label LEAKS a call when it carries any word of the input beyond what is allowed, a path
// separator, or the Tool(...) form. Words of three letters count (`pdf`, `rm` does not need to:
// its path does); the few that are grammar in either language do not.
const GRAMMAR = new Set(['the', 'and', 'for', 'with', 'los', 'las', 'del', 'una', 'por', 'con', 'que']);
const leaks = (label, c) => {
  if (/[/\\()]|\bmcp__/.test(label)) return true;
  const ok = allowed(c).toLowerCase();
  const words = String(c.arg).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !GRAMMAR.has(w) && !ok.includes(w));
  const low = label.toLowerCase();
  return words.some(w => new RegExp(`(^|[^\\p{L}\\p{N}])${w}([^\\p{L}\\p{N}]|$)`, 'u').test(low));
};
for (const lang of ['en', 'es']) {
  setLangSource(() => lang);
  const plain = CALLS.map(c => [c, stepLabel(c, true)]);
  is(`${lang}: a ghost's step never carries a command, a path or a tool's input`, [], plain.filter(([c, l]) => leaks(l, c)).map(([c, l]) => `${c.tool}: ${l}`));
  // The other direction: the same detector sees the worker's line for each call, and a ghost line
  // with the input said after its words in plain text, with no brackets to give it away. A search
  // is the one call whose input a ghost may say, so it is the one it lets through.
  is(`${lang}: ...and the detector catches the worker's line for each of those calls`, CALLS.map(() => true), CALLS.map(c => leaks(stepLabel(c, false), c)));
  is(`${lang}: ...and a ghost line that goes on to say the input, for every call but a search`, CALLS.map(c => c.tool !== 'WebSearch'),
     CALLS.map(c => leaks(`${plainStep(c)} ${c.arg.replace(/[/()]/g, ' ')}`, c)));
  is(`${lang}: ...and a ghost line that names its command`, true, leaks(`${W[lang]['step.run']}: rm -rf drafts`, CALLS[0]));
  is(`${lang}: a ghost does see a search's words, a page's host and a connector's name`,
     [translate(lang, 'step.search', { q: 'weather this Saturday' }), translate(lang, 'step.open', { host: 'example.com' }), translate(lang, 'step.app', { app: 'acme docs' })],
     [plainStep(CALLS[15]), plainStep(CALLS[14]), plainStep(CALLS[12])]);
  is(`${lang}: a tool nobody has worded is "${W[lang]['step.other']}", not its input`, W[lang]['step.other'], plainStep(CALLS[16]));
  is(`${lang}: the words the brief names`, [W[lang]['step.read'], W[lang]['step.run'], W[lang]['step.agent']],
     [plainStep(CALLS[2]), plainStep(CALLS[0]), plainStep(CALLS[7])]);
  is(`${lang}: no step is the brief's thinking line, with no count`, { label: W[lang]['step.thinking'], n: 0 }, liveLine({ open: true, n: 0 }, true));
}
setLangSource(() => 'en');
is('a worker\'s step is the call as the pane heads it, command and all',
   ['Bash(pnpm test --filter acme-api)', 'Read(src/http/backoff.ts)', 'WebSearch(weather this Saturday)', 'Task(Find every reader of the old backoff column)', 'claude_ai_acme_docs · search(retry policy)'],
   [{ tool: 'Bash', arg: 'pnpm test --filter acme-api' }, { tool: 'Read', arg: 'src/http/backoff.ts' }, { tool: 'WebSearch', arg: 'weather this Saturday' },
    { tool: 'Task', arg: 'Find every reader of the old backoff column' }, { tool: 'mcp__claude_ai_acme_docs__search', arg: 'retry policy' }].map(realStep));
const longCmd = { tool: 'Bash', arg: 'pnpm vitest run src/http/backoff.test.ts src/http/retry.test.ts src/http/limits.test.ts --reporter verbose' };
is(`a long call is one line of at most ${LABEL_MAX} characters, ending in an ellipsis`, [true, false, true],
   [realStep(longCmd).length <= LABEL_MAX, /\n/.test(realStep(longCmd)), realStep(longCmd).endsWith('…')]);
is('the live line: a step and its number while the turn is open', { label: 'Bash(pnpm test --filter acme-api)', n: 3 },
   liveLine({ open: true, n: 3, step: { tool: 'Bash', arg: 'pnpm test --filter acme-api' } }, false));
is('...thinking once the turn has ended, and for a prompt the transcript does not hold yet', ['Thinking…', 'Thinking…'],
   [liveLine({ open: false, n: 3, step: { tool: 'Bash', arg: 'x' } }, false).label, liveLine({ open: true, n: 3, step: { tool: 'Bash', arg: 'x' } }, false, true).label]);

// ── 2. the screen ─────────────────────────────────────────────────────────────────────────────
const fx = (n) => JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', n), 'utf8'));
// An answer is known by its first words as drawn: markdown's marks gone, its lines run together
// (a paragraph and the list after it are one string in the DOM, with nothing between).
const KEY = 20;
const keyOf = (s) => String(s).replace(/[*_`#>]|^\s*\d+\.\s/gm, '').replace(/\s+/g, '').slice(0, KEY);
// Which drawn answers carry a link, read from the fixture: an answer with steps, and not the one a
// turn still under way is on.
const expectLinks = (file, lang) => fx(file).messages.filter(m => m.role === 'assistant')
  .map(m => [keyOf(m.text), m.steps && m.steps.n > 0 && !m.steps.open ? translate(lang, 'steps.count', { n: m.steps.n }) : null]);
const srv = await serveDir(WEB);
let browser;
try {
  browser = await wholeApp(launch({ width: 390, height: 844, scale: 1, mobile: true }));
} catch (e) {
  if (/no chrome/.test(String(e && e.message))) { console.log(['#SKIP', 'chat steps drawn', 'no chrome to render them in'].join('\x1f')); process.stdout.write(rows.join('\n') + '\n'); process.exit(0); }
  throw e;
}
try {
  await browser.call('Network.enable'); await browser.call('Network.setBypassServiceWorker', { bypass: true });
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // The fixture backend as it is, but for two things the page can set: `live` for a session (what
  // the turn is on, as fleet-read would say it), and the permission prompt api-fix's pane carries,
  // which would hold the ship in its dock (a session asking is not working).
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.port === '${new URL(srv.base).port}') {
      localStorage.setItem('gf.base', 'fixtures');
      window.__live = {};
      const real = window.fetch.bind(window);
      const swap = (url, opts, fn) => real(url, opts).then(r => r.json()).then(j => new Response(JSON.stringify(fn(j)), { status: 200 }));
      window.fetch = (url, opts) => {
        const u = String(url);
        const s = /fixtures\\/session-([\\w-]+)\\.json/.exec(u);
        if (s && window.__live[s[1]] !== undefined) return swap(url, opts, j => ({ ...j, live: window.__live[s[1]] }));
        if (u.includes('/fixtures/pane-acme-api-api-fix.json')) return swap(url, opts, j => ({ ...j, prompt: null }));
        return real(url, opts);
      };
    }` });
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const until = async (fn, n = 60, arg) => { for (let i = 0; i < n; i++) { if (await browser.evaluate(fn, arg)) return true; await sleep(100); } return false; };
  const open = async (hash, lang) => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank` });
    await until(() => document.readyState === 'complete');
    await browser.evaluate((l) => { for (const k of Object.keys(localStorage)) if (k !== 'gf.base') localStorage.removeItem(k); localStorage.setItem('gfw.lang', l); localStorage.setItem('gf.claudeSignin.offered', '1'); }, lang);
    await browser.call('Page.navigate', { url: `${srv.base}/#${hash}` });
    await sleep(300);
    await until(() => {
      const b = [...document.querySelectorAll('.auth-card button')].find(b => /^(continue without|continuar sin)/i.test(b.textContent.trim())); if (b) b.click();
      return !!document.querySelector('.chat .msg.ai');
    }, 100);
  };
  // The live row, the message above it, and whether its words fit.
  const liveRow = () => browser.evaluate(() => {
    const row = document.querySelector('.chat > .thinking'), step = row && row.querySelector('.thinking-step');
    const what = step && step.querySelector('.thinking-what');
    const msgs = [...document.querySelectorAll('.chat .msg')], last = msgs[msgs.length - 1];
    const lh = step ? parseFloat(getComputedStyle(step).lineHeight) : 0;
    return { text: step ? step.textContent : null, row: row ? Math.round(row.getBoundingClientRect().height) : null,
      lines: step && lh ? Math.round(what.getBoundingClientRect().height / lh) : null,
      clipped: what ? what.scrollWidth > what.clientWidth : null, overflow: what ? getComputedStyle(what).textOverflow : null,
      above: last ? Math.round(last.getBoundingClientRect().bottom) : null };
  });
  const links = () => browser.evaluate(() => [...document.querySelectorAll('.chat .msg.ai')].map(m => [
    (m.querySelector('.bubble')?.textContent || ''), m.querySelector('.who .steps-link')?.textContent || null]))
    .then(rs => rs.map(([text, l]) => [keyOf(text), l]));
  // Every drawn answer the fixture has, beside its link; and the answers drawn that it has not (none).
  const linkRows = (got, file, lang) => {
    const want = expectLinks(file, lang), known = new Set(want.map(([k]) => k));
    return { want: want.filter(([k]) => got.some(([g]) => g === k)), got: got.filter(([k]) => known.has(k)), strangers: got.filter(([k]) => !known.has(k)).map(([k]) => k) };
  };
  const clickLink = (key) => browser.evaluate((k, n) => {
    const kf = (s) => String(s).replace(/[*_`#>]|^\s*\d+\.\s/gm, '').replace(/\s+/g, '').slice(0, n);
    const m = [...document.querySelectorAll('.chat .msg.ai')].find(x => kf(x.querySelector('.bubble')?.textContent || '') === k);
    const a = m && m.querySelector('.steps-link'); if (a) a.click(); return !!a;
  }, key, KEY);
  const forceRead = () => browser.evaluate(() => dispatchEvent(new Event('focus')));
  // The sheet as the person sees it: what is on top at its middle, and how far its foot is from the
  // bottom of the screen (0: a sheet; more: a dialog). The DOM holding it is not the same question.
  const sheetSeen = () => browser.evaluate(() => {
    const m = document.querySelector('.modal'); if (!m) return null;
    const r = m.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 60));
    return { onTop: !!hit && m.contains(hit), foot: Math.round(innerHeight - r.bottom), title: m.querySelector('header h2')?.textContent || '',
      items: [...m.querySelectorAll('.steps-list li')].map(li => li.textContent), text: m.textContent };
  });

  for (const [width, height] of [[390, 844], [360, 780], [1280, 800]]) {
    const phone = width < 900;
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
    await browser.call('Emulation.setTouchEmulationEnabled', { enabled: phone });
    for (const lang of ['en', 'es']) {
      const L = W[lang], tag = `${width} ${lang}`;
      setLangSource(() => lang);
      // ── a worker ──
      await open('/p/acme-api/s/api-fix', lang);
      await until(() => !!document.querySelector('.chat > .thinking .thinking-step'), 60);
      const w0 = await liveRow();
      is(`${tag}: a worker's live line is the call itself, with its number`, `Bash(pnpm test --filter acme-api) · ${translate(lang, 'step.n', { n: 3 })}`, w0.text);
      await shot(`${width}-${lang}-worker-live`);
      // The same row, with the longest step the server sends and with none.
      const long = { open: true, n: 12, step: { tool: 'Bash', arg: 'pnpm vitest run src/http/backoff.test.ts src/http/retry.test.ts src/http/li…' } };
      await browser.evaluate((v) => { window.__live['acme-api-api-fix'] = v; }, long);
      await forceRead();
      await until(() => /· \D*12/.test(document.querySelector('.thinking-step')?.textContent || ''), 60);
      const w1 = await liveRow();
      await shot(`${width}-${lang}-worker-live-long`);
      await browser.evaluate(() => { window.__live['acme-api-api-fix'] = { open: true, n: 0 }; });
      await forceRead();
      await until((t) => (document.querySelector('.thinking-step')?.textContent || '') === t, 60, L['step.thinking']);
      const w2 = await liveRow();
      is(`${tag}: the live row says a long step, then thinking`, [true, L['step.thinking']], [/^Bash\(pnpm vitest/.test(w1.text || ''), w2.text]);
      is(`${tag}: ...and is as tall with a short step, a long one and none`, [w0.row, w0.row, w0.row], [w0.row, w1.row, w2.row]);
      // 80 characters overflow a phone's row and fit a desk's: clipped with an ellipsis there, whole here.
      is(`${tag}: ...the long one is one line, ${phone ? 'clipped with an ellipsis' : 'whole'}`, [1, phone ? 'clipped' : 'fits', 'ellipsis'], [w1.lines, w1.clipped ? 'clipped' : 'fits', w1.overflow]);
      is(`${tag}: ...and the message above it does not move`, [w0.above, w0.above, w0.above], [w0.above, w1.above, w2.above]);
      await browser.evaluate(() => { window.__live['acme-api-api-fix'] = undefined; });
      // The links: on each answer that had steps, and only there. The open turn's answer has none
      // while its turn is under way.
      const wl = linkRows(await links(), 'session-acme-api-api-fix.json', lang);
      is(`${tag}: the "N steps" link is on each answer that had steps, and on no other`, wl.want, wl.got);
      is(`${tag}: ...every answer drawn is one the fixture has, so none went unasked`, [], wl.strangers);
      is(`${tag}: ...and the answers asked about include ones with steps and ones without`, [true, true], [wl.want.some(([, l]) => l), wl.want.some(([, l]) => !l)]);
      const who = await browser.evaluate(() => {
        const hs = [...document.querySelectorAll('.chat .msg.ai .who')];
        const h = (el) => el && Math.round(el.getBoundingClientRect().height);
        return [h(hs.find(x => x.querySelector('.steps-link'))), h(hs.find(x => !x.querySelector('.steps-link')))];
      });
      is(`${tag}: ...in the header row it already had, which is no taller for it`, [who[1], who[1]], who);
      // The list.
      const first = fx('session-acme-api-api-fix.json').messages.find(m => m.steps && !m.steps.open);
      is(`${tag}: ...and tapping one is possible`, true, await clickLink(keyOf(first.text)));
      await until(() => !!document.querySelector('.modal .steps-list li'), 40);
      const sheet = await sheetSeen() || {};
      is(`${tag}: the link opens the list: its count, each call in order`, [translate(lang, 'steps.count', { n: first.steps.n }), first.steps.list.map(realStep)], [sheet.title, sheet.items]);
      is(`${tag}: ...on top, as a ${phone ? 'bottom sheet' : 'dialog'}`, [true, true], [sheet.onTop, phone ? sheet.foot === 0 : sheet.foot > 0]);
      await shot(`${width}-${lang}-worker-steps-list`);
      await browser.evaluate(() => document.querySelector('.modal .x')?.click());
      await until(() => !document.querySelector('.modal'), 30);

      // ── a ghost ──
      await open('/ghosts/steady-heron', lang);
      await until(() => !!document.querySelector('.chat > .thinking .thinking-step'), 60);
      const g0 = await liveRow();
      is(`${tag}: a ghost's live line is plain words, with its number`, `${translate(lang, 'step.search', { q: 'weather this Saturday' })}… · ${translate(lang, 'step.n', { n: 3 })}`, g0.text);
      await shot(`${width}-${lang}-ghost-live`);
      const gl = linkRows(await links(), 'session-ghosts-steady-heron.json', lang);
      is(`${tag}: a ghost's answers carry the link where they had steps, and only there`, gl.want, gl.got);
      is(`${tag}: ...every answer of the ghost's drawn is one the fixture has`, [], gl.strangers);
      is(`${tag}: ...and they include ones with steps and ones without`, [true, true], [gl.want.some(([, l]) => l), gl.want.some(([, l]) => !l)]);
      const gfirst = fx('session-ghosts-steady-heron.json').messages.find(m => m.steps && !m.steps.open);
      is(`${tag}: ...and tapping the ghost's link is possible`, true, await clickLink(keyOf(gfirst.text)));
      await until(() => !!document.querySelector('.modal .steps-list li'), 40);
      const gsheet = await sheetSeen() || {};
      is(`${tag}: ...and its list is in plain words`, gfirst.steps.list.map(s => stepLabel(s, true)), gsheet.items);
      is(`${tag}: ...the ghost's list on top, as a ${phone ? 'bottom sheet' : 'dialog'}`, [true, true], [gsheet.onTop, phone ? gsheet.foot === 0 : gsheet.foot > 0]);
      is(`${tag}: ...with no command, path or input of any call in it`, [true, []], [!!gsheet.text, gfirst.steps.list.filter(s => s.tool !== 'WebSearch' && s.arg && (gsheet.text || '').includes(s.arg)).map(s => s.arg)]);
      await shot(`${width}-${lang}-ghost-steps-list`);

      // ── a lead: the same link, and one step said in the singular ──
      await open('/p/acme-api/s/master', lang);
      // Its OWN answers, not just an answer: open() returns at the first answer bubble drawn, and the
      // page draws empty ones before this session's file arrives. The worker and the ghost above each
      // wait on a live row only their own file makes; the lead has none. Measured: with this session's
      // file held back 1.5 s, every lead row read two empty bubbles and failed, as a slow runner did.
      const leadKeys = expectLinks('session-acme-api-master.json', lang).map(([k]) => k);
      for (let i = 0; i < 100 && !(await links()).some(([k]) => leadKeys.includes(k)); i++) await sleep(100);
      const ll = linkRows(await links(), 'session-acme-api-master.json', lang);
      is(`${tag}: a lead's answers carry the link where they had steps, "${translate(lang, 'steps.count', { n: 1 })}" for one`,
         [ll.want, true], [ll.got, ll.want.some(([, l]) => l === translate(lang, 'steps.count', { n: 1 }))]);
      await shot(`${width}-${lang}-lead-links`);
    }
  }
  is('the page broke no content-security rule', [], browser.cspViolations ? browser.cspViolations() : []);
} finally {
  try { await browser.close(); } catch {}
  srv.close();
}
process.stdout.write(rows.join('\n') + '\n');
// Explicitly: a keep-alive socket of the served dir holds node open after everything is done.
process.exit(0);
