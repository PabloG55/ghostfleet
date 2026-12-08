// pair-qr.mjs: the phone's pairing QR, for the setup window to draw; and, given an address, the
// pair link alone, which setup opens this PC's own browser at.
//
//   node pair-qr.mjs <ghostfleet's lib/> <serve.json> <code> [<address>]
//
// With an address: one line of JSON, { link }, that being pairLink() for it. serve.json is not
// read, because this PC's browser may be at localhost, which is no address for a phone.
//
// Prints one line of JSON: { link, quiet, rows }, rows being the QR's modules top to bottom as
// strings of 1 (dark) and 0, without the quiet zone (`quiet` modules of white on every side). Or
// { missing, why } and exit 3 when fleet-serve has no address a phone can open, the same answer
// `fleet-serve enroll` gives in place of its QR. Exit 2 is a wrong call.
//
// NOTHING HERE DECIDES WHAT THE QR SAYS. The address is phoneAddress() over fleet-serve's own
// config, the payload pairLink(), the modules qrMatrix(), all imported from the installed
// runtime: the setup window's QR is the one `fleet-serve enroll --qr` would print, from the same
// three functions, and not a second encoder that could disagree with it. It is drawn as modules
// rather than as the terminal's half-block text because a window is not a terminal: no font, no
// line height and no colour theme to get between the modules and the camera.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [lib, config, code, address] = process.argv.slice(2);
if (!lib || !config || !/^[A-Z0-9]{5}-?[A-Z0-9]{5}$/.test(code || '')) {
  console.error('usage: node pair-qr.mjs <lib dir> <serve.json> <ABCDE-23456> [<address>]');
  process.exit(2);
}
// A path is not a URL on Windows (C:\...), where screens.ps1 runs this to draw its screens.
const from = (f) => import(pathToFileURL(join(lib, f)).href);
const { pairLink, phoneAddress, MISSING, QUIET } = await from('pair-qr.mjs');
const { qrMatrix } = await from('qr.mjs');

if (address) {
  console.log(JSON.stringify({ link: pairLink({ url: address }, code) }));
  process.exit(0);
}
const at = phoneAddress(JSON.parse(readFileSync(config, 'utf8')));
if (at.missing) {
  console.log(JSON.stringify({ missing: at.missing, why: MISSING[at.missing] }));
  process.exit(3);
}
const link = pairLink(at.address, code);
const rows = qrMatrix(link).map((r) => r.map((d) => (d ? '1' : '0')).join(''));
console.log(JSON.stringify({ link, quiet: QUIET, rows }));
