// Mounted at #/reviews and #/reviews/:host/:profile/:run, each segment encoded (app.jsx's route table), in both apps.
import { useState, useRef, useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { useKept } from './back.jsx';
import { useKeys } from './keyboard.jsx';
import { usePoll, Btn, ago, onTop, toast } from './ui.jsx';
import { t } from './i18n.js';
import { notRead } from './why.js';
import { runWords } from './review-words.js';
import { PhoneScreen, joinMeta } from './phone-screen.jsx';
const NOTE_MAX = 2000;                    // what the server keeps of one (lib/shots.mjs CAP): the field stops there too
// WHAT DIFFERS BETWEEN WHAT WAS SENT AND WHAT THAT COMPUTER HAS. "Saved" was said of any answer at all, and a computer
// from before notes without a mark drops them and answers ok: the words were gone at the next visit. `bare` is that
// one, a note with no mark on either side. A note of blanks is no note, here or there.
//   ASKED OF BOTH SIDES. A step with neither mark nor note is not sent, so a mark that was taken off and still stands
// there shows only in what that computer has. And of the run's own steps: a verdict can be older than its recording.
const words = x => (String(x || '').trim() ? String(x).slice(0, NOTE_MAX) : '');
const marks = x => (x.state ? x.state : { flow:x.flow, ...Object.fromEntries(Object.entries(x.chapters || {}).map(([n, note]) => [n, { note }])) });
function unkept(sent, kept, steps) {
  const a = marks(sent), b = marks(sent.state ? { state:kept } : kept);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(n => n === 'flow' || steps.some(s => String(s.n) === n))
    .filter(n => (a[n]?.v || '') !== (b[n]?.v || '') || words(a[n]?.note) !== words(b[n]?.note))
    .map(n => ({ n, bare:(sent.state || n === 'flow') && !a[n]?.v && !b[n]?.v }));
}
const commitOf = run => run.commit ? `${run.commit}${run.dirty ? '*' : ''}` : null;
export const reviewRoute = (host, profile, run) => `/reviews/${[host || '-', profile, run].map(encodeURIComponent).join('/')}`;
export function Reviews() {
  const fleet = useFleet();
  const { data, error, loading, reload } = usePoll(() => fleet.reviews(), 5000, [], { key: 'reviews' });
  const [expanded, setExpanded] = useKept('reviews.expanded', []);
  const open = (g, r) => fleet.go(reviewRoute(g.host_key, g.profile, r.id));
  return <PhoneScreen title={t('phone.reviews')} error={notRead('read.reviews', error)} retry={reload} loading={loading}>
    {data === null && !loading && !error ? <p class="empty">{t('phone.reviewsOff')}</p> : null}
    <div class="extra-grid">{(data?.groups || []).map(g => <section key={g.key}>
      <button class={`card extra-card s-${g.latest.state?.cls === 'ok' ? 'green' : g.latest.state?.cls === 'bad' ? 'red' : 'yellow'}`} onClick={() => open(g, g.latest)}><span class={`pill c-${g.latest.state?.cls === 'ok' ? 'green' : g.latest.state?.cls === 'bad' ? 'red' : 'yellow'}`}>{runWords(g.latest.state?.label)}</span><h3>{g.branch || t('phone.noBranch')}</h3><p>{joinMeta(g.project, g.host, data.multi ? g.profile : '')}</p><p class="muted">{joinMeta(t(g.latest.kind === 'recorded' ? 'phone.video' : 'phone.stills'), g.latest.steps == null ? null : t('phone.steps', { n: g.latest.steps }), commitOf(g.latest), g.latest.at ? ago((Date.now() - Date.parse(g.latest.at)) / 1000) : null)}</p></button>
      {g.earlier?.length ? <><Btn kind="ghost sm" aria-expanded={expanded.includes(g.key)} onClick={() => setExpanded(xs => xs.includes(g.key) ? xs.filter(x => x !== g.key) : [...xs, g.key])}>{t('phone.earlier', { n: g.earlier.length })}</Btn>{expanded.includes(g.key) ? g.earlier.map(r => <Btn key={r.id} kind="ghost" onClick={() => open(g, r)}>{joinMeta(runWords(r.state?.label), commitOf(r), r.id)}</Btn>) : null}</> : null}
    </section>)}</div>
    {data && !data.groups?.length ? <p class="empty">{t('phone.noReviews')}</p> : null}
    {(data?.missing || []).map(m => <p class="muted" key={m.host_key}>{t('phone.hostMissing', { host: m.host })}</p>)}
  </PhoneScreen>;
}
export function Review({ host = '', profile, run: id }) {
  const fleet = useFleet(), video = useRef(), verdictRow = useRef(null), writer = useRef({ busy:false, dirty:false, timer:0, run:null, verdict:{} });
  const [run, setRun] = useState(null), [error, setError] = useState(null), [save, setSave] = useState(''), [verdict, setVerdict] = useState({}), [bare, setBare] = useState([]);
  const [chapter, setChapter] = useState(0);
  const [tries, setTries] = useState(0);        // read again, after a read that failed
  // Writes are serialized. A late answer cannot overwrite a newer choice; unmount flushes
  // a pending note using the original run identity, even if another run is now mounted.
  useEffect(() => {
    let live = true;
    // `kept`: what the run's computer has, as far as it has said: read with the run, then by each answer.
    const w = { busy:false, dirty:false, timer:0, run:null, verdict:{}, kept:{}, live:true };
    writer.current = w; setRun(null); setError(null); setSave(''); setChapter(0); setBare([]);
    w.flush = async () => {
      clearTimeout(w.timer); w.timer = 0;
      if (w.busy || !w.dirty || !w.run) return;
      w.busy = true; w.dirty = false;
      // A note goes with a mark or without one. Left out for want of a mark, it was gone at the next visit,
      // with "Saved" on the screen since it was typed.
      const v = w.verdict;
      const body = { host, profile, run:id, ...(w.run.kind === 'recorded' ? { flow:{ v:'', ...v.flow }, chapters:v.chapters || {} } : { state:Object.fromEntries(Object.entries(v).filter(([,x]) => x?.v || x?.note?.trim())) }) };
      const failed = e => { w.dirty = true; if (w.live) { setSave(t('phone.saveFailed')); setError(e); } w.busy = false; };
      let refused = null;
      try { w.kept = (await fleet.saveReview(body))?.verdict || body.state || body; }
      // The same computer, sent nothing but notes with no mark, refuses the lot in these words. It writes nothing
      // then, so it still has what it kept last.
      catch (e) { if (!/no usable verdicts/.test(e?.message)) return failed(e); refused = e; }
      const lost = unkept(body, w.kept, w.run.steps || []);
      // A MARK TAKEN OFF HERE THAT STILL STANDS THERE is no matter of a note: an OK can let a worker call itself done
      // (fleet-shots --check). It could not be saved, and with the page left the next one says it.
      if (lost.some(x => !x.bare)) { if (w.live) setBare(lost.filter(x => x.bare).map(x => x.n)); else toast(t('phone.saveFailed'), 'bad'); return failed(refused); }
      if (w.live) { setSave(t(lost.length ? 'phone.noteNotKept' : 'phone.saved')); setError(null); setBare(lost.map(x => x.n)); }
      // Typed, and the page left before the answer: nothing on it can say so any more.
      else if (lost.length) toast(t('phone.noteNotKept'), 'bad');
      w.busy = false; if (w.dirty) return w.flush();
    };
    fleet.review(profile, id, host).then(j => { if (!live) return; w.run = j.run; w.verdict = w.kept = j.run.verdict || {}; setRun(j.run); setVerdict(w.verdict); }, e => { if(live) setError(e); });
    return () => { live = false; w.live = false; clearTimeout(w.timer); w.flush(); };
  }, [profile, id, host, tries]);
  const edit = (fn, delay = 0) => { const w = writer.current; w.verdict = fn(w.verdict); w.dirty = true; setVerdict(w.verdict); setSave(t('phone.saving')); clearTimeout(w.timer); if(delay) w.timer = setTimeout(w.flush, delay); else w.flush(); };
  const seek = n => { const next = Math.max(0, Math.min((run?.steps?.length || 1) - 1, n)); setChapter(next); const step = run?.steps?.[next]; if(video.current && step) video.current.currentTime = step.at ?? step.start ?? step.t ?? 0; };
  const flow = v => edit(x => ({ ...x, flow:{ ...x.flow, v:x.flow?.v === v ? '' : v } }));
  useKeys(key => {
    if(key.ctrl || key.alt || !run) return false;
    if(key.k === ' ' && video.current) { video.current.paused ? video.current.play().catch(() => {}) : video.current.pause(); return true; }
    if(key.k === 'ArrowLeft' || key.k === 'ArrowRight') { seek(chapter + (key.k === 'ArrowLeft' ? -1 : 1)); return true; }
    // Only while the verdict is on top: a panel over a phone's page hides it, and is no dialog (keyboard.jsx).
    if(run.kind === 'recorded' && ['a','r'].includes(key.k) && onTop(verdictRow.current)) { flow(key.k === 'a' ? 'approve' : 'reject'); return true; } return false;
  });
  // Under the box and not only at the top of the page, which a step's note is a long way down from.
  const note = (label, value, change, n) => <><label class="field"><span>{label}</span><textarea rows={2} maxLength={NOTE_MAX} value={value || ''} aria-describedby={bare.includes(n) ? `unkept-${n}` : undefined} onInput={e => change(e.currentTarget.value)} onBlur={() => writer.current.flush()} /></label>
    {bare.includes(n) ? <p class="err small" id={`unkept-${n}`}>{t('phone.noteNeedsMark')}</p> : null}</>;
  const stepEdit = (n, patch, delay = 0) => edit(x => ({ ...x, [n]:{ ...x[n], ...patch } }), delay);
  const steps = run?.steps || [];
  const problem = steps.filter(s => verdict[s.n]?.v === 'problem').length;
  const unmarked = steps.filter(s => !verdict[s.n]?.v).length;
  const flagged = steps.filter(s => s.notes?.length && !(['ok','skip'].includes(verdict[s.n]?.v) && verdict[s.n]?.note?.trim())).length;
  const gate = run?.kind === 'recorded'
    ? verdict.flow?.v === 'approve' ? 'approved' : verdict.flow?.v === 'reject' ? 'rejected' : 'unreviewed'
    : problem ? 'changesNeeded' : unmarked ? 'unreviewed' : flagged ? 'reasonNeeded' : 'approved';

  return <PhoneScreen title={run?.branch || t('phone.review')} parent="/reviews" error={!run ? notRead('read.review', error) : error?.body ? error.message : notRead('read.saveFailed', error)} retry={run ? null : () => setTries(n => n + 1)} loading={!run && !error}>
    {run ? <><span class={`pill says c-${gate === 'approved' ? 'green' : ['rejected','changesNeeded'].includes(gate) ? 'red' : 'yellow'}`}>{t(`phone.${gate}`)}</span><p class="muted">{joinMeta(run.project, run.host, profile, run.provenance?.commit)}</p><p role="status">{save}</p>{save === t('phone.saveFailed') ? <Btn onClick={() => writer.current.flush()}>{t('phone.retry')}</Btn> : null}
      {run.kind === 'recorded' ? <div class="stack review-verdict"><video ref={video} class="review-media" src={run.videoSrc} controls playsInline /><div ref={verdictRow} class="row wrap">{['approve','reject'].map(v => <Btn kind={verdict.flow?.v === v ? 'primary' : ''} aria-pressed={verdict.flow?.v === v} onClick={() => flow(v)}>{t(`phone.${v}`)}</Btn>)}</div>{note(t('phone.reviewNote'), verdict.flow?.note, text => edit(x => ({...x, flow:{...x.flow, note:text}}), 700), 'flow')}</div> : <Btn onClick={() => edit(x => ({...x, ...Object.fromEntries(run.steps.filter(s => !x[s.n]?.v).map(s => [s.n,{v:'ok',note:x[s.n]?.note || ''}]))}))}>{t('phone.restOk')}</Btn>}
      {(run.steps || []).map((s,i) => <section class="review-step stack" key={s.n}><h2>{s.n}. {s.name}</h2>{run.kind === 'recorded' ? <Btn onClick={() => seek(i)}>{t('phone.chapter')}</Btn> : <img class="review-media" src={s.src} alt={s.name} />}<p class="muted">{s.url}</p>{(s.notes || []).map((n,j) => <p class="err" key={j}>{typeof n === 'string' ? n : JSON.stringify(n)}</p>)}
        {run.kind !== 'recorded' ? <div class="row wrap">{['ok','problem','skip'].map(v => <Btn aria-pressed={verdict[s.n]?.v === v} kind={verdict[s.n]?.v === v ? 'primary' : ''} onClick={() => stepEdit(s.n,{v:verdict[s.n]?.v === v ? '' : v})}>{t(`phone.${v}`)}</Btn>)}</div> : null}
        {note(t('phone.reviewNote'), run.kind === 'recorded' ? verdict.chapters?.[s.n] : verdict[s.n]?.note, text => run.kind === 'recorded' ? edit(x => ({...x, chapters:{...x.chapters,[s.n]:text}}),700) : stepEdit(s.n,{note:text},700), run.kind === 'recorded' ? null : String(s.n))}
        {s.requests?.length ? <details><summary>{t('phone.requests', {n:s.requests.length})}</summary>{s.requests.map((r,j) => <p key={j}>{r.method} {r.status} {r.url}</p>)}</details> : null}
      </section>)}
    </> : null}
  </PhoneScreen>;
}
