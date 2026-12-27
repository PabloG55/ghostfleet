#!/usr/bin/env node
// usage-check — the Claude accounts line in the menu (and its mark on ☰), and the dialog behind it
// (web/ui/accounts.jsx), drawn by a real browser at a phone's size and at a desk's.
//
//     node test/helpers/usage-check.mjs <variants.json> [<shots dir>]   # "name <US> want <US> got" rows
//
// <variants.json> is { on, later, off, none }: payloads the suite made with fleet-serve's own
// usageReport() over test/helpers/usage-fixture.mjs, so what is drawn here is what the daemon
// would serve, not a hand-written guess at it. Three more are made from `on` by moving which
// account is active — onto one that is OUT, one that needs a login, one that is blocked — and
// nothing else: every state word in them is still the one describe() chose.
//   The payload reaches the page through its own fetch: the fixture backend asks for
// fixtures/usage.json, and a script installed before the app runs answers that one request
// with the variant named in the query string. Other data is the shipped fixture fleet, with
// pending assistant approvals cleared so each account dialog can be inspected on its own.
//   ONE BROWSER AT A TIME, phone then desktop: the suite's ceiling is four, and a check that
// held two would be spending half of it on itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const skipGroup = (what, why) => rows.push('#SKIP' + US + what + US + why);
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

const [file, shots] = process.argv.slice(2);
const V = JSON.parse(fs.readFileSync(file, 'utf8'));
const activeOn = (name) => {
  const v = JSON.parse(JSON.stringify(V.on));
  const work = v.profiles.find(p => p.profile === 'work');
  work.active = name; work.pin = null;
  for (const a of work.accounts) a.active = a.name === name;
  return v;
};
V['out-active'] = activeOn('spare');
V['login-active'] = activeOn('extra');
V['blocked-active'] = activeOn('old');
// Profiles NOT set up for switching (V.singles, from the suite's `singles` fixture). `machines` is
// three profiles on two machines as the sheet gets them from the desk and its pair (mergeUsage
// prefixes each name with its machine); `single-quiet` has only a profile with no reading, and
// `single-over` one whose single account is over the line — the two ends of what marks ☰.
if (V.singles) {
  const pick = (names) => V.singles.profiles.filter(p => names.includes(p.profile));
  const pre = (m, ps) => ps.map(p => ({ ...p, profile: `${m} · ${p.profile}` }));
  V.machines = { ...V.singles, profiles: [...pre('mac', pick(['work', 'solo', 'quiet'])), ...pre('vm', pick(['work', 'solo', 'quiet']))] };
  V['single-quiet'] = { ...V.singles, profiles: pick(['quiet']) };
  V['single-over'] = { ...V.singles, profiles: pick(['solo']).map(p => ({ ...p, kind: 'exhausted' })) };
}
const acct = (v, prof, name) => v.profiles.find(p => p.profile === prof).accounts.find(a => a.name === name);

// The page's fetch, answering fixtures/usage.json from the variant in ?usage=.
const INJECT = `(() => {
  const V = ${JSON.stringify(V)};
  const v = new URLSearchParams(location.search).get('usage');
  if (!v || !(v in V)) return;
  const real = window.fetch.bind(window);
  window.__reads = { usage: 0, projects: 0, at: [] };
  window.fetch = (u, o) => {
    // Account-only scenarios have no assistant approval competing for the dialog.
    if (String(u).includes('fixtures/jarvis.json')) return real(u, o).then(async r =>
      new Response(JSON.stringify({ ...await r.json(), pending: [] }), { status: 200 }));
    if (String(u).includes('fixtures/projects.json')) window.__reads.projects++;
    if (!String(u).includes('fixtures/usage.json')) return real(u, o);
    window.__reads.usage++; window.__reads.at.push(Date.now());
    return Promise.resolve(new Response(JSON.stringify(V[v]), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
})();`;

