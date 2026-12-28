// ee/ghosts-team/test/rig/net-probe.mjs <world address> <what...>: what leaves a space, tried from
// inside it as its own user. Under the ghostfleet Team License (ee/LICENSE). One `key value` line per
// thing tried; it judges nothing (inside.sh does), so the same probe reads both ways.
import net from 'node:net';
import dgram from 'node:dgram';
const [at, ...what] = process.argv.slice(2);
const tcp = (port, { host = at, ms = 3000, keep = false } = {}) => new Promise((done) => {
  const s = net.connect({ host, port }); let end = (v) => { end = () => {}; clearTimeout(t); if (!keep || v !== 'open') s.destroy(); done(v); };
  const t = setTimeout(() => end('blocked'), ms);
  // Open is a byte from the far side: in gVisor a connect can succeed before anything has crossed.
  s.on('data', () => end('open')); s.on('error', (e) => end(e.code === 'ECONNREFUSED' ? 'refused' : 'blocked'));
});
const udp = (port, host = at, msg = Buffer.from('x')) => new Promise((done) => {
  const s = dgram.createSocket('udp4'); const end = (v) => { clearTimeout(t); try { s.close(); } catch {} done(v); };
  const t = setTimeout(() => end('blocked'), 2500);
  s.on('message', () => end('open')); s.on('error', () => end('blocked')); s.send(msg, port, host);
});
const many = async (ports, o) => (await Promise.all(ports.map((p) => tcp(p, o)))).filter((x) => x === 'open').length;
const rate = (port, seconds, push) => new Promise((done) => {
  // From second to second, so the burst a space may spend at once is seen apart from the rate after it.
  const s = net.connect({ host: at, port }), t0 = Date.now(); let n = 0; const marks = [];
  const tick = setInterval(() => { marks.push(n); if (marks.length >= seconds) { clearInterval(tick); s.destroy(); done({ total: n / 1e6, last: (marks.at(-1) - marks.at(-6)) / 5e6 }); } }, 1000);
  s.on('error', () => {});
  if (push) { const b = Buffer.alloc(1 << 16); let sent = 0; const go = () => { while (!s.destroyed && s.write(b)) sent += b.length; }; s.on('drain', () => { sent += b.length; go(); }); s.on('connect', go); setInterval(() => { n = Math.max(0, sent - s.writableLength); }, 100).unref(); }
  else s.on('data', (d) => { n += d.length; });
});
const T = {
  mail: async () => { for (const p of [25, 465, 587]) console.log(`mail_${p} ${await tcp(p)}`); },
  web: async () => { console.log(`web_443 ${await tcp(443)}`); console.log(`ssh_22 ${await tcp(22)}`); },
  udp: async () => { for (const p of [53, 443, 1900, 9999]) console.log(`udp_${p} ${await udp(p)}`); },
  scan: async () => console.log(`scan_open ${await many(Array.from({ length: 200 }, (_, i) => 7000 + i))}`),
  flood: async () => console.log(`flood_open ${await many(Array(700).fill(443))}`),
  held: async () => console.log(`held_open ${await many(Array(1300).fill(443), { ms: 8000, keep: true })}`),
  out: async () => { const r = await rate(8080, 25, true); console.log(`out_mb ${r.total.toFixed(0)}`); console.log(`out_rate ${r.last.toFixed(1)}`); },
  in: async () => { const r = await rate(8081, 20, false); console.log(`in_mb ${r.total.toFixed(0)}`); console.log(`in_rate ${r.last.toFixed(1)}`); },
};
for (const w of what) await T[w]();
process.exit(0);
