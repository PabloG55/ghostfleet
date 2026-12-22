// THE UPDATE BUTTON (Settings). A person who never opens a terminal sees that a new version is out
// where Settings shows the computer's state, presses Update once, and watches it land in a sheet.
// bin/fleet-update does the work (fleet-serve's updateRoutes says how it is started and who may);
// this asks for it and watches. Nothing here moves the page: the notice is the last thing in its
// panel, it is drawn only once the computer has answered, and everything after the tap happens in
// the sheet.
//
// THE COMPUTER RESTARTS ITS OWN GHOSTFLEET HALFWAY THROUGH, so the sheet loses its connection on
// purpose. A read that fails then is "reconnecting", not an error, until BACK_WITHIN has passed. It
// is done when the computer answers again from a ghostfleet that started after the run did, on the
// version the run installed: never on the run's own word alone, which a daemon that did not come
// back would leave saying "done" for ever.
import { useState, useEffect, useRef } from 'preact/hooks';
import { Btn, Modal, pollsRetry } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';

export const STEPS = ['code', 'install', 'daemon', 'sessions'];
const STEP_WORD = { code: 'update.step.code', install: 'update.step.install', daemon: 'update.step.restart', sessions: 'update.step.sessions' };
const POLL = 1500;
export const BACK_WITHIN = 180;          // seconds the computer may be silent before the sheet says so
// What trying again can fix. The rest are this copy's own state (a branch of its own, edits), which
// a second tap would only refuse again.
const RETRY = new Set(['fetch', 'npm', 'install', 'interrupted', 'start', 'other']);
const FAIL = { fetch: 'fetch', npm: 'install', install: 'install', interrupted: 'interrupted', owner: 'owner', start: 'start', mismatch: 'restart', norestart: 'restart',
  branch: 'local', dirty: 'local', diverged: 'local', unrelated: 'local', ff: 'local' };
export const failWord = (code) => `update.fail.${FAIL[code] || 'other'}`;
export const retryable = (code) => RETRY.has(FAIL[code] ? code : 'other');

const same = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

// What the sheet shows, from the last answer and how long the computer has been silent. Pure, so the
// suite asks it every state without a browser.
//   st    the last GET /api/update answer, or null before the first
//   lost  seconds since the last answer while reads are failing; 0 when the last one answered
//   held  seconds the run has been past its restart while the OLD ghostfleet goes on answering
// → { state: running|gone|done|failed, step (the one in progress; 4 = all done), ... }
export function updateView(st, lost = 0, held = 0) {
  const job = st && st.job, cur = (st && st.current) || {};
  if (!job) return lost >= BACK_WITHIN ? { state: 'gone', step: 0 } : { state: 'running', step: 0, reconnecting: lost > 0 };
  if (job.phase === 'failed') return { state: 'failed', code: job.code || 'other' };
  if (job.code === 'uptodate') return { state: 'done', step: 4, version: cur.version || job.from, uptodate: true };
  const at = STEPS.indexOf(job.phase);                  // -1 once the run says done
  const past = at === 3 || job.phase === 'done';         // the run has restarted the computer's ghostfleet
  const back = cur.started >= job.started;               // ...and this answer is from the one that came back
  const landed = back && (job.to_commit && cur.commit ? same(cur.commit, job.to_commit) : !!job.to && cur.version === job.to);
  if (landed) {
    const busy = job.phase === 'sessions' ? job.busy : 0;
    return { state: 'done', step: busy ? 3 : 4, version: cur.version, busy };
  }
  // Nothing on this computer restarts ghostfleet when it stops (it was started by hand): the new
  // version is in place and the next start runs it.
  if (job.daemon === 'none' && past) return { state: 'done', step: 4, version: job.to, later: true };
  if (back && past) return { state: 'failed', code: 'mismatch' };
  // The restart was asked for and never happened: the old one is still the one answering.
  if (past && !back && lost === 0 && held >= BACK_WITHIN) return { state: 'failed', code: 'norestart' };
  // A silent computer mid-run is the restart: it is the one step that takes the server away, and it
  // can come a second after the last answer (an install quicker than one read), so the last phase
  // read is no guide. If it was this device's own network instead, the next answer puts it back.
  const step = lost > 0 || at < 0 || at >= 2 ? 2 : at;
  if (lost >= BACK_WITHIN) return { state: 'gone', step };
  return { state: 'running', step, reconnecting: lost > 0 };
}

function said(v, part) {
  if (v.state === 'failed') return t(failWord(v.code));
  if (v.state === 'gone') return t('update.say.gone');
  if (v.state === 'running') return t(v.step >= 2 ? 'update.say.restarting' : 'update.say.working');
  if (v.uptodate) return t('update.say.uptodate');
  if (v.later) return t('update.say.later', { v: v.version });
  const last = part.installed() ? t(part.touch() ? 'update.say.relaunchPhone' : 'update.say.relaunchApp') : t('update.say.reload');
  return [t('update.say.done', { v: v.version }), v.busy ? t('update.say.busy', { n: v.busy }) : '', last].filter(Boolean).join(' ');
}

