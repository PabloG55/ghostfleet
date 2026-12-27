// ee/ghosts-team/test/rig/world.mjs <address>: a stand-in for the internet, run in a network
// namespace of its own on the rig, so that no row sends mail to, scans or floods anything real.
// Under the ghostfleet Team License (ee/LICENSE).
//   every TCP port below answers one byte and stays open; 8080 takes what it is sent, 8081 sends
//   without end; every UDP port below answers what it got.
import net from 'node:net';
import dgram from 'node:dgram';
const at = process.argv[2];
const scan = Array.from({ length: 200 }, (_, i) => 7000 + i);
for (const p of [22, 25, 80, 443, 465, 587, ...scan]) net.createServer((s) => { s.on('error', () => {}); s.write('.'); }).listen({ port: p, host: at, backlog: 4096 });
net.createServer((s) => { s.on('error', () => {}); s.resume(); }).listen(8080, at);
net.createServer((s) => {
  const b = Buffer.alloc(1 << 16); s.on('error', () => {});
  const go = () => { while (!s.destroyed && s.write(b)); }; s.on('drain', go); go();
}).listen(8081, at);
for (const p of [53, 123, 443, 1900, 9999]) { const u = dgram.createSocket('udp4'); u.on('message', (m, r) => u.send(m, r.port, r.address)); u.bind(p, at); }
console.log('the stand-in internet is up');
