// Only loaded by the tests that start the real server (node --import), with `--port 0`: the kernel
// picks the port and this writes the one it gave to TEST_PORT, so a rig talks to its own server.
//   A rig that finds a free port, closes it and then names it leaves a gap. `node --test` runs the
// files side by side, so another server can take that port first: it answers the health check, and
// every request after it goes to the wrong server. An admin's invitation then "does not work".
import fs from 'node:fs';
import http from 'node:http';
const file = process.env.TEST_PORT;
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  // Renamed into place: a reader never sees the file empty.
  this.once('listening', () => { fs.writeFileSync(`${file}.new`, String(this.address().port)); fs.renameSync(`${file}.new`, file); });
  return listen.apply(this, args);
};
