// ghostfleet's own SHIP sprite (bin/fleet-grid.mjs), pixel for pixel — the same drawing as the
// app icon. Half-blocks carry two pixel rows per text row: ▀ the top one, ▄ the bottom, █ both.
export const SHIP = [
  '         ▄▄▄▄▄▄█                ',
  '         ▀▀▀▀▀ █                ',
  '          ▄▄███████▄▄▄          ',
  '       ▄██████ ███ ████▄      ▄▀',
  '     ▄██████████████████    ▄▀  ',
  '   ▄██▀▀████▀▀████▀▀███   ▄▀    ',
  '▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▀      ',
  '  ▀▀▀█████████████████▀▀        ',
];
export const PIXELS = (() => {
  const px = [];
  SHIP.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === '▀' || ch === '█') px.push([x, y * 2]);
    if (ch === '▄' || ch === '█') px.push([x, y * 2 + 1]);
  }));
  return px;
})();
// The same pixels as one path, one unit square each: what a ship is drawn with where many are on
// screen at once. As a <rect> a pixel, a ship was some 200 elements to style and lay out, and a sea
// of 87 boats spent more time restyling them than drawing anything else.
export const PIXEL_PATH = PIXELS.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('');
// The top of the mast, where a ship hangs its lamp.
export const MAST = [15, 0];
