// pins-shipped.mjs: the pins.json the .exe installs, made from this folder's at build time.
//
//   node pins-shipped.mjs <pins.json> <out>
//
// pins.json has two lists. `pins` are what setup downloads on the PC (WSL, Ubuntu, Node.js,
// Claude Code, Tailscale); `build` are what CI downloads to make the .exe (Inno Setup). The
// installed copy carries the first and not the second: nothing on the PC builds an .exe, and a
// pin there is one more thing the engine loads and the installed-file check has to explain.
//
// `build` is left as an EMPTY LIST, not taken out. The engine reads the file under StrictMode,
// where `$j.build` on an object without that key throws, so a copy with the key removed would
// stop setup before its first step.
import { readFileSync, writeFileSync } from 'node:fs';

const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('usage: node pins-shipped.mjs <pins.json> <out>'); process.exit(2); }
let j;
try { j = JSON.parse(readFileSync(src, 'utf8')); } catch (e) { console.error(`${src}: ${e.message}`); process.exit(2); }
if (!Array.isArray(j.pins) || !j.pins.length) { console.error(`${src}: no pins to ship`); process.exit(2); }
writeFileSync(out, `${JSON.stringify({ ...j, build: [] }, null, 2)}\n`);
console.log(`${out}: ${j.pins.map((p) => p.name).join(', ')}; build pins left out: ${(j.build || []).map((p) => p.name).join(', ') || 'none'}`);
