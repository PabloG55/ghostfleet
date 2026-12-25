// test/helpers/hold-key-import.mjs — preloaded into a daemon (node --import), it holds the import
// of the machine's X25519 key for as long as a test wants.
//
// Reading that key is the one thing the daemon waits for between finding that it has no relay link
// and starting one. The wait is normally under a millisecond, so what happens inside it is only
// ever seen by luck, on a loaded machine. Here it lasts until the test ends it: while the file
// $HOLD_KEY_IMPORT exists each import waits, and `fail` in the file makes it throw instead. Every
// import that met the file adds a line to $HOLD_KEY_IMPORT.seen, which is how the test counts them.
import fs from 'node:fs';

const gate = process.env.HOLD_KEY_IMPORT;
const proto = Object.getPrototypeOf(globalThis.crypto.subtle), real = proto.importKey;
const held = () => { try { return fs.readFileSync(gate, 'utf8') || 'hold'; } catch { return ''; } };
proto.importKey = async function (format, ...rest) {
  if (format === 'pkcs8' && held()) {
    fs.appendFileSync(`${gate}.seen`, 'one\n');
    if (held() === 'fail') throw new Error('the key could not be read (hold-key-import)');
    while (held()) await new Promise((r) => setTimeout(r, 10));
  }
  return real.call(this, format, ...rest);
};
