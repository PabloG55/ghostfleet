// THE COMPOSER'S MIC RECORDS A VOICE NOTE, held like every messenger on a phone has taught: press
// and hold to record, let go to send. Slide up onto the lock and it records hands-free until ✕ or
// ↑; slide left and it is thrown away. A tap records nothing and says how, in a tip that floats.
// The mic used to start speak mode, a conversation that listens and reads back; that is in More
// now (session.jsx, "Voice mode"), and this is the message you speak instead of typing.
//
// While it records, the bar IS the recording: the strip lies over the composer's row, inside it,
// so the bar keeps its height and nothing above or below it moves. The lock rises over the mic
// and the tip floats over it, both positioned out of the flow.
//
// The sound goes to the machine and nowhere else (voice.js hearNote): never the device's
// dictation. It is kept here, in memory, until its words are back, and not one moment after.
import { useState, useRef, useEffect } from 'preact/hooks';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { toast } from './ui.jsx';
import { recordNote, NOTE_MAX_MS } from './voice.js';

// Shorter than HOLD_MS is a tap: the microphone is not even asked for, so a tap does not flash the
// phone's recording light. LOCK_PX up locks it; CANCEL_PX left throws it away.
const HOLD_MS = 200, MIN_MS = 500, LOCK_PX = 80, CANCEL_PX = 110, TIP_MS = 1800, LEAVE_MS = 200;

const audio = new Map();
export const keepNoteAudio = (id, wav) => audio.set(id, wav);
export const noteAudio = (id) => audio.get(id) || null;
export const forgetNoteAudio = (id) => audio.delete(id);

