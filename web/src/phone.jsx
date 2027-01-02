// web/src/phone.jsx — the phone's app: web/ui's one app (web/ui/app.jsx), behind the passkey lock,
// over fleet-serve. Built to web/phone.js (vite.config.mjs) and loaded by web/index.html.
//
// What is the phone's own is only what no other app has: the lock (lock.jsx), the adapter over
// fleet-serve (adapter.js), push (push.js) and the service worker's ways in (a tapped notification,
// a new shell taking over). Every screen is web/ui's, the same ones the team app draws.
import './scan.js';                         // first: it takes a scanned code out of the address
import { render } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import * as api from '../api.js';
import * as pk from '../passkey.js';
import { openAsks } from '../ui/asks.jsx';
import * as push from './push.js';
import { FleetProvider, useFleet } from '../ui/adapter.jsx';
import { FleetApp } from '../ui/app.jsx';
import { closeMenu } from '../ui/shell.jsx';
import { Toasts, usePoll, pollsRetry, ago, Btn, toast } from '../ui/ui.jsx';
import { SkelLine } from '../ui/skeleton.jsx';
import { go } from '../ui/history.js';
import { useLang } from '../ui/lang.js';
import { LateGate, later } from '../ui/late.jsx';
import { useModeLate, modeLateAlready, askModeAgain, askHome } from '../ui/mode.jsx';
import { unbind } from '../ui/agent.js';
import { t } from '../ui/i18n.js';
import { phoneAdapter } from './adapter.js';
import { Lock } from './lock.jsx';
import * as lc from './listcache.js';
// The same stylesheets as the team app, in its order (ee/team/web/src/main.jsx), less its own.
// brand/ is not in the npm package, so its tokens are bundled into phone.css rather than linked.
// The fonts are vendored (web/fonts/fonts.css, linked from index.html), and so is xterm's CSS.
import '../../brand/tokens.css';
import '../ui/modality.js'; // the focus ring follows the keyboard, not a tap
import '../ui/ui.css';
import '../ui/skin.css';
import '../ui/terminal.css';
import '../ui/connect.css';

// A notification's way in (sw.js opens the app on one of these, or posts it to an open window).
// The old screens' names, mapped to the pages that have their content now. Read once at boot and
// spent after the unlock, never instead of it.
const WAYS_IN = { '#jarvis': '/', '#waiting': '/queue', '#reviews': '/reviews', '#asks': '/' };
let wantPlace = WAYS_IN[location.hash] || null;
// The permission push opens the app FOR the cards: they open by themselves (asks.jsx is folded otherwise).
if (location.hash === '#asks') openAsks();
if (location.hash === '#jarvis') askHome();
if (wantPlace) { try { history.replaceState(null, '', location.pathname + location.search + '#/'); } catch {} }
// A LINK IS THE OTHER THING THAT SAYS WHERE TO GO: an address naming a place (a link opened, a desk
// tab reloaded after its session ran out) is where the FIRST unlock of this page lands. Spent once:
// a relock later is a login like any other, and a login lands on the main page.
let linkPlace = !wantPlace && location.hash && location.hash !== '#/' && location.hash !== '#';

// What is true of every page goes across the top of all of them (web/ui's demo bar): demo data,
// or a server that stopped answering. THE FLEET STAYS ON SCREEN WHEN IT DOES: the poll keeps the
// last answer, and the bar says how old it is — the question this app answers is "is anything
// blocked on me", and the answer from ten minutes ago, dated, is worth more than a blank page.
//   ONE LOST READ IS NOT A COMPUTER THAT IS AWAY. A phone coming back from the background has dead
// connections, so its first read often fails and the next one works, and the bar said "asleep, off or
// offline" of a computer that was answering. So nothing is said until SILENT_MS after the first
// question that got no answer, failed or still out (useSilence).
//   A DEVICE WITH NO NETWORK IS SAID AT ONCE, and as that: the computer has nothing to do with it. But
// only when a read has failed too. On the computer itself the app works without a network.
function Bar({ error, silent, okAt }) {
  const off = navigator.onLine === false && (error || silent);
  const say = error instanceof api.AuthError ? '' : off ? 'noNetwork' : silent ? 'offline' : '';
  const [, redraw] = useState(0);
  // The age goes on while nothing is answered, and then nothing else draws the bar again.
  useEffect(() => { if (!say) return undefined; const iv = setInterval(() => redraw(n => n + 1), 10000); return () => clearInterval(iv); }, [say]);
  if (api.mode() === 'fixtures') return <div class="demo-bar" role="status">{t('lock.fixturesGate')}</div>;
  if (!say) return null;
  const when = okAt ? { ago: ago((Date.now() - okAt) / 1000) } : null;
  return <div class="demo-bar off" role="status">{say === 'noNetwork' ? (when ? t('phone.noNetwork', when) : t('phone.noNetworkNever'))
    : when ? t('phone.offline', when) : t('phone.offlineNever')}</div>;
}

