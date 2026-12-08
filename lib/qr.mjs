// lib/qr.mjs — a QR code encoder (ISO/IEC 18004), as small as what ghostfleet asks of it.
//
// Written here rather than vendored: the Node side takes no runtime dependency, and what is
// needed is one corner of the standard — byte mode, error correction M, versions 1 to 15
// (412 bytes, several times a pairing link). The suite decodes what this makes with a decoder
// that shares none of it (test/helpers/pair-qr-check.mjs), at every version.
//
// qrMatrix(text) -> an array of rows of booleans, true = dark. No quiet zone: whoever draws it
// adds four light modules on every side, which a scanner needs to find the code at all.

// Per version, at level M: error-correction codewords in each block, and how many blocks.
const EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];
export const MAX_VERSION = 15;

// GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
function mul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
}
function divisor(degree) {
  const d = new Array(degree).fill(0);
  d[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) d[j] = mul(d[j], root) ^ (j + 1 < degree ? d[j + 1] : 0);
    root = mul(root, 2);
  }
  return d;
}
function remainder(data, div) {
  const r = div.map(() => 0);
  for (const b of data) {
    const f = b ^ r.shift();
    r.push(0);
    div.forEach((c, i) => { r[i] ^= mul(c, f); });
  }
  return r;
}

// How many modules of a version carry data and error correction, in bits.
function rawModules(v) {
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; }
  return n;
}
const dataCodewords = (v) => Math.floor(rawModules(v) / 8) - EC_PER_BLOCK[v] * BLOCKS[v];
const countBits = (v) => (v <= 9 ? 8 : 16);
export const capacity = (v) => Math.floor((dataCodewords(v) * 8 - 4 - countBits(v)) / 8);

function codewords(bytes, v) {
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);                      // byte mode
  put(bytes.length, countBits(v));
  for (const b of bytes) put(b, 8);
  const room = dataCodewords(v) * 8;
  put(0, Math.min(4, room - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  // Split into blocks (the later ones one byte longer), add each block's error correction,
  // and interleave: a smudge then costs every block a little instead of one block all of it.
  const blocks = BLOCKS[v], ecLen = EC_PER_BLOCK[v], raw = Math.floor(rawModules(v) / 8);
  const short = blocks - (raw % blocks), shortLen = Math.floor(raw / blocks) - ecLen;
  const div = divisor(ecLen);
  const parts = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const len = shortLen + (i < short ? 0 : 1);
    const d = data.slice(at, at += len);
    parts.push({ d, e: remainder(d, div) });
  }
  const out = [];
  for (let i = 0; i <= shortLen; i++) for (const p of parts) if (i < p.d.length) out.push(p.d[i]);
  for (let i = 0; i < ecLen; i++) for (const p of parts) out.push(p.e[i]);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignmentAt(v) {
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2;
  const step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = v * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

function draw(v, words, mask) {
  const size = v * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { m[y][x] = !!dark; fixed[y][x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // The three finders with their light separators, drawn over the timing lines.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  const al = alignmentAt(v), last = al.length - 1;
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));

  // Format bits: level M is 00, then the mask, BCH(15,5) protected, twice.
  let rem = mask;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const fmt = ((mask << 10) | rem) ^ 0x5412;
  const bit = (i) => (fmt >>> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
  if (v >= 7) {
    let r = v;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const bits = (v << 12) | r;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3), b = Math.floor(i / 3), on = (bits >>> i) & 1;
      set(a, b, on); set(b, a, on);
    }
  }

  // Data, in two-module columns from the right, snaking up and down, skipping the timing column.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let n = 0; n < size; n++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - n : n;
      if (fixed[y][x]) continue;
      const on = i < words.length * 8 ? (words[i >>> 3] >>> (7 - (i & 7))) & 1 : 0;
      i++;
      m[y][x] = !!on !== MASKS[mask](x, y);
    }
  }
  return m;
}

// The standard's four penalties: the mask with the lowest score is the easiest to scan.
function penalty(m) {
  const size = m.length;
  let score = 0, dark = 0;
  const lines = [...m, ...m.map((_, x) => m.map(row => row[x]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) { run++; continue; }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    const s = line.map(b => (b ? '1' : '0')).join('');
    for (let i = 0; i + 11 <= size; i++) {
      const w = s.slice(i, i + 11);
      if (w === '10111010000' || w === '00001011101') score += 40;
    }
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (m[y][x]) dark++;
    if (x + 1 < size && y + 1 < size && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

export function qrMatrix(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  let v = 1;
  while (v <= MAX_VERSION && bytes.length > capacity(v)) v++;
  if (v > MAX_VERSION) throw new Error(`too long for a QR code here: ${bytes.length} bytes, at most ${capacity(MAX_VERSION)}`);
  const words = codewords(bytes, v);
  let best = null, low = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = draw(v, words, mask), p = penalty(m);
    if (p < low) { low = p; best = m; }
  }
  return best;
}
