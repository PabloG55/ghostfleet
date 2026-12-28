// server/relay-door.mjs — the Team server's side of the relay's local socket (ee/relay/door.mjs):
// an invite for a space that joins the relay, taking a space's machine off it, and holding its link.
//
// The answer to `invite` is a secret for fifteen minutes. It goes into the space's gate and
// nowhere else: an error here never carries the answer, only its status.
import http from 'node:http';
import fs from 'node:fs';

export function createRelayDoor({ socket, tokenFile, timeout = 10000 }) {
  const post = (verb, body) => new Promise((resolve, reject) => {
    const buf = Buffer.from(JSON.stringify(body));
    // The token is read at every call: the installer may write a new one while this server runs.
    const req = http.request({ socketPath: socket, path: `/v1/${verb}`, method: 'POST', timeout,
      headers: { Authorization: `Bearer ${fs.readFileSync(tokenFile, 'utf8').trim()}`, 'Content-Type': 'application/json', 'Content-Length': buf.length } }, (res) => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', (c) => { if (s.length < 8192) s += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(s); } catch {}
        if (res.statusCode !== 200 || !json) return reject(Object.assign(new Error(`the relay's door answered ${res.statusCode} to ${verb}`), { status: res.statusCode }));
        resolve(json);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`the relay's door did not answer ${verb} in time`)));
    req.on('error', reject);
    req.end(buf);
  });
  return {
    async invite(label) { const { code } = await post('invite', { label }); if (typeof code !== 'string' || !code) throw new Error('the relay\'s door gave no code'); return code; },
    async remove(label) { await post('remove', { label }); },
    async hold(label) { await post('hold', { label }); },
    async open(label) { await post('open', { label }); },
  };
}