function Sheet({ part, first, onRetry, onClose }) {
  const [st, setSt] = useState(null);
  const [lost, setLost] = useState(0);
  const [err, setErr] = useState('');                    // the tap itself was refused
  const lastOk = useRef(Date.now());
  const lastStep = useRef(0);
  const pastSince = useRef(0);
  useEffect(() => {
    let live = true, timer = 0;
    // Nobody looking: nothing is asked (a read is use, and would hold the sign-in open for as long
    // as this sheet is up), and the time away is not the computer's silence.
    const read = () => (document.hidden ? Promise.resolve().then(() => { lastOk.current = Date.now(); }) : part.read()).then(
      (v) => {
        if (!v) return;
        if (!live) return;
        // Back after a silence: the rest of the screen's reads failed through it too, and are asked again now.
        if (Date.now() - lastOk.current > POLL * 1.5) pollsRetry();
        lastOk.current = Date.now(); setLost(0); setSt(v);
      },
      () => { if (live) setLost(Math.max(1, Math.round((Date.now() - lastOk.current) / 1000))); })
      .finally(() => { if (live) timer = setTimeout(read, POLL); });
    if (!first) read();
    else first.then((v) => { if (!live) return; if (v && v.job) setSt({ current: v.current, job: v.job }); read(); },
      (e) => {
        if (!live) return;
        if (e && e.status === 409 && e.why === 'running') return read();      // one is already going: watch it
        setErr(e && e.status === 409 ? 'uptodate' : e && e.status === 403 ? 'owner' : 'start');
      });
    return () => { live = false; clearTimeout(timer); };
  }, []);
  const job = st && st.job;
  const waiting = !!job && (job.phase === 'sessions' || job.phase === 'done') && !(st.current && st.current.started >= job.started);
  if (!waiting) pastSince.current = 0; else if (!pastSince.current) pastSince.current = Date.now();
  const held = pastSince.current ? (Date.now() - pastSince.current) / 1000 : 0;
  const v = err === 'uptodate' ? { state: 'done', step: 4, uptodate: true } : err ? { state: 'failed', code: err } : updateView(st, lost, held);
  if (v.state === 'running' || v.state === 'gone') lastStep.current = v.step;
  // A failure keeps the list, with the step it stopped on marked, so the sheet does not change shape.
  const step = v.state === 'failed' ? lastStep.current : v.step;
  const mark = (i) => (v.state === 'failed' && i === step ? 'bad' : i < step ? 'done' : i === step ? 'now' : '');
  const icon = { bad: 'warning', done: 'check', now: 'hourglass', '': 'clock' };
  const done = v.state === 'done';
  const browserDone = done && !v.uptodate && !v.later && !part.installed();
  return (
    <Modal title={t('update.title')} onClose={onClose} sheet>
      <div class="modal-body update-body">
        <ol class="update-steps">
          {STEPS.map((k, i) => (
            <li key={k} class={mark(i)} aria-current={mark(i) === 'now' ? 'step' : undefined}>
              <Icon name={icon[mark(i)]} /> <span>{t(STEP_WORD[k])}</span>
            </li>
          ))}
        </ol>
        <p class={`update-said${v.state === 'failed' ? ' err' : ''}`} role={v.state === 'failed' ? 'alert' : 'status'}>{said(v, part)}</p>
        <footer>
          {v.state === 'failed' && retryable(v.code) ? <>
            <Btn onClick={onClose}>{t('common.close')}</Btn>
            <Btn kind="primary" onClick={onRetry}>{t('update.retry')}</Btn>
          </> : browserDone ? <>
            <Btn onClick={onClose}>{t('common.close')}</Btn>
            <Btn kind="primary" onClick={() => part.reload()}>{t('update.reload')}</Btn>
          </> : <Btn kind={done || v.state === 'failed' ? 'primary' : ''} onClick={onClose}>{t(done ? 'update.done' : 'common.close')}</Btn>}
        </footer>
      </div>
    </Modal>
  );
}

// The notice. Drawn only when there is something to say: a newer version this computer can install,
// or a run already going (started from another device, or before this one was reopened).
//   panel  draw it as a panel of its own (Simple mode has no About panel to sit in), and only then
export function UpdateNotice({ part, panel = false }) {
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(null);                // { first, n } while the sheet is up
  useEffect(() => {
    if (open) return undefined;                          // the sheet reads for itself; read again when it closes
    let live = true, timer = 0;
    const read = () => part.read().then((v) => {
      if (!live) return;
      setSt(v);
      if (v && (v.checking || (v.job && v.job.running))) timer = setTimeout(read, 4000);
    }, () => {});
    read();
    return () => { live = false; clearTimeout(timer); };
  }, [open]);
  const go = () => {
    const first = part.start();
    first.catch(() => {});
    setOpen((o) => ({ first, n: ((o && o.n) || 0) + 1 }));
  };
  const job = st && st.job, chk = st && st.check;
  const running = !!(job && job.running);
  const ready = !running && !!(chk && chk.available && !chk.why);
  if (!running && !ready && !open) return null;
  const newer = ready && chk.latest && chk.latest !== (st.current && st.current.version);
  const row = running || ready ? (
    <div class="update-notice">
      <p><Icon name={running ? 'hourglass' : 'spark'} /> <span>{running ? t('update.running') : newer ? t('update.ready', { v: chk.latest }) : t('update.readyNoVersion')}</span></p>
      <Btn kind="primary" onClick={running ? () => setOpen({ first: null, n: 1 }) : go}>{t(running ? 'update.watch' : 'update.go')}</Btn>
    </div>
  ) : null;
  const sheet = open ? <Sheet key={open.n} part={part} first={open.first} onRetry={go} onClose={() => setOpen(null)} /> : null;
  if (panel) return <section class="panel"><h2>{t('update.title')}</h2>{row}{sheet}</section>;
  return <>{row}{sheet}</>;
}
