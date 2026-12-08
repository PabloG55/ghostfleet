#!/usr/bin/env node
// png-to-ico.mjs <in.png> <out.ico>: the icon the Start-menu and desktop shortcuts carry. An
// internet shortcut's IconFile has to be an .ico (or an .exe), and the payload has the phone
// client's PNG. Windows (since Vista) reads a PNG stored whole inside an .ico, so the .ico is one
// directory entry, a 22-byte header, in front of the PNG's own bytes: nothing is decoded or
// resized, so nothing here can make the picture worse than the PNG it came from.
import fs from 'node:fs';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) { console.error('usage: png-to-ico.mjs <in.png> <out.ico>'); process.exit(2); }
const png = fs.readFileSync(src);
if (png.length < 24 || png.toString('latin1', 1, 4) !== 'PNG' || png.toString('latin1', 12, 16) !== 'IHDR') {
  console.error(`png-to-ico: ${src} is not a PNG`); process.exit(2);
}
// IHDR holds the size; an .ico entry writes 256 as 0, and has no room for more.
const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
if (w > 256 || h > 256) { console.error(`png-to-ico: ${w}x${h} is larger than an icon can be (256)`); process.exit(2); }
const head = Buffer.alloc(22);
head.writeUInt16LE(0, 0);            // reserved
head.writeUInt16LE(1, 2);            // 1 = icon
head.writeUInt16LE(1, 4);            // one image
head.writeUInt8(w % 256, 6);         // width, 256 as 0
head.writeUInt8(h % 256, 7);         // height
head.writeUInt8(0, 8);               // no palette
head.writeUInt8(0, 9);               // reserved
head.writeUInt16LE(1, 10);           // colour planes
head.writeUInt16LE(32, 12);          // bits per pixel
head.writeUInt32LE(png.length, 14);  // the image's size
head.writeUInt32LE(22, 18);          // ...and where it starts: right after this header
fs.writeFileSync(dest, Buffer.concat([head, png]));
console.log(`${dest}: ${w}x${h}, ${22 + png.length} bytes`);