// A read that got no answer at all. One with a status was answered, and so was a refused sign-in.
const noAnswer = (e) => !e?.status && !(e instanceof api.AuthError);

// HOW LONG THE COMPUTER HAS SAID NOTHING: true from SILENT_MS after the first question without an
// answer, until the next answer. A refused sign-in is an answer. Put away, the page forgets the count,
// so it starts anew with the question asked on coming back; and it starts anew when the device gets its
// network back, since what failed before that says nothing about the computer.
const SILENT_MS = 6000;
function useSilence() {
  const [silent, setSilent] = useState(false);
  const [, redraw] = useState(0);
  const timer = useRef(null);
  const c = useRef(null);
  if (!c.current) {
    const stop = () => { clearTimeout(timer.current); timer.current = null; setSilent(false); };
    const start = () => { stop(); timer.current = setTimeout(() => setSilent(true), SILENT_MS); };
    c.current = { stop, start, asked: () => { if (!timer.current && !document.hidden) start(); } };
  }
  useEffect(() => {
    const { stop, start } = c.current;
    const hide = () => { if (document.hidden) stop(); };
    const net = () => { if (navigator.onLine !== false && timer.current) { start(); pollsRetry(); } redraw(n => n + 1); };
    document.addEventListener('visibilitychange', hide);
    addEventListener('online', net); addEventListener('offline', net);
    return () => { clearTimeout(timer.current); document.removeEventListener('visibilitychange', hide); removeEventListener('online', net); removeEventListener('offline', net); };
  }, []);
  return { silent, asked: c.current.asked, answered: c.current.stop };
}

// The one-tap offer of notifications (push.js offerWanted says when), on the first page, as it was
// on the old Projects screen. Called from the tap: push.enable()'s first await is the permission
// request itself, so the gesture is still live when iOS asks whether it counts as one.
const atHome = () => /^#?\/?$/.test(location.hash || '');
function PushOffer() {
  const [want, setWant] = useState(false);
  const [home, setHome] = useState(atHome);
  useEffect(() => { const f = () => setHome(atHome()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      let laterAt = 0;
      try { laterAt = Number(localStorage.getItem(push.LATER_KEY)) || 0; } catch {}
      const base = { server: api.mode() === 'server', token: api.haveToken(), blocked: push.blockedReason(t), laterAt };
      if (!push.offerWanted({ ...base, on: false })) return;            // decided without asking anything
      let on = true;
      try { on = !!(await push.state(t)).on; } catch {}
      if (live) setWant(push.offerWanted({ ...base, on }));
    })();
    return () => { live = false; };
  }, []);
  if (!want || !home) return null;
  const turnOn = async () => {
    try { await push.enable(t); setWant(false); toast(t('push.onNow'), 'good'); }
    catch (e) { if (push.permission() === 'denied') setWant(false); toast(String((e && e.message) || e), 'bad'); }
  };
  const later = () => { try { localStorage.setItem(push.LATER_KEY, String(Date.now())); } catch {} setWant(false); };
  return (
    <div class="notify-bar" role="status">
      <span class="grow">{t('push.offer')}</span>
      <span class="notify-btns"><Btn kind="primary sm" onClick={turnOn}>{t('push.turnOn')}</Btn><Btn kind="ghost sm" onClick={later}>{t('push.notNow')}</Btn></span>
    </div>
  );
}

// LAST TIME'S LIST, UNTIL THIS TIME'S LANDS (listcache.js). The first read after an unlock is the
// slowest the app makes, so the page paints the list this phone saw last, opened with a key only a
// live session is given, and says how old it is: in the top bar on a phone, and beside the
// sidebar's "Projects" heading on a desk, which has no top bar (ui.css shows one of the two). Both
// are out of the flow, so the line comes and goes without moving the list under a thumb or a
// pointer. Every fresh list is sealed for next time; the key is forgotten when the app locks.
function AsOfLast({ at }) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  return <span class="muted small as-of" role="status" data-refreshing>{s < 60 ? t('skel.asOfNow') : t('skel.asOf', { n: Math.round(s / 60) })}</span>;
}

