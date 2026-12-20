// filedrop.js — the whole chat is the drop target, and a dropped file never leaves the app.
//
// Two failures this exists for. A photo dropped on the message list did nothing, because only the
// composer form listened. And a photo dropped just outside it made Chrome navigate to the image,
// taking the person out of the app.
//
// The overlay is a pseudo-element on the root (ui.css `[data-dropping]`), drawn over the pane with
// pointer-events off: it moves nothing and cannot itself steal the drag, so crossing from one
// child to the next does not flash it. dragenter/dragleave fire on EVERY descendant the pointer
// crosses, so the pane counts them rather than reading the last leave as "left".
import { useEffect } from 'preact/hooks';

export const hasFiles = (e) => !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');

// One listener set per root. Returns the stop function.
export function watchDrop(root, { onFiles, text, enabled = () => true }) {
  let depth = 0;
  const show = (on) => {
    if (on) { root.dataset.dropText = text(); root.dataset.dropping = '1'; }
    else { delete root.dataset.dropping; delete root.dataset.dropText; }
  };
  const enter = (e) => { if (!enabled() || !hasFiles(e)) return; depth++; show(true); };
  const over = (e) => { if (!enabled() || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
  const leave = (e) => { if (!hasFiles(e) || !depth) return; if (--depth <= 0) { depth = 0; show(false); } };
  const drop = (e) => {
    if (!hasFiles(e)) return;
    depth = 0; show(false);
    if (!enabled()) return;
    e.preventDefault();
    if (e.dataTransfer.files?.length) onFiles(e.dataTransfer.files);
  };
  const end = () => { depth = 0; show(false); };
  root.addEventListener('dragenter', enter);
  root.addEventListener('dragover', over);
  root.addEventListener('dragleave', leave);
  root.addEventListener('drop', drop);
  addEventListener('dragend', end);
  return () => {
    root.removeEventListener('dragenter', enter); root.removeEventListener('dragover', over);
    root.removeEventListener('dragleave', leave); root.removeEventListener('drop', drop);
    removeEventListener('dragend', end); show(false);
  };
}

// A drop on any other part of the app is refused rather than opened. It runs after every screen's
// own handler (this is the window, the last to hear it), and only touches a drop nobody took, so
// a screen that handles its own files (automations) is left alone.
let guarded = false;
export function guardDrops() {
  if (guarded || typeof window === 'undefined') return;
  guarded = true;
  addEventListener('dragover', (e) => {
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'none';
  });
  addEventListener('drop', (e) => { if (hasFiles(e) && !e.defaultPrevented) e.preventDefault(); });
}
guardDrops();

// The chat pane: the session's own section, or the wider box that holds it (a ghost's header is
// outside the session, and is part of its chat: data-drop-root).
export function useChatDrop(ref, { onFiles, text, enabled }) {
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    return watchDrop(node.closest('[data-drop-root]') || node, { onFiles, text, enabled });
  });
}
