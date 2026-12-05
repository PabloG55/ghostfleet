// ee/ghosts-team/provisioner/client.mjs: the Team server's side of the provisioner's socket.
// Under the ghostfleet Team License (ee/LICENSE).
//
// It can say only what the provisioner accepts: a verb and an id, no body. The id is checked
// here too, so a caller that passes "../x" learns it from an exception in its own process
// rather than from an audit line on the other side.
import http from 'node:http';
import fs from 'node:fs';
import { ID_RE } from './spec.mjs';

const READS = new Set(['status', 'list']);
const WRITES = new Set(['create', 'start', 'stop', 'archive', 'delete']);

export function createClient({ socket, tokenFile, token, timeout = 150000 }) {
  // The token is read on each call, not once: the installer may rotate it, and a Team server
  // that cached the old one would answer every space request with 401 until restarted.
  const bearer = () => (token || fs.readFileSync(tokenFile, 'utf8')).trim();
  function call(verb, id) {
    if (!READS.has(verb) && !WRITES.has(verb)) return Promise.reject(new Error(`provisioner client: no verb '${verb}'`));
    if (verb !== 'list' && (typeof id !== 'string' || !ID_RE.test(id))) return Promise.reject(new Error('provisioner client: not a space id'));
    const p = verb === 'list' ? '/v1/spaces' : verb === 'status' ? `/v1/spaces/${id}` : `/v1/spaces/${id}/${verb}`;
    return new Promise((resolve, reject) => {
      const req = http.request({ socketPath: socket, path: p, method: READS.has(verb) ? 'GET' : 'POST', timeout,
        headers: { Authorization: `Bearer ${bearer()}`, 'Content-Length': 0 } }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { if (buf.length < 1 << 20) buf += c; });
        res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: res.statusCode, json }); });
      });
      req.on('timeout', () => req.destroy(new Error('provisioner: no answer in time')));
      req.on('error', reject);
      req.end();
    });
  }
  return { call };
}
