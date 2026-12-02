// bursts-wav.mjs <out.wav> <seconds…> — a 16 kHz mono WAV shaped like a voice note with pauses:
// each positive number is that many seconds of tone (a stand-in for speech, loud enough to be
// heard as it), each negative one that many seconds of silence. `6 -1 6 -40 4` is two phrases a
// second apart, a forty-second silence, and one more. Read by lib/transcribe.mjs without ffmpeg,
// which a CI runner may not have.
import fs from 'node:fs';

const [out, ...segs] = process.argv.slice(2);
if (!out || !segs.length) { process.stderr.write('usage: bursts-wav.mjs <out.wav> <seconds…>\n'); process.exit(2); }
const RATE = 16000;
const parts = [];
for (const s of segs.map(Number)) {
  const n = Math.round(Math.abs(s) * RATE), pcm = new Int16Array(n);
  if (s > 0) for (let i = 0; i < n; i++) pcm[i] = Math.round(9000 * Math.sin(2 * Math.PI * 220 * i / RATE));
  parts.push(Buffer.from(pcm.buffer));
}
const data = Buffer.concat(parts), h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(out, Buffer.concat([h, data]));