let b = null, srv = null;
try {
  srv = await serveDir(path.join(ROOT, 'web'));
  // USAGE_CHECK_VIEWPORTS: "[[name,{...launch opts}],…]", to take stills at other sizes by hand.
  for (const [size, opts] of (process.env.USAGE_CHECK_VIEWPORTS ? JSON.parse(process.env.USAGE_CHECK_VIEWPORTS)
                              : [['phone', { width: 390, height: 844, scale: 2, mobile: true }],
                                 ['desktop', { width: 1280, height: 800, scale: 1, mobile: false }]])) {
    try { b = await wholeApp(launch(opts)); }
    catch (e) {
      if (/no chrome/i.test(String(e && e.message))) { skipGroup('the accounts line', 'no chrome to draw it in'); done(0); }
      throw e;
    }
    await b.call('Page.enable', {});
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
    async function until(cond, ms = 15000) {
      const t0 = Date.now();
      let v = await cond();
      while (!v && Date.now() - t0 < ms) { await sleep(100); v = await cond(); }
      return v;
    }
    const open = async (variant) => {
      await b.call('Page.navigate', { url: `${srv.base}/index.html?usage=${variant}` });
      await sleep(600);
      await b.evaluate(() => { try { localStorage.clear(); } catch {} return null; });
      await b.call('Page.navigate', { url: `${srv.base}/index.html?usage=${variant}` });
      await until(() => b.evaluate(() => {
        const e = [...document.querySelectorAll('button')].find(x => /^continue without it/i.test(x.textContent.trim()));
        if (e) e.click();
        return !!document.querySelector('.app .main .page.home');
      }));
      return until(() => b.evaluate(() => !!document.querySelector('.side .usage')), 8000);
    };
    // The line is the menu's, under the pages it lists: the sidebar beside every page at a desk,
    // the ☰ drawer on a phone, opened here as a person opens it before the line is measured. (It
    // was the first page's top line until that page became the sea, which leaves no column for it.)
    const reveal = async () => {
      if (size !== 'phone') return;
      await b.evaluate(() => { if (!document.querySelector('.side.open')) document.querySelector('.topbar .menu-btn')?.click(); return null; });
      await until(() => b.evaluate(() => !!document.querySelector('.side.open')), 4000);
      // THE DRAWER'S SLIDE IS WAITED FOR BY ITS OWN END, NOT BY A CLOCK. A transition's time runs on
      // drawn frames, so a runner that draws them late is still mid-slide when a fixed 350 ms is up,
      // and "in view" is then asked of a drawer that is partly off the screen. The slide held to 1.5 s
      // fails that row every time. The style is read first so a transition that has not started yet
      // is in `getAnimations()`; the row reads its own answer if the end never comes.
      await b.evaluate(() => {
        const s = document.querySelector('.side'); if (!s) return true;
        getComputedStyle(s).transform;
        return Promise.race([Promise.all(s.getAnimations().map(a => a.finished.catch(() => null))).then(() => true),
                             new Promise(r => setTimeout(() => r(false), 6000))]);
      });
    };
    const line = async () => { await reveal(); return b.evaluate(() => {
      const u = document.querySelector('.side .usage');
      if (!u) return null;
      const r = u.getBoundingClientRect();
      const under = !!u.closest('nav.side') && !!u.previousElementSibling?.matches('a') && !!u.nextElementSibling?.matches('.side-sec');
      return {
        tag: u.tagName.toLowerCase(),
        lines: [...u.querySelectorAll('.u-line')].map(l => ({
          text: [...l.children].map(c => c.textContent.trim()).join(' | '),
          hue: (l.className.match(/\bu-(green|yellow|red|grey)\b/) || [])[1] || '',
          color: getComputedStyle(l.querySelector('.u-text')).color,
          // THE TEXT, not its row: the row hides what overflows, so a row can never be wider
          // than itself, and the first version of this measured it and passed over a line
          // whose last words were an ellipsis on the phone.
          cut: (t => t.scrollWidth > t.clientWidth + 1)(l.querySelector('.u-text')),
        })),
        under,
        inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        pageScrollsSideways: document.documentElement.scrollWidth > innerWidth,
        palette: Object.fromEntries(['--green', '--yellow', '--red', '--grey'].map(k => [k, getComputedStyle(document.documentElement).getPropertyValue(k).trim()])),
      };
    }); };
    // WHAT CANNOT WAIT FOR THE DRAWER: a limit or a sign-in is a mark on ☰ itself, which a phone
    // always shows, and a mark that never changes the bar's size. Asked with the drawer shut.
    const mark = () => b.evaluate(() => {
      const m = document.querySelector('.topbar .menu-btn');
      if (!m) return null;
      return { badge: !!m.querySelector('.menu-badge'), label: m.getAttribute('aria-label') || '',
               bar: Math.round(document.querySelector('.topbar').getBoundingClientRect().height * 10) / 10,
               btn: (r => `${Math.round(r.width)}x${Math.round(r.height)}`)(m.getBoundingClientRect()) };
    });
    const sheetText = () => b.evaluate(() => { const s = document.querySelector('.scrim > .modal'); return s ? s.textContent : ''; });
    const shot = async (name) => {
      if (!shots) return;
      const r = await b.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, `${size}-${name}.png`), Buffer.from(r.data, 'base64'));
    };
    const rgb = (hex) => { const n = parseInt(hex.replace('#', ''), 16); return `rgb(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255})`; };

    // ── on: one line per profile, each in its state's colour ─────────────────────────
    is(`${size}: the line is drawn`, true, await open('on'));
    const markOn = size === 'phone' ? await mark() : null;
    let l = await line();
    await shot('on');
    is(`${size}: ...in the menu, right under the pages it lists`, true, !!l && l.under);
    is(`${size}: ...and in view without scrolling it`, true, !!l && l.inView);
    is(`${size}: one line per profile, each named, in the brief's shape`,
       ['work | main · 5h 37% (2h10m) · 7d 42% (Sat)', `personal | ${en['acct.exhausted'].replace('{until}', en['acct.until'].replace('{at}', '17:00'))}`],
       l && l.lines.map(x => x.text));
    is(`${size}: ...green for a fresh active account, red for a profile with every account out`, 'green,red', l && l.lines.map(x => x.hue).join(','));
    // THE PALETTE'S OWN COLOURS, read back off the drawn text: a new hue would pass the class row.
    is(`${size}: ...painted in the palette's green and red`, l ? [rgb(l.palette['--green']), rgb(l.palette['--red'])] : 'a line', l && l.lines.map(x => x.color));
    is(`${size}: no line is cut off, and the page does not scroll sideways`, 'false,false|false',
       l && `${l.lines.map(x => x.cut).join(',')}|${l.pageScrollsSideways}`);
    is(`${size}: ...it is a control`, 'button', l && l.tag);

    // ── GENTLY: once per 45s and on a focus, never once per Projects poll, never a burst ──
    // Counted at the page's fetch, beside the Projects reads that prove the poll was running —
    // a count of 1 from a page whose poll never ran would say nothing. Phone only: the clock
    // is the same code at any size, and each pass costs twenty seconds of waiting.
    if (size === 'phone') {
      const reads = () => b.evaluate(() => ({ ...window.__reads }));
      const r0 = await reads();
      await sleep(11000);
      const r1 = await reads();
      is('the accounts are read once while Projects polls on (usage reads, polls ≥ 2)', '1 true',
         `${r1.usage} ${r1.projects - r0.projects >= 2}`);
      await b.evaluate(() => { dispatchEvent(new Event('focus')); return null; });
      await sleep(6500);
      const r2 = await reads();
      is('...read again once the window takes focus back', 2, r2.usage);
      // A burst of focuses makes ONE read due, and not before 10s after the last: asked of the
      // reads' own times, so the row does not depend on where the 5s poll happens to fall.
      // Waited FOR, then given a further 6s in which a fourth read would be the burst: the third
      // is due 10s after the second plus up to one 5s poll, and a loaded runner took longer than
      // a fixed 12s to reach it.
      await b.evaluate(() => { for (let i = 0; i < 5; i++) dispatchEvent(new Event('focus')); return null; });
      await until(async () => (await reads()).usage >= 3, 25000);
      await sleep(6000);
      const r3 = await reads(), gaps = r3.at.slice(1).map((t, i) => t - r3.at[i]);
      is('...and five focuses in a row are one more read, at least 10s after the last', '3 true',
         `${r3.usage} ${gaps.every(g => g >= 10000)}${gaps.every(g => g >= 10000) ? '' : ' gaps ' + gaps.join(',')}`);
    }

    // ── the dialog: every account of every profile, in `fleet-accounts list`'s words ────
    await b.evaluate(() => { const u = document.querySelector('.side .usage'); if (u) u.click(); return null; });
    const st = await until(sheetText, 4000);
    await shot('sheet');
    const want = ['switch at 97% of the 5h or 7d limit, spending the week that ends first',
      "on 'main' by hand — held there: left only while it is spent, and gone back to once it has room",
      'personal' + en['acct.profExhausted'].replace('{until}', en['acct.until'].replace('{at}', '17:00'))];
    for (const p of V.on.profiles) for (const a of p.accounts) {
      want.push(a.state + (a.active && a.state !== 'active' ? ' (active)' : ''));
      for (const [k, lab] of [['five_hour', '5h'], ['seven_day', '7d']]) {
        const w = a[k];
        want.push(w ? `${lab} ${w.pct}% (resets ${w.resets_at}, read ${w.read})` : `${lab} —`);
      }
      if (a.fix) want.push(a.fix);
    }
    is(`${size}: the dialog says everything \`list\` says about each account, the pin and the threshold`, [],
       want.filter(t => !st.includes(t)));
    is(`${size}: ...for all seven accounts`, 7, await b.evaluate(() => document.querySelectorAll('.modal .u-acct').length));
    is(`${size}: ...each in its state's colour`, 'green,yellow,red,red,red,red,red',
       await b.evaluate(() => [...document.querySelectorAll('.modal .u-acct')].map(n => (n.className.match(/\bu-(green|yellow|red|grey)\b/) || [])[1]).join(',')));
    // Its buttons named in full, and its width asked of a dialog that is there: an absence
    // asserted with no dialog open is true of a client that never drew one.
    // ...by its name: the X every dialog has is the way back, and says so as "Close".
    is(`${size}: ...and it offers no switch, only the way back`, ['Close'],
       await b.evaluate(() => [...document.querySelectorAll('.scrim > .modal button')].map(n => n.getAttribute('aria-label') || n.textContent.trim())));
    is(`${size}: ...nor scrolls sideways`, false,
       await b.evaluate(() => {
         const s = document.querySelector('.scrim > .modal');
         if (!s) return 'no dialog';
         if (s.scrollWidth <= s.clientWidth + 1) return false;
         // Which part is too wide, named, so a red row says where to look.
         const edge = s.getBoundingClientRect().right;
         const n = [...s.querySelectorAll('*')].filter(x => x.getBoundingClientRect().right > edge + 1)
           .sort((x, y) => y.getBoundingClientRect().right - x.getBoundingClientRect().right)[0];
         return n ? `${n.tagName.toLowerCase()}.${[...n.classList].join('.')} ends ${Math.round(n.getBoundingClientRect().right - edge)}px past the dialog: ${n.textContent.slice(0, 60)}`
           : `${s.scrollWidth}px of content in ${s.clientWidth}`;
       }));

    // ── a reading older than six hours is said, in yellow ────────────────────────────
    await open('later');
    const markLater = size === 'phone' ? await mark() : null;
    l = await line();
    const lw = acct(V.later, 'work', 'main');
    is(`${size}: a stale active account says how old its reading is, in yellow`,
       [`work | main · 5h ${lw.five_hour.pct}% (${lw.five_hour.left}) · 7d ${lw.seven_day.pct}% (${lw.seven_day.day}) · read ${lw.seven_day.read}`, 'yellow'],
       l && [l.lines[0].text, l.lines[0].hue]);

    // ── the active account cannot run: its state, in red ──────────────────────────────
    for (const [v, name] of [['out-active', 'spare'], ['login-active', 'extra'], ['blocked-active', 'old']]) {
      await open(v);
      if (size === 'phone') {
        const m = await mark();
        is(`phone: active on '${name}': ☰ is marked, and says why to a reader`, 'true true', m && `${m.badge} ${/Claude accounts: work: /.test(m.label)}`);
      }
      l = await line();
      is(`${size}: active on '${name}': the line says ${acct(V.on, 'work', name).state.split(' ')[0]}, in red`,
         [`work | ${name} · ${acct(V.on, 'work', name).state}`, 'red'], l && [l.lines[0].text, l.lines[0].hue]);
    }

    // ── off: the sentence, and nothing else ──────────────────────────────────────────
    await open('off');
    const markOff = size === 'phone' ? await mark() : null;
    l = await line();
    await shot('off');
    is(`${size}: with the experiment off, the line says so and nothing else`,
       [[V.off.off], 'grey'], l && [l.lines.map(x => x.text), l.lines.map(x => x.hue).join(',')]);
    is(`${size}: ...and is not a control`, 'div', l && l.tag);
    const tapped = await b.evaluate(() => { const u = document.querySelector('.side .usage'); if (u) u.click(); return !!u; });
    await sleep(400);
    is(`${size}: ...so a tap on it opens nothing`, 'tapped|', `${tapped ? 'tapped' : 'no line'}|${await sheetText()}`);

    // ── on, with no profile holding an account ───────────────────────────────────────
    await open('none');
    l = await line();
    is(`${size}: on with no accounts yet, the line says that`, ['accounts: no profile has an account yet'], l && l.lines.map(x => x.text));

    // ── profiles not set up for switching: one account each, figures or "—", no identity ──
    if (V.singles) {
      const sg = (name) => V.singles.profiles.find(p => p.profile === name);
      const fig = (p) => `5h ${p.five_hour.pct}% (${p.five_hour.left}) · 7d ${p.seven_day.pct}% (${p.seven_day.day})`;
      await open('singles');
      l = await line();
      is(`${size}: a profile not set up for switching has its own line: figures, or — with no reading`,
         [`solo | ${fig(sg('solo'))}`, 'green', 'quiet | —', 'grey'],
         l && [l.lines[2].text, l.lines[2].hue, l.lines[3].text, l.lines[3].hue]);
      is(`${size}: ...four lines, the managed ones as before`, 4, l && l.lines.length);
      await b.evaluate(() => { const u = document.querySelector('.side .usage'); if (u) u.click(); return null; });
      const ss = await until(sheetText, 4000);
      await sleep(600);                     // the dialog's fade, so the still is of the dialog
      await shot('sheet-singles');
      is(`${size}: the sheet says it is one account and not switched, with the figures read`, [],
         ['one account, not switched', `5h ${sg('solo').five_hour.pct}% (resets ${sg('solo').five_hour.resets_at}, read ${sg('solo').five_hour.read})`,
          `7d ${sg('solo').seven_day.pct}% (resets ${sg('solo').seven_day.resets_at}, read ${sg('solo').seven_day.read})`].filter(t => !ss.includes(t)));
      is(`${size}: ...a profile with no reading shows 5h — and 7d —, and no figure`, '5h —|7d — 0', await b.evaluate(() => {
        const h = [...document.querySelectorAll('.modal section')].find(x => x.querySelector('h3')?.textContent.trim() === 'quiet');
        return h ? `${[...h.querySelectorAll('.u-win')].map(w => w.textContent.trim()).join('|')} ${/\d+%/.test(h.textContent) ? 1 : 0}` : 'no section'; }));
      is(`${size}: ...and a single's block has no rule inside it`, '0px', await b.evaluate(() => getComputedStyle(document.querySelector('.modal .u-acct.u-one')).borderTopWidth));
      // Asked of the two single profiles' own sections: a managed account's fix line may say "organization".
      const own = await b.evaluate(() => [...document.querySelectorAll('.modal section')].filter(x => /^(solo|quiet)$/.test(x.querySelector('h3')?.textContent.trim())).map(x => x.textContent).join(' '));
      is(`${size}: ...and the sheet names no login, address or organization`, '0 of 2', `${(own.match(/@|decoy|organization|sk-ant/gi) || []).length} of ${own ? 2 : 0}`);
      await open('machines');
      await reveal();
      await b.evaluate(() => { const u = document.querySelector('.side .usage'); if (u) u.click(); return null; });
      await until(sheetText, 4000);
      await sleep(600);
      await shot('sheet-machines');
      // the singles sit below the managed accounts: a second still at the foot of the dialog
      await b.evaluate(() => { for (const n of document.querySelectorAll('.scrim > .modal, .scrim > .modal *')) if (n.scrollHeight > n.clientHeight + 1) n.scrollTop = n.scrollHeight; return null; });
      await sleep(300);
      await shot('sheet-machines-end');
      is(`${size}: three profiles on two machines: this one first, then the paired one`, 'mac · work,mac · solo,mac · quiet,vm · work,vm · solo,vm · quiet',
         await b.evaluate(() => [...document.querySelectorAll('.modal section h3')].map(h => h.textContent.trim()).join(',')));
      is(`${size}: ...and the sheet does not scroll sideways`, false,
         await b.evaluate(() => { const s = document.querySelector('.scrim > .modal'); return !s || s.scrollWidth > s.clientWidth + 1; }));
      if (size === 'phone') {
        await open('single-quiet');
        const mq = await mark();
        await open('single-over');
        const mo = await mark();
        is('phone: a profile with no reading does not mark ☰, one over the line does', 'false true', `${mq && mq.badge} ${mo && mo.badge}`);
      }
    }

    // ── ☰'s mark, read back against the variants above (phone: the desk has no ☰) ────
    // Four answers, so a mark that is always there, or never, or that grows the bar, each fails
    // a different row.
    if (size === 'phone') {
      is('phone: a profile with every account out marks ☰', 'true', markOn && String(markOn.badge));
      is('...and ☰ names it to a reader', true, !!markOn && markOn.label.startsWith(`Menu. Claude accounts: personal: ${en['acct.exhausted'].split('{until}')[0]}`) || (markOn && markOn.label));
      // The later report is the same fleet read 6.5 hours on: personal is still out, so ☰ stays
      // marked for it, and the stale reading of work adds nothing, being yellow, not a stop.
      is('...a stale reading is yellow in the drawer and adds nothing to the mark', 'true personal-only',
         markLater && `${markLater.badge} ${/personal: /.test(markLater.label) && !/work: /.test(markLater.label) ? 'personal-only' : markLater.label}`);
      is('...the experiment off is no mark either', 'false', markOff && String(markOff.badge));
      is('...and the mark changes neither the bar nor ☰', markOff && `${markOff.bar} ${markOff.btn}`, markOn && `${markOn.bar} ${markOn.btn}`);
    }

    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  if (srv) srv.close();
}
done(0);
