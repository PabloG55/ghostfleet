#!/usr/bin/env node
// vm-rig stub of ee/ghosts-team/provisioner/provisioner.mjs until it lands. It proves what its
// unit gives it rather than doing the work: the config, the token through the ghostfleet group,
// Docker through the docker group, the image the config names, and a socket in its runtime
// directory that the Team server's user can reach. The unit's UMask is 0077, so the socket is
// made 0600 and has to be opened to the group by hand.
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const cfg = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--config') + 1], 'utf8'));
const token = fs.readFileSync(cfg.tokenFile, 'utf8').trim();
const dockerId = execFileSync(cfg.docker, ['info', '--format', '{{.ID}}'], { encoding: 'utf8' }).trim();
execFileSync(cfg.docker, ['image', 'inspect', cfg.image], { stdio: 'ignore' });
fs.rmSync(cfg.socket, { force: true });
const server = http.createServer((req, res) => {
  const ok = req.headers.authorization === `Bearer ${token}`;
  res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
  res.end(JSON.stringify(ok ? { spaces: [], stub: true } : { text: 'no valid token' }));
});
server.listen(cfg.socket, () => {
  fs.chmodSync(cfg.socket, 0o660);
  console.log(`provisioner stub: on ${cfg.socket}; docker ${dockerId.slice(0, 12)}; image ${cfg.image.slice(0, 19)}`);
});
