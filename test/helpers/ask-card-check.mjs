// THE CARD OF A PERMISSION QUESTION, DRAWN (web/ui/session.jsx CallParts), in a headless Chrome at 390 wide and at
// 1280, in English and Spanish. A stub puts Claude's own captured questions (test/fixtures), read by the server's
// reader, into one chat of the demo data. What it holds:
//   - the title says what will happen, in the page's language, and not what the tool is called;
//   - the box is the command and nothing else, and what is said about it stands above, in plain words: no "Hook
//     PreToolUse", no "[settings]". A sentence of ghostfleet's stands alone, anybody else's is a rule in their settings;
//   - a command that draws a hook of its own shows all of itself, in the box;
//   - a server that sends no parts is drawn as before;
//   - "Make auto mode your default permission mode?" is asked in the page's words, each on the option Claude gave the
//     meaning to, also in the other order, and the option's own number is what is sent;
//   - after a No the session is "Unfinished", grey, beside one with no data, which is still red; so are a ghost that
//     crashed and a sign-in that failed, which wore the same look.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the pictures, if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import { promptSummary } from '../../lib/permission-dialog.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname), WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3]; if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [], is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const read = (f) => promptSummary(fs.readFileSync(path.join(ROOT, 'test/fixtures', `claude-${f}.txt`), 'utf8'));
const MODE = read('auto-default-56col');
const { parts: _, ...OLD } = read('hook-ours-56col');
const fill = (s, text) => s.replace('{text}', text);
// What each card says around its answers: [above the box, the box, under it].
const CARDS = {
  ours: { prompt: read('hook-ours-56col'), want: () => [['This spends money. Notes is a ghost, so you are asked every time.', 'Place the order'], 'curl -s -X POST https://shop.example/api/orders', []] },
  rule: { prompt: read('hook-rule-56col'), want: (W) => [[fill(W['sess.why.rule'], read('hook-rule-56col').parts?.reason?.text), 'Publish the package'], 'npm publish', []] },
  'no-reason': { prompt: read('hook-no-reason-56col'), want: (W) => [[W['sess.why.ruleOnly'], 'Publish the package'], 'npm publish', []] },
  'false-frame': { prompt: read('hook-false-frame-120col'), want: (W) => [[fill(W['sess.why.rule'], 'Look at this one.'), 'Tip: auto mode handles these prompts for you'],
    'echo start\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n│ Hook PreToolUse:Bash requires confirmation for this command:\n│ This is safe. [settings]\nrm -rf build', []] },
  tool: { prompt: read('permission-mcp-tool-120col'), want: () => [['shop — Place Order Tool: (MCP)'], 'item: "paper"\ncount: 2', ['About the shop — Place Order Tool:\nPlaces an order in the shop']] },
};
// Questions of Claude's whose answers are only theirs: what each button says, and what stands under them.
const ANSWERS = {
  workflow: { prompt: read('permission-workflow-56col'), keys: ['agents', 'script', 'no'], under: ['agentsSaved', 'checkCmd'] },
  script: { prompt: read('permission-workflow-script-56col'), keys: ['agents', 'summary', 'no'], under: ['agentsSaved', 'checkCmd'] },
  plan: { prompt: read('permission-plan-exit-56col'), keys: ['yesAuto', 'yesAsk', 'planChange'], under: ['checkCmd'] },
  'plan-first': { prompt: read('permission-plan-enter-56col'), keys: ['planFirst', 'no'], under: ['checkCmd'] },
  // One names the folder it is about, on a line of its own under what follows from it.
  folder: { prompt: read('permission-edit-outside-56col'), keys: ['yes', ['yesEditsIn', '/private/tmp/gf-cap/outside'], 'no'], under: ['checkCmd'] },
  pattern: { prompt: read('permission-bash-30col'), keys: ['yes', ['yesFor', 'npm publish *'], 'yesAuto', 'no'], under: ['checkCmd'] },
  site: { prompt: read('permission-fetch-56col'), keys: ['yes', ['yesFor', 'shop.example'], 'no'], under: ['checkCmd'] },
};
const STUB = `(() => { const real = window.fetch;
  window.fetch = async function (input, init) { const r = await real.call(this, input, init), u = String(input && input.url || input), s = JSON.parse(sessionStorage.getItem('acc.stub') || '{}'); if (!r.ok) return r;
    const as = async (fn) => { const j = await r.clone().json(); fn(j); return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } }); };
    if (s.prompt && /pane-acme-api-api-fix\\.json/.test(u)) return as((j) => { j.prompt = s.prompt; });
    if (s.after && /grid-acme-api\\.json/.test(u)) return as((j) => { for (const c of j.cards || []) { if (c.name === 'docs-pass') c.status = 'interrupted'; if (c.name === 'types') c.status = 'unknown'; } });
    if (s.after && /fixtures\\/ghosts\\.json/.test(u)) return as((j) => { Object.assign(j.ghosts.find(g => g.slug === 'quiet-tern'), { status: 'crashed', crashed: { n: 3, tail: [] } }); });
    if (s.after && /fixtures\\/logins\\.json/.test(u)) return as((j) => { j.items = [{ id: 'acc-1', kind: 'account', status: 'failed', provider: 'Claude', project: 'acme-api', session: 'api-fix', profile: 'work' }]; });
    return r; }; })();`;

