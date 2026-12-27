// SETTINGS SHOWS IN ORDER, SO NOTHING MOVES UNDER A FINGER. Some of its panels read for themselves and are as tall as
// what they read, which nothing knows on a first visit, so each answer pushed every panel under it down: a press
// aimed at one control landed on another, and in Settings that can be Remove or a switch. While such a panel is
// being read, what stands under it is laid out and not visible (ui.css, `data-reading`). A panel still unanswered
// after LATE_MS stops holding the page back: it keeps one line of one height, the line's words change when the answer
// comes, and what was read unfolds when the person asks for it, which is them moving the page themselves.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Btn } from './ui.jsx';
import { t } from './i18n.js';

export const LATE_MS = 3000;

export function useLate() {
  const [late, setLate] = useState(false);
  useEffect(() => { const id = setTimeout(() => setLate(true), LATE_MS); return () => clearTimeout(id); }, []);
  return late;
}

// `answered`: an answer, an error, or one kept from the last visit.
//   `reading` goes on the panel as data-reading. `folded` says to draw the line in place of what was read.
export function useLateRead(answered, late) {
  const came = useRef(false);
  const [open, setOpen] = useState(false);
  if (late && !answered) came.current = true;
  return { reading: !answered && !late ? '' : undefined, folded: came.current && !open, show: () => setOpen(true) };
}

// `say` is what the answer holds, and there is a Show only where there is something to show.
export function LateLine({ answered, failed, say, onShow }) {
  return <div class="late-read">
    <span role="status">{!answered ? t('late.reading') : failed ? t('late.failed') : say}</span>
    {answered && onShow ? <Btn kind="ghost sm" onClick={onShow}>{t('late.show')}</Btn> : null}
  </div>;
}
