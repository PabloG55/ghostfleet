#!/usr/bin/env node
// quiet-chrome — a stand-in Chrome that starts, answers, and then stops answering at one named call.
//
//     quiet-chrome.mjs <silent|error> <method> --user-data-dir=<profile> …   (the switches launch() passes)
//
// The state a macOS runner leaves a real Chrome in now and then, which cannot be had from a real one on
// demand: the debugging port is up, the calls before <method> are answered, and <method> and everything
// after it, Browser.close included, never are. `error` answers <method> with a CDP error instead, and
// goes on answering: a browser that refuses is not a browser that is silent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [how, method, ...switches] = process.argv.slice(2);
const profile = switches.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
setTimeout(() => process.exit(0), 60000);        // it is killed long before this, or nobody is there to

const text = (s) => { const b = Buffer.from(s); return Buffer.concat([b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]), b]); };
const server = http.createServer();
server.on('upgrade', (req, sock) => {
  sock.on('error', () => {});
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
    crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  let buf = Buffer.alloc(0), quiet = false;
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {                                   // client frames are masked, and these calls are short
      if (buf.length < 6) return;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 8) return; len = buf.readUInt16BE(2); at = 4; }
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len)), op = buf[0] & 0x0f;
      buf = buf.subarray(at + 4 + len);
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      if (op !== 1) continue;
      const call = JSON.parse(body.toString('utf8'));
      if (call.method === method && how === 'silent') quiet = true;
      if (quiet) continue;
      sock.write(text(JSON.stringify(call.method === method ? { id: call.id, error: { code: -32000, message: 'refused by the stand-in' } }
        : { id: call.id, result: { targetId: 'T', sessionId: 'S', product: 'StandIn/1' } })));
      if (call.method === 'Browser.close') setTimeout(() => process.exit(0), 20);
    }
  });
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), `${server.address().port}\n/devtools/browser/stand-in`));