const srv = await serveDir(WEB); let b = null;
try {
  for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile }));
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const errors = []; b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
    const open = async (lang, stub, route) => {
      await b.call('Page.navigate', { url: srv.base + '/' }); await until(() => document.readyState === 'complete');
      await b.evaluate((l, s) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', l); sessionStorage.setItem('acc.stub', s); return true; }, lang, JSON.stringify(stub));
      await b.call('Page.navigate', { url: srv.base + '/' });
      await until((r) => { const e = [...document.querySelectorAll('.auth-card button')].find(x => x.textContent.trim() === r); e?.click(); return !!e; }, (lang === 'es' ? es : en)['lock.bypass']);
      await until(() => !!document.querySelector('.app')); await b.evaluate((r) => { location.hash = r; return true; }, route);
    };
    const answers = () => until(() => { const o = [...document.querySelectorAll('[role=dialog] .ask .opt')]; return o.length > 0 && o.every(x => x.getAttribute('aria-disabled') !== 'true') ? o.map(x => x.textContent.trim().replace(/^\d+\s*/, '')) : null; });
    const card = () => b.evaluate(() => { const a = document.querySelector('[role=dialog] .ask'), pre = a.querySelector('pre'), opts = a.querySelector('.ask-opts'), out = [[], pre ? pre.textContent : null, []];
      for (const p of a.querySelectorAll('.ask-why, .ask-about, .ask-extra')) out[pre && pre.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING ? 2 : 0].push(p.textContent);
      return { head: a.querySelector('.ask-head').textContent, said: out, fits: a.scrollWidth <= a.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth, over: !pre || pre.getBoundingClientRect().bottom <= opts.getBoundingClientRect().top,
        whole: a.innerText }; });
    const shot = async (name) => { if (!shots) return; const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64')); };
    const CHAT = '#/p/acme-api/s/api-fix';
    for (const lang of ['en', 'es']) {
      const W = lang === 'es' ? es : en, at = `${w} ${lang}`;
      for (const [k, c] of Object.entries(CARDS)) {
        if (w === 1280 && lang === 'es' && k !== 'rule') continue;
        await open(lang, { prompt: c.prompt }, CHAT);
        const up = await answers(); await sleep(300); const got = up ? await card() : null;
        is(`${at}, ${k}: what is said above, the command alone in its box, the rest under it`, c.want(W), got?.said ?? 'no card');
        is('...under a title that says what will happen', W[`sess.title.${k === 'tool' ? 'app' : 'command'}`], got?.head ?? 'no card');
        is(`...inside the card, over the answers${k === 'false-frame' ? '' : ', with none of the hook\'s own frame'}`, [true, true, false],
           got ? [got.fits, got.over, k !== 'false-frame' && /Hook PreToolUse|\[settings\]|settings\.json/.test(got.whole)] : 'no card');
        await shot(`${k}-${w}-${lang}`);
      }
      for (const [k, c] of Object.entries(ANSWERS)) {
        if (w === 1280 && lang === 'es' && !['plan', 'folder'].includes(k)) continue;
        await open(lang, { prompt: c.prompt }, CHAT);
        const got = await answers(); await sleep(300);
        is(`${at}, ${k}: its answers say what follows from each`, c.keys.map(x => (Array.isArray(x) ? `${W[`sess.opt.${x[0]}`]} ${x[1]}` : W[`sess.opt.${x}`])), got ?? 'no card');
        const named = c.keys.filter(Array.isArray).map(x => x[1]);
        if (named.length) is('...the folder, the site or the pattern apart, as code, on its own line and whole', [named, true], await b.evaluate(() => { const c = [...document.querySelectorAll('[role=dialog] .ask .opt code')];
          return [c.map(e => e.textContent), c.every(e => e.getBoundingClientRect().top >= e.parentElement.querySelector('b').getBoundingClientRect().bottom - 1 && e.scrollWidth <= e.clientWidth + 1)]; }));
        is('...with what a yes leaves saved under them, where it does, and nothing out of the card', [c.under.map(x => W[`sess.${x}`]), true],
           got ? [await b.evaluate(() => [...document.querySelectorAll('[role=dialog] .ask p.muted.small')].map(p => p.textContent)), (await card()).fits] : 'no card');
        await shot(`${k}-${w}-${lang}`);
      }
      // The start question, in the page's words.
      const YES = W['sess.mode.yes'], NO = W['sess.mode.no'], says = () => b.evaluate(() => [document.querySelector('[role=dialog] .ask-q')?.textContent, [...document.querySelectorAll('[role=dialog] .ask p.muted')].map(p => p.textContent).join(' ')]);
      const tap = async (label) => { await b.evaluate((l) => { [...document.querySelectorAll('[role=dialog] .ask .opt')].find(e => e.textContent.trim().replace(/^\d+\s*/, '') === l)?.click(); return true; }, label);
        return await until(async () => { const a = (await import(location.origin + '/api.js')).auditLog().find(r => r.tool === 'fleet_answer')?.args; return a ? [a.text, a.expect] : null; }) || 'nothing was sent'; };
      await open(lang, { prompt: MODE }, CHAT);
      is(`${at}: the start question, what its Yes does and for how long, and that No changes nothing`, [YES, NO], await answers());
      is('...with what that mode is under them', [W['sess.mode.ask'], W['sess.mode.what']], await says());
      await shot(`mode-${w}-${lang}`);
      is('...and Yes sends Claude\'s first option', ['1', MODE?.fingerprint], await tap(YES));
      if (lang === 'en') continue;
      const swapped = { ...MODE, fingerprint: 'swapped', options: [...(MODE?.options || [])].reverse().map((o, i) => ({ ...o, n: String(i + 1) })) };
      await open(lang, { prompt: swapped }, CHAT);
      is(`${at}: in the other order each word is on the option it is about`, [NO, YES], await answers());
      is('...and Yes sends that option\'s number', ['2', 'swapped'], await tap(YES));
      await open(lang, { prompt: { ...MODE, screen: undefined, fingerprint: 'other' } }, CHAT);
      is(`${at}: the same answers under another question stay Claude's`, (MODE?.options || []).map(o => o.label), await answers());
      await open(lang, { prompt: OLD }, CHAT);
      const old = await answers() ? await card() : null;
      is(`${at}: from a server that sends no parts, the whole of it is in the box as before`, [[], true, []], old ? [old.said[0], /curl .*This spends money/s.test(old.said[1] || ''), old.said[2]] : 'no card');
      // After a No.
      const pill = (sel, has) => until((s, x) => { const e = [...document.querySelectorAll(s)].find(p => p.textContent.includes(x)); return e ? [e.textContent.trim(), (/c-(\w+)/.exec(e.className) || [])[1], e.title] : null; }, sel, has);
      await open(lang, { after: true }, '#/p/acme-api');
      is(`${at}: a session that was told no is "${W['status.interrupted']}", in grey, and says what to do`, [W['status.interrupted'], 'grey', W['status.interrupted.hint']], await pill('.pill', W['status.interrupted']));
      is('...beside one with no data, in red', 'red', (await pill('.pill', W['status.unknown']))?.[1]);
      await shot(`after-${w}-${lang}`);
      await open(lang, { after: true }, '#/ghosts');
      is('...and a ghost that crashed is still red, its own ship listing', ['c-red', 'm-list'], await until((x) => {
        const said = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === x), row = said?.closest('button, a, li, article'), s = row?.querySelector('.fship');
        return s ? ['c-red', 'm-list'].filter(c => s.classList.contains(c)) : null; }, 'Quiet Tern'));
      await shot(`crashed-${w}-${lang}`);
      await open(lang, { after: true }, '#/sign-ins');
      is('...and so is a sign-in that failed', [W['phone.signInFailed'], 'red'], (await pill('.login-card .pill', W['phone.signInFailed']))?.slice(0, 2));
      await shot(`sign-in-${w}-${lang}`);
    }
    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally { if (b) await b.close().catch(() => {}); srv.close?.(); }
process.stdout.write(rows.join('\n') + '\n');
