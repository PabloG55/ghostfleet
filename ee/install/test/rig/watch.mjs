// Runs INSIDE the rig from before Docker and the firewall at each boot (hosted.sh, `set-*`): is a space ever up
// while the walls are not? Up is the moment its network card is on its bridge. The table is asked for first, so
// a space that comes up between the two questions counts against us and never for us.
//   node watch.mjs <file>     the file holds the counts and each change, and is written over at every start
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = process.argv[2], seen = { samples: 0, up: 0, bare: 0, slowest: 0, changes: [] };
const cards = () => fs.readdirSync('/sys/class/net').filter((n) => n.startsWith('gft'))
  .reduce((n, b) => { try { return n + fs.readdirSync(`/sys/class/net/${b}/brif`).length; } catch { return n; } }, 0);
const at = () => Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
let was = '', wrote = 0, last = performance.now();
for (;;) {
  const table = spawnSync('nft', ['list', 'table', 'inet', 'ghostfleet_team'], { stdio: 'ignore' }).status === 0, spaces = cards();
  const now = performance.now(), is = `walls ${table ? 'up' : 'down'}, spaces ${spaces}`;
  seen.samples++; seen.slowest = Math.max(seen.slowest, Math.round(now - last)); last = now;
  if (spaces) seen.up++;
  if (spaces && !table) seen.bare++;
  if (is !== was) seen.changes.push(`${at().toFixed(2)} ${is}`);
  if (is !== was || now - wrote > 500) { fs.writeFileSync(`${file}.new`, JSON.stringify(seen)); fs.renameSync(`${file}.new`, file); wrote = now; }
  was = is;
  await new Promise((r) => setTimeout(r, 10));
}