function Phone() {
  const fleet = useFleet();
  const { silent, asked, answered } = useSilence();
  const { data, error } = usePoll(async () => {
    asked();
    let d;
    try { d = await fleet.projects(); } catch (e) { if (e instanceof api.AuthError) answered(); throw e; }
    answered();
    lc.seal(d).catch(() => {});
    return d;
  }, 5000, [], { again: noAnswer });
  const [last, setLast] = useState(null);
  useEffect(() => { let live = true; lc.open().then((x) => { if (live && x) setLast(x); }, () => {}); return () => { live = false; }; }, []);
  const okAt = useRef(0);
  useEffect(() => { if (data) okAt.current = Date.now(); }, [data]);
  useEffect(() => { push.sync(); }, []);
  const shown = data || last?.data;
  const old = !data && last ? last.at : 0;
  const asOf = old ? () => <AsOfLast at={old} /> : undefined;
  return (
    <FleetApp name="ghostfleet" sub={t('lock.tagline')} projects={shown?.projects} hosts={shown?.hosts}
              frame={{ banner: <><Bar error={error} silent={silent} okAt={okAt.current || old} /><PushOffer /></>,
                       topEnd: asOf, listNote: asOf }} />
  );
}

function Root() {
  useLang();                                  // a language change redraws everything
  const [locked, setLocked] = useState(true);
  // A sign-in is held and the server has not said yet whether it is still good. Neither locked nor
  // in: the card's button would ask for a face nobody needs, and nothing of the machine's is drawn
  // on the word of this page. A launch that holds none is locked, and says so in its first frame.
  const [asking, setAsking] = useState(api.mayResume);
  const [ver, setVer] = useState(0);          // a new session is a new app: nothing kept from the last one
  //   `refused`: the server turned a read down. What that read carried is forgotten already (api.js refused), and no
  // more is: the copy the tab keeps is every page's of this tab. A page that had none of its own, already left but still
  // running for a moment, threw away the one the page after it had just started with, and that one opened on the lock.
  const lock = ({ refused = false } = {}) => {
    if (!refused) api.clearToken();
    lc.drop();
    unbind();
    setLocked(true);
    // Pointed at another server (adapter.js choose): its answer is waited for as a launch waits for its own.
    if (!api.known() && !wait.open) { wait.open = wait.moved = true; redraw(); askIn(false); }
  };
  const fleet = useMemo(() => phoneAdapter({ lock, go, place: () => null }), [ver]);
  const [late, setLate] = useState(false);
  const [, bump] = useState(0);
  const redraw = () => bump((n) => n + 1);
  const modeLate = useModeLate();

  // §5: a passkey whenever there is no live session. The token dies after 15 minutes without a
  // request, and that expiry is what brings the sensor back.
  useEffect(() => {
    let hidByCeremony = false;
    const vis = () => {
      if (document.hidden) { hidByCeremony = pk.busy(); return; }   // the Face ID sheet hides the page too
      api.askNow();                          // what was out when the phone went to sleep may never be answered
      if (!hidByCeremony) pk.arm();
      hidByCeremony = false;
      if (!api.haveAccess()) { if (!locked) lock(); else if (!asking) tryAuto(); }
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [locked, asking]);

  const landed = () => {
    pk.release();
    const to = wantPlace || (linkPlace ? null : '/');
    wantPlace = null; linkPlace = false;
    // Replaced, not pushed: an entry pushed while the lock is what is painted is previewed as the
    // lock by iOS's back swipe.
    if (to) { try { history.replaceState(null, '', location.pathname + location.search + '#' + to); } catch {} }
    setVer(v => v + 1);
    setLocked(false); setAsking(false);
    if (!api.localTrusted()) pk.prepareFresh().catch(() => {});
  };
  const tryAuto = () => {
    if (document.hidden || !api.known()) return;       // its one attempt is kept for when there is a server to sign in to
    pk.autoUnlock().then((r) => { if (r === 'ok') landed(); }).catch(() => {});
  };
  // A reload of this same page process can still have its session (the app took a new client):
  // that goes back to where it was. A cold launch has none and gets one automatic attempt.
  //   NO ANSWER IS NOT "SIGNED OUT", and no answer to the question before it, is there a fleet here at all (api.js found),
  // is not "no". Neither has a time limit, and a slow computer left a grey line for as long as it hung, or was taken for
  // a page of demo data. Past a few seconds the page says the computer isn't answering (ui/late.jsx), and that is all
  // that changes: the sign-in is kept as it is, no face is asked for, and the answer still counts by what it says whenever
  // it comes, the first one of however many tries. One that ends with no answer is asked again by itself.
  const wait = useRef({ open: true, late: false, moved: false }).current;
  const askIn = (again) => api.found().then(() => api.localTrusted() ? 'ok' : pk.resume()).then((r) => {
    if (!wait.open) return;
    if (r === 'offline' && wait.late) { if (again) later(() => askIn(true)); return; }
    wait.open = false;
    if (r === 'ok') { if (wait.late) modeLateAlready(); if (!wait.moved) linkPlace = true; landed(); return; }
    setAsking(false); redraw();
    if (r !== 'offline') tryAuto();
  }).catch(() => { if (wait.open) { wait.open = false; setAsking(false); redraw(); } });
  useEffect(() => {
    pk.arm();
    askIn(true);
    const back = () => { api.askNow(); };
    addEventListener('online', back);
    return () => removeEventListener('online', back);
  }, []);
  const waiting = locked && (asking || !api.known());
  useEffect(() => {
    if (!waiting) return;
    wait.late = false;
    const id = later(() => { wait.late = true; setLate(true); });
    return () => { clearTimeout(id); setLate(false); };
  }, [waiting]);

  // The card is one element through both waits, this one and the app's own first read (ui/mode.jsx): drawn anew it would
  // put its ship back, drop the focus on Try again and be read out twice. Whoever holds no sign-in has the lock's card up,
  // which says it too: where the app is talking to, and the way to another computer, are on that one.
  const card = locked ? asking && late : modeLate;
  const askAgain = () => (!locked ? askModeAgain(fleet) : api.known() ? askIn(false) : api.askNow());
  return <>
    {card ? <LateGate name="ghostfleet" sub={t('lock.tagline')} ask={askAgain} /> : null}
    {!locked ? <FleetProvider adapter={fleet}><Phone key={ver} /></FleetProvider>
      : !asking ? <><Lock onIn={landed} connection={fleet.settings.connection} late={late} ask={askAgain} /><Toasts /></>
      : card ? null : <div class="auth" aria-busy="true"><SkelLine /></div>}
  </>;
}

// THE SHELL IS CACHE-FIRST, so a deploy reaches a phone that already has the app only when
// something re-navigates. When a new worker takes control, reload — never mid-sentence: a draft
// lives in memory, so a reload waits until nothing is being typed.
//   AND NEVER IN THE MIDDLE OF FACE ID. The new worker takes control a second or two into the
// first open after a deploy, which is while the automatic attempt has its sheet up, and the
// reload threw that ceremony away: the new page had no token yet, so it asked again, and the
// owner saw the sheet twice for one unlock. So the swap waits for any ceremony in flight (the
// automatic one, an unlock tap, a destructive verb's fresh assertion; passkey.js pending) and
// reloads once it has ended, however it ended. Ended with a token, the reload keeps it
// (api.js, sessionStorage) and resume() lands without a sensor. The check is a short poll, not
// an event: it is the typing rule's shape, and a ceremony lasts at most the sheet's timeout.
//   Disarmed as it goes, so the page on its way out does not start a sheet of its own in the
// moment between location.reload() and the new page committing.
// Not in the relay's frame: its origin is opaque, so there is no worker to register, and merely
// reading navigator.serviceWorker there throws, which would end this module before render().
// The bootstrap around the frame is the installed app, with a worker of its own.
if (!api.bridged() && 'serviceWorker' in navigator) {
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
  push.askShellVersion();
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const what = ev?.data?.open, to = what === 'jarvis' || what === 'asks' ? '/' : what === 'waiting' ? '/queue' : null;
    if (!to) return;
    closeMenu();
    // Opened over the page they are on, where that one draws them: a ghost's chat is not left for it.
    if (what === 'asks' && openAsks()) return;
    if (what === 'jarvis') askHome();
    if (api.haveAccess()) go(to); else wantPlace = to;
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    const typing = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && !!a.value; };
    const swap = () => {
      if (typing()) { setTimeout(swap, 5000); return; }
      if (pk.pending()) { setTimeout(swap, 250); return; }
      pk.release();
      location.reload();
    };
    swap();
  });
}
// Installed, by either signal: iOS has honoured navigator.standalone since before the media query
// existed, and the two have not always agreed.
const markStandalone = () => { try { document.documentElement.classList.toggle('standalone', push.standalone()); } catch {} };
markStandalone();
addEventListener('resize', markStandalone);
addEventListener('orientationchange', markStandalone);

render(<Root />, document.getElementById('app'));
