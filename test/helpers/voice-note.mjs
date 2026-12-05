// test/helpers/voice-note.mjs — the composer's mic records a voice note, held like a messenger's.
// Run from phone-check.mjs: in its main run, and with `--chat-only`.
//
// Asked for from the phone: "instead of the microphone being speak mode it should be a voice note",
// then "like WhatsApp: hold to speak, and hold and go up to lock it". The mic started speak mode, a
// conversation that listens and reads back; a message spoken instead of typed had no way in.
//
// Driven with real touches (CDP Input.dispatchTouchEvent), so the press, the hold, the slide and the
// release are the pointer events a finger makes, through the app's own pointer capture. The
// microphone is the browser's for the first hold and then an oscillator this file hands the page
// (counted, and loud enough for the level), and the machine that hears is the
// fixture's (api.js `gf.fixture.hear`): the words it hears, after `gf.fixture.hearDelay` ms. Absent,
// that machine cannot hear (fixtures/jarvis.json), which is the sheet's case.
//   Watched going red against staging's committed build: there the mic is speak mode, so every row
// that holds it finds no recording, no note, no lock and no tip, and More has no Voice mode.
import { sleep } from '../../lib/browser.mjs';

export async function voiceNote({ b, is }) {
  const until = async (fn, a, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await b.evaluate(fn, a).catch(() => null); if (v) return v; await sleep(40); }
    return null;
  };
  const fixture = (k, v) => b.evaluate(([k, v]) => { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); }, [k, v]);
  const open = async (session) => {
    await b.evaluate((s) => { location.hash = `#/p/acme-api/s/${s}`; }, session);
    await until((s) => location.hash.endsWith('/' + s) && !!document.querySelector('.composer .mic-btn, .composer .speak-btn') && !!document.querySelector('.chat > .thinking'), session);
    await sleep(400);
  };
  // From here on, a microphone that is always there and always says something, counted.
  const installMic = () => b.evaluate(() => {
    window.__gum = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.__gum++;
      const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination();
      o.frequency.value = 220; g.gain.value = 0.3; o.connect(g); g.connect(d); o.start();
      return d.stream;
    };
    window.__heardNotes = [];
  });
  const mic = () => b.evaluate(() => {
    const n = document.querySelector('.composer .mic-btn') || document.querySelector('.composer .speak-btn');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  const touch = (type, p) => b.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: p.x, y: p.y }] });
  // Press, hold, and move by steps to (dx, dy) from where it went down; release unless `keep`.
  const press = async ({ hold = 900, dx = 0, dy = 0, keep = false } = {}) => {
    const p = await mic();
    if (!p) return false;
    await touch('touchStart', p);
    await sleep(hold);
    for (let i = 1; i <= 6; i++) { await touch('touchMove', { x: p.x + (dx * i) / 6, y: p.y + (dy * i) / 6 }); await sleep(30); }
    if (!keep) await touch('touchEnd', p);
    return true;
  };
  const notes = () => b.evaluate(() => document.querySelectorAll('.chat .msg.me.note').length);
  const sends = (session) => b.evaluate(async (s) => (await (await import('./api.js')).getAudit()).rows
    .filter(r => r.verb === 'fleet_send' && r.args.session === s).map(r => r.args.prompt), session);
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }).catch(() => {});

  // ── the page's first touch is the hold: the whole hold is heard ───────────────────────────────
  // A session opened from a notification has had no touch yet, and the hold is its first. A page
  // nobody has touched gets its audio suspended, and a finger going DOWN is not the touch that lifts
  // that (Chrome counts the lift, pointerup/touchend) — but a live microphone does: the capture lets
  // the app's AudioContext run from the start, measured "running" at its construction with the
  // browser's microphone and "suspended" with one made in the page. So this row uses the browser's
  // own (phone-check's fake device), on a document no touch has reached. A recorder made to wait for
  // a touch before it listened turned both rows red: what it kept began at the release, under the
  // half second a note needs, so nothing reached the machine ("null bytes") and nothing was sent.
  await fixture('gf.fixture.hear', 'the first touch was a hold');
  await fixture('gf.fixture.hearDelay', '200');
  // Loaded the way the address bar loads it: a reload the page asks for itself carries its
  // activation over (Chrome keeps it across a same-origin navigation), so this row read a touched
  // page as untouched until it went by about:blank. In the session the rows below hold the mic in,
  // so a page that follows the fleet (the Assistant goes to a session that starts working) is
  // already where they are: sent to another, it pulled them back to that one, and they held a mic
  // that was not theirs.
  const here = await b.evaluate(() => location.href.split('#')[0]);
  await b.call('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  await b.call('Page.navigate', { url: here + '#/p/acme-api/s/docs-pass' });
  await until(() => [...document.querySelectorAll('.auth-card button')].some(x => /without a passkey/i.test(x.textContent)), null, 15000);
  await b.evaluate(() => [...document.querySelectorAll('.auth-card button')].find(x => /without a passkey/i.test(x.textContent))?.click());
  await until(() => !!document.querySelector('.composer .mic-btn, .composer .speak-btn') && !!document.querySelector('.chat > .thinking'), null, 15000);
  await sleep(400);
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }).catch(() => {});
  is('a session no touch has reached yet', true, await b.evaluate(() => navigator.userActivation ? !navigator.userActivation.hasBeenActive : 'no userActivation'));
  // VOICE_SLOW_MIC=<ms> makes the browser's microphone that slow to open, as a slow runner's is on
  // a page's first ask: what the row below was red on with a hold of fixed length.
  if (+process.env.VOICE_SLOW_MIC) await b.evaluate((ms) => {
    const md = navigator.mediaDevices, real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { await new Promise(r => setTimeout(r, ms)); return real(c); };
  }, +process.env.VOICE_SLOW_MIC);
  // THE HOLD LASTS AS LONG AS THE MIC HAS BEEN HEARING, not a fixed time: a fixed 2 s hold asked
  // for 1.25 s of sound, and a runner slow to open the microphone on its first ask had less than
  // that left (26792 bytes). The seconds the recorder's own processor is handed are counted, the
  // finger stays down until there are 1.5 of them, and the note must carry them. A recorder that
  // waits for a touch is handed none while the finger is down: the wait runs out, and red.
  await b.evaluate(() => {
    window.__micSec = 0;
    const d = Object.getOwnPropertyDescriptor(ScriptProcessorNode.prototype, 'onaudioprocess');
    Object.defineProperty(ScriptProcessorNode.prototype, 'onaudioprocess', { configurable: true, get: d.get,
      set(f) { d.set.call(this, f && function (e) { window.__micSec += e.inputBuffer.duration; return f.call(this, e); }); } });
  });
  await press({ hold: 900, keep: true });
  await until(() => window.__micSec >= 1.5, null, 15000);
  await touch('touchEnd', await mic());
  // 16 kHz 16-bit is 32000 bytes a second: 1.5 s heard, less the buffer the release cuts.
  const firstHeard = await until(() => (window.__heardNotes || [])[0]?.bytes, null, 5000);
  is('...held as its first touch, the mic is heard for the whole hold', true, firstHeard > 40000 || `${firstHeard} bytes`);
  is('...and its words are sent', 'the first touch was a hold',
     await (async () => { for (let i = 0; i < 60; i++) { const s = await sends('docs-pass'); if (s.includes('the first touch was a hold')) return 'the first touch was a hold'; await sleep(100); } return null; })());
  await until(() => !document.querySelector('.chat .msg.me.sending'), null, 6000);
  await installMic();

  // The oscillator below is an AudioContext of the page's own with no capture behind it, which
  // Chrome holds suspended on a page nobody has touched (the row above has the browser's mic,
  // whose capture lifts that). One real tap on the chat's empty foot, then, or the stand-in is
  // silent and the app's level and recording with it, until the finger lifts.
  await open('docs-pass');
  const foot = await b.evaluate(() => { const r = document.querySelector('.chat > .thinking').getBoundingClientRect(); return { x: Math.round(r.x + 20), y: Math.round(r.y + r.height / 2) }; });
  await touch('touchStart', foot); await sleep(40); await touch('touchEnd', foot);

  // ── held, the mic records; let go, it is sent, heard, and its words are the message ──────────
  const WORDS = 'rerun the billing-svc migration and tell me when it is green';
  await fixture('gf.fixture.hear', WORDS);
  await fixture('gf.fixture.hearDelay', '1200');
  await open('docs-pass');
  const before = { gum: await b.evaluate(() => window.__gum), rec: await b.evaluate(() => window.__rec?.starts || 0), sent: (await sends('docs-pass')).length };
  await press({ hold: 1200, keep: true });
  is('holding the mic records: the bar is the recording', true, await b.evaluate(() => !!document.querySelector('.composer-row .vn-strip.holding')));
  is('...with the microphone asked for', true, (await b.evaluate(() => window.__gum)) > before.gum);
  is('...and not speak mode: nothing listens for a turn, nothing says it is on', 'no speak mode',
     await b.evaluate((n) => ((window.__rec?.starts || 0) > n || document.querySelector('.speak-state') ? 'speak mode' : 'no speak mode'), before.rec));
  is('...with a live level from the microphone', true, Number(await b.evaluate(() => document.querySelector('.composer-row').style.getPropertyValue('--vn-lv')) || 0) > 0.2);
  is('...the strip says how long, and how to cancel', true, await b.evaluate(() => /^\d+:\d\d$/.test(document.querySelector('.vn-strip .vn-time')?.textContent || '') && !!document.querySelector('.vn-strip .vn-slide')));
  is('...and the bar is the height it was', true, await b.evaluate(() => {
    const s = document.querySelector('.vn-strip')?.getBoundingClientRect(), r = document.querySelector('.composer-row')?.getBoundingClientRect();
    return !!s && Math.abs(s.height - r.height) < 1 && Math.abs(s.top - r.top) < 1;
  }));
  const p0 = await mic();
  await touch('touchEnd', p0);
  is('let go, the note is in the chat at once', true, !!(await until(() => document.querySelector('.chat .msg.me.note .note-wait.shimmer'), null, 1000)));
  is('...the bar is the composer again', false, await b.evaluate(() => !!document.querySelector('.vn-strip')));
  // 16 kHz 16-bit mono is 32000 bytes a second: a second held is ~0.8 s of sound after the hold's
  // first 200 ms. Half a second is the floor, so a note heard only from its release is red.
  is('...and the machine was sent the hold as a WAV, never anything else', true, !!(await until(() => (window.__heardNotes || []).some(n => n.riff === 'RIFFWAVE' && n.bytes > 16000), null, 3000)));
  is('its words take the shimmer\'s place when the machine has heard them', WORDS,
     await until(() => [...document.querySelectorAll('.chat .msg.me')].filter(m => m.querySelector('.note-mark'))
       .map(m => m.querySelector('.bubble').textContent.trim()).find(t => t.includes('billing-svc')), null, 5000));
  is('...and the agent is sent those words, as an ordinary message', WORDS,
     await (async () => { for (let i = 0; i < 60; i++) { const s = await sends('docs-pass'); if (s.length > before.sent) return s[s.length - 1]; await sleep(100); } return null; })());
  await until(() => !document.querySelector('.chat .msg.me.sending'), null, 6000);
  await sleep(1500);
  is('...once, in the chat, with its mark', '1 1', await b.evaluate((w) => {
    const m = [...document.querySelectorAll('.chat .msg.me')].filter(x => x.querySelector('.bubble')?.textContent.trim() === w);
    return `${m.length} ${m.filter(x => x.querySelector('.who .note-mark')).length}`;
  }, WORDS));

  // ── slid up onto the lock: it records on, and only ↑ sends it ──────────────────────────────
  const n1 = await notes(), s1 = (await sends('docs-pass')).length;
  await press({ hold: 600, dy: -110 });
  is('slid up, it locks: the recording goes on after the finger lifts', true, !!(await until(() => document.querySelector('.vn-strip.locked'), null, 1000)));
  is('...with ✕ and ↑ in the strip', true, await b.evaluate(() => !!document.querySelector('.vn-strip.locked .vn-trash') && !!document.querySelector('.vn-strip.locked .vn-send')));
  await sleep(700);
  is('...and letting go sent nothing', n1, await notes());
  await b.evaluate(() => document.querySelector('.vn-strip.locked .vn-send')?.click());
  is('↑ sends it', true, !!(await until((n) => document.querySelectorAll('.chat .msg.me.note').length > n, n1, 2000)));
  await (async () => { for (let i = 0; i < 60; i++) { if ((await sends('docs-pass')).length > s1) return; await sleep(100); } })();
  is('...once', s1 + 1, (await sends('docs-pass')).length);
  await until(() => !document.querySelector('.chat .msg.me.sending'), null, 6000);
  await sleep(1200);

  // ── slid left past the line: thrown away ──────────────────────────────────────────────────
  const h2 = await b.evaluate(() => window.__heardNotes.length), s2 = (await sends('docs-pass')).length, n2 = await notes();
  const p2 = await mic();
  await touch('touchStart', p2);
  await sleep(600);
  for (let i = 1; i <= 3; i++) { await touch('touchMove', { x: p2.x - 16 * i, y: p2.y }); await sleep(30); }
  is('slid half-way left, it still records, and "slide to cancel" goes with the finger', true, await b.evaluate(() => {
    const s = document.querySelector('.vn-strip.holding .vn-slide');
    return !!s && new DOMMatrix(getComputedStyle(s).transform).m41 < -20;
  }));
  for (let i = 4; i <= 10; i++) { await touch('touchMove', { x: p2.x - 16 * i, y: p2.y }); await sleep(30); }
  is('slid past the line, the strip goes', true, !!(await until(() => !document.querySelector('.vn-strip.holding'), null, 1000)));
  await touch('touchEnd', p0);
  await sleep(1800);
  is('...and nothing is sent, nothing heard, nothing in the chat', `${n2} ${h2} ${s2}`,
     `${await notes()} ${await b.evaluate(() => window.__heardNotes.length)} ${(await sends('docs-pass')).length}`);

  // ── a tap records nothing, and says how ───────────────────────────────────────────────────
  const g3 = await b.evaluate(() => window.__gum);
  const p3 = await mic();
  await touch('touchStart', p3); await sleep(60); await touch('touchEnd', p3);
  is('a tap says how: hold to record', 'Hold to record, release to send', await until(() => document.querySelector('.composer .vn-tip')?.textContent.trim(), null, 1000));
  is('...without moving the bar', 'absolute', await b.evaluate(() => { const n = document.querySelector('.composer .vn-tip'); return n ? getComputedStyle(n).position : 'no tip'; }));
  // On top where it is drawn: the Assistant's button floats over the bar's right side, and a tip
  // under it read "Hold to record, rele" in the frames, the rest under the button.
  is('...and nothing lies over it', 'the tip', await b.evaluate(() => {
    const n = document.querySelector('.composer .vn-tip'); if (!n) return 'no tip';
    // The tip lets touches through (pointer-events: none), which hit-testing honours too: for the
    // question "what is drawn on top here" it has to take part, just for the asking.
    n.style.pointerEvents = 'auto';
    const r = n.getBoundingClientRect(), at = [r.left + 6, r.left + r.width / 2, r.right - 6].map(x => document.elementFromPoint(x, r.top + r.height / 2));
    n.style.pointerEvents = '';
    if (r.left < 0 || r.right > innerWidth) return `past the edge (${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth})`;
    const over = at.find(e => !n.contains(e)); return over ? `under ${over.closest('[class]')?.className}` : 'the tip';
  }));
  await sleep(400);
  is('...and records nothing: the microphone was not even asked for', `${g3} false`, `${await b.evaluate(() => window.__gum)} ${await b.evaluate(() => !!document.querySelector('.vn-strip'))}`);

  // ── a machine that cannot hear: the sheet says so, and the note stays ─────────────────────
  await fixture('gf.fixture.hear', null);
  await open('cache-keys');
  const s4 = (await sends('cache-keys')).length;
  await press({ hold: 900 });
  is('the machine cannot hear: the sheet speak mode uses says so', 'Voice isn’t set up on laptop',
     await until(() => document.querySelector('.scrim > .modal .voice-setup')?.closest('.modal').querySelector('header h2')?.textContent, null, 4000));
  is('...and never offers the device\'s dictation for a note', false,
     await b.evaluate(() => [...document.querySelectorAll('.voice-setup footer button')].some(n => /dictation/i.test(n.textContent))));
  await b.evaluate(() => [...document.querySelectorAll('.voice-setup footer button')].find(n => /close/i.test(n.textContent))?.click());
  is('...the note is kept, said not transcribed, with Retry', true,
     !!(await until(() => { const m = document.querySelector('.chat .msg.me.note.failed'); return m && /Not transcribed/.test(m.querySelector('.who').textContent) && !!m.querySelector('.retry'); }, null, 3000)));
  is('...and nothing was sent', s4, (await sends('cache-keys')).length);
  await fixture('gf.fixture.hear', 'the cache-keys note, heard on the second try');
  await fixture('gf.fixture.hearDelay', '300');
  await b.evaluate(() => document.querySelector('.chat .msg.me.note.failed .retry')?.click());
  is('Retry hears the kept note, and sends its words once', 'the cache-keys note, heard on the second try',
     await (async () => { for (let i = 0; i < 80; i++) { const s = await sends('cache-keys'); if (s.length > s4) return s.length === s4 + 1 ? s[s.length - 1] : `sent ${s.length - s4} times`; await sleep(100); } return null; })());

  // ── Voice mode, which the mic was: in More now ────────────────────────────────────────────
  // (A machine that hears, so it goes straight to listening rather than to the sheet.)
  await fixture('gf.fixture.hear', 'voice mode');
  await open('types');
  await b.evaluate(() => document.querySelector('.sess-head .more-btn')?.click());
  is('Voice mode is in the session\'s More', 'Voice mode', await until(() => document.querySelector('.menu .voice-mode')?.textContent.trim(), null, 2000));
  await b.evaluate(() => document.querySelector('.menu .voice-mode')?.click());
  is('...on, the composer says it is on and how to stop it', true, !!(await until(() => { const s = document.querySelector('.composer .speak-state'); return s && /Voice mode/.test(s.textContent) && !!s.querySelector('.vm-stop'); }, null, 3000)));
  is('...the mic is its off switch meanwhile, and says so', 'Turn voice mode off', await b.evaluate(() => document.querySelector('.composer .mic-btn')?.getAttribute('aria-label')));
  // The button moves on the frame after the pill appears (assistant.jsx useAboveComposers), so it
  // is asked again until a second has passed: what is read is what settles, and a button that never
  // moves is still red. Measured on the client before it moved: "under as-launch".
  let stopTop = '';
  for (let i = 0; i < 20 && stopTop !== 'Stop'; i++) {
    if (i) await sleep(50);
    stopTop = await b.evaluate(() => {
      const n = document.querySelector('.composer .speak-state .vm-stop'); if (!n) return 'no Stop';
      const r = n.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return n.contains(e) ? 'Stop' : `under ${e?.closest('[class]')?.className}`;
    });
  }
  is('...with nothing over its Stop', 'Stop', stopTop);
  await b.evaluate(() => document.querySelector('.composer .speak-state .vm-stop')?.click());
  is('...and Stop turns it off', true, !!(await until(() => !document.querySelector('.composer .speak-state'), null, 2000)));

  await fixture('gf.fixture.hear', null);
  await fixture('gf.fixture.hearDelay', null);
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
}
