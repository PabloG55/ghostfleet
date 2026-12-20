// attach-prep.js — what a picture is before it goes up, and what a refusal means in words.
//
// The server takes a JPEG, a PNG, a WebP or (where the machine has a converter) a HEIC, and
// otherwise answers with a technical sentence meant for a log. A browser that CAN read the picture
// (Safari reads HEIC) converts it first, so the machine never needs a converter; one that cannot
// sends the original as before and the server decides.
const SERVER_TAKES = /^image\/(jpeg|png|webp)$/;

export const isPicture = (f) => /^image\//.test(f.type) || /\.(heic|heif)$/i.test(f.name || '');

// → { file, converted }. Never throws: failing to decode is the ordinary answer in Chrome.
export async function prepare(f) {
  if (!isPicture(f) || SERVER_TAKES.test(f.type)) return { file: f, converted: false };
  try {
    const bmp = await createImageBitmap(f);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close?.();
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
    if (!blob) return { file: f, converted: false };
    const name = String(f.name || 'photo').replace(/\.[^.]*$/, '') + '.jpg';
    return { file: new File([blob], name, { type: 'image/jpeg' }), converted: true };
  } catch { return { file: f, converted: false }; }
}

// The status the server answered with → the words' key. Nothing here shows the server's own text.
export function whyKey(e) {
  const s = Number(e && e.status);
  if (s === 501) return 'sess.up.heic';
  if (s === 413) return 'sess.up.big';
  if (s === 415) return 'sess.up.type';
  return 'sess.up.other';
}