export const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// A tick under the finger where the phone has one; iOS has no vibrate, and there it is the strip.
const tick = () => { try { navigator.vibrate?.(12); } catch {} };
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// row: the composer's row, whose custom properties carry the level and the finger (set, not
// rendered: they change every frame). onSend({wav, secs}); voiceOn: Voice mode is listening, so the
// mic is its off switch instead (a tap), and holding it records nothing.
export function useVoiceNote({ row, onSend, voiceOn = false, onVoiceOff }) {
  const [phase, setPhase] = useState('idle');          // idle | holding | locked | leaving
  const [ms, setMs] = useState(0);
  const [tip, setTip] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const R = useRef({ phase: 'idle', timer: 0, rec: null, id: null, x: 0, y: 0, t0: 0, clock: 0, tipT: 0, lockT: 0 });
  // The send of the render that is current when the finger lifts, not of the one it went down in.
  const latest = useRef(onSend); latest.current = onSend;
  const go = (p) => { R.current.phase = p; setPhase(p); };
  const css = (k, v) => row.current?.style.setProperty(k, v);
  const rest = () => { for (const k of ['--vn-lv', '--vn-dx', '--vn-cancel', '--vn-up']) row.current?.style.removeProperty(k); };
  const stopClock = () => { clearInterval(R.current.clock); R.current.clock = 0; };
  const showTip = () => { setTip(true); clearTimeout(R.current.tipT); R.current.tipT = setTimeout(() => setTip(false), TIP_MS); };

  const begin = (locked) => {
    const r = R.current;
    if (r.rec) return;
    setTip(false);
    r.rec = recordNote({
      onLevel: (v) => css('--vn-lv', v.toFixed(2)),
      onError: (why) => { if (!r.rec) return; r.rec = null; stopClock(); rest(); go('idle'); toast(why, 'bad'); },
    });
    r.t0 = Date.now(); setMs(0);
    r.clock = setInterval(() => { const e = Date.now() - r.t0; setMs(e); if (e >= NOTE_MAX_MS) send(); }, 250);
    tick();
    go(locked ? 'locked' : 'holding');
  };
  const send = async () => {
    const r = R.current;
    if (!r.rec) return;
    const rec = r.rec; r.rec = null;
    stopClock(); rest(); setEngaged(false); go('idle');
    const got = await rec.stop();
    if (!got || got.ms < MIN_MS) { showTip(); return; }
    latest.current({ wav: got.wav, secs: Math.max(1, Math.round(got.ms / 1000)) });
  };
  const cancel = () => {
    const r = R.current;
    if (!r.rec) return;
    r.rec.cancel(); r.rec = null;
    stopClock(); tick(); setEngaged(false);
    go('leaving');
    setTimeout(() => { if (R.current.phase === 'leaving') { rest(); go('idle'); } }, still() ? 0 : LEAVE_MS);
  };
  const lock = () => {
    const r = R.current;
    if (r.phase !== 'holding') return;
    css('--vn-up', '1'); css('--vn-dx', '0px'); css('--vn-cancel', '0');
    tick(); go('locked'); setEngaged(true);
    clearTimeout(r.lockT); r.lockT = setTimeout(() => setEngaged(false), 700);
  };
  useEffect(() => () => {
    const r = R.current;
    clearTimeout(r.timer); clearTimeout(r.tipT); clearTimeout(r.lockT); stopClock();
    if (r.rec) { r.rec.cancel(); r.rec = null; }
  }, []);

  const handlers = {
    onPointerDown: (e) => {
      if (voiceOn || e.button > 0 || R.current.phase !== 'idle') return;
      e.preventDefault();                                   // no focus change, no text selection
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
      const r = R.current;
      r.id = e.pointerId; r.x = e.clientX; r.y = e.clientY;
      clearTimeout(r.timer);
      r.timer = setTimeout(() => { r.timer = 0; begin(false); }, HOLD_MS);
    },
    onPointerMove: (e) => {
      const r = R.current;
      if (e.pointerId !== r.id || r.phase !== 'holding') return;
      const left = Math.max(0, r.x - e.clientX), lift = Math.max(0, r.y - e.clientY);
      // One direction at a time: whichever the finger is going more.
      if (left >= lift) {
        css('--vn-up', '0'); css('--vn-dx', `${-left}px`); css('--vn-cancel', Math.min(1, left / CANCEL_PX).toFixed(2));
        if (left >= CANCEL_PX) cancel();
      } else {
        css('--vn-dx', '0px'); css('--vn-cancel', '0'); css('--vn-up', Math.min(1, lift / LOCK_PX).toFixed(2));
        if (lift >= LOCK_PX) lock();
      }
    },
    onPointerUp: (e) => {
      const r = R.current;
      if (e.pointerId !== r.id) return;
      r.id = null;
      if (r.timer) { clearTimeout(r.timer); r.timer = 0; showTip(); return; }     // a tap
      if (r.phase === 'holding') send();
    },
    // The system took the press (a call, a gesture of its own): the note is kept, recording on,
    // as if it had been locked; the person ends it with ✕ or ↑.
    onPointerCancel: (e) => {
      const r = R.current;
      if (e.pointerId !== r.id) return;
      r.id = null;
      if (r.timer) { clearTimeout(r.timer); r.timer = 0; return; }
      if (r.phase === 'holding') lock();
    },
    onContextMenu: (e) => e.preventDefault(),
    onTouchMove: (e) => { if (R.current.phase === 'holding' || R.current.id != null) e.preventDefault(); },
    // A key cannot be held and slid, so Enter or Space starts it locked: ✕ or ↑ ends it.
    onClick: (e) => {
      if (voiceOn) { onVoiceOff?.(); return; }
      if (e.detail === 0 && R.current.phase === 'idle') begin(true);
    },
  };

  const label = voiceOn ? t('chat.speakOff') : t('chat.noteHold');
  const mic = (
    <span class={`mic-wrap${phase !== 'idle' ? ` ${phase}` : ''}`}>
      <button type="button" class={`cbtn mic-btn${phase === 'holding' ? ' rec' : ''}${voiceOn ? ' on' : ''}`}
              aria-label={label} title={label} aria-pressed={voiceOn ? 'true' : undefined} {...handlers}>
        <Icon name="mic" size={24} /></button>
      {phase === 'holding' || engaged ? (
        <span class={`vn-lock${engaged ? ' engaged' : ''}`} aria-hidden="true">
          <Icon name="lock" size={18} /><span class="vn-chev"><Icon name="chevron" size={14} /></span></span>) : null}
      {tip ? <span class="vn-tip" role="status">{t('chat.noteTip')}</span> : null}
    </span>
  );
  const strip = phase === 'idle' ? null : (
    <div class={`vn-strip ${phase}`} role="group" aria-label={t('chat.noteRecording')}>
      {phase === 'locked'
        ? <button type="button" class="cbtn vn-trash" onClick={cancel} aria-label={t('chat.noteDiscard')} title={t('chat.noteDiscard')}><Icon name="close" size={20} /></button> : null}
      <span class="vn-rec">
        <span class="vn-dot" aria-hidden="true" />
        <span class="vn-time" role="timer">{mmss(ms)}</span>
        <span class="vn-level" aria-hidden="true"><i /><i /><i /><i /><i /></span>
      </span>
      {phase === 'locked'
        ? <button type="button" class="cbtn send vn-send" onClick={send} aria-label={t('chat.noteSend')} title={t('chat.noteSend')}><Icon name="send" size={24} /></button>
        : <span class="vn-slide"><Icon name="chevron" size={12} /> {t('chat.noteSlide')}</span>}
    </div>
  );
  return { phase, mic, strip };
}
