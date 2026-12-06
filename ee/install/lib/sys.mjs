// lib/sys.mjs: the only door to the machine. Every command, file and socket the installer
// touches goes through one of these methods, so a test can hand it a fake machine (a temp
// dir for a root, a table of command answers) and see every step the real one would take.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import crypto from 'node:crypto';

export function realSys({ root = '/', env = process.env } = {}) {
  const at = (p) => (root === '/' ? p : path.join(root, p));
  const sys = {
    root,
    at,
    isRoot: () => typeof process.getuid === 'function' && process.getuid() === 0,

    // A command with its output captured. `stream: true` sends its stderr (and with
    // `stdio: 'inherit'`, everything) to the admin's terminal: a build is minutes of output
    // and they should see it move.
    run(cmd, args = [], opts = {}) {
      const stdio = opts.stdio === 'inherit' ? 'inherit'
        : ['pipe', 'pipe', opts.stream ? 'inherit' : 'pipe'];
      const r = spawnSync(cmd, args, {
        input: opts.input,
        env: opts.env || env,
        cwd: opts.cwd,
        uid: opts.uid,
        gid: opts.gid,
        stdio,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: opts.timeout,
      });
      return { status: r.status ?? (r.error ? 127 : 1), stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
    },

    which(name, pathVar = env.PATH || '') {
      for (const dir of pathVar.split(':').filter(Boolean)) {
        const p = path.join(dir, name);
        try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch {}
      }
      return null;
    },

    // ── files, all of them under `root` ──
    lstat(p) { try { return fs.lstatSync(at(p)); } catch { return null; } },
    exists(p) { return sys.lstat(p) !== null; },
    read(p) { try { return fs.readFileSync(at(p)); } catch { return null; } },
    readText(p) { const b = sys.read(p); return b === null ? null : b.toString('utf8'); },
    readlink(p) { try { return fs.readlinkSync(at(p)); } catch { return null; } },
    readdir(p) { try { return fs.readdirSync(at(p)); } catch { return []; } },
    // Written beside itself and renamed into place, with its mode set before the rename, so a
    // secret is never readable for an instant at the umask's mode, and a reader never sees
    // half a file.
    write(p, data, mode) {
      const tmp = `${at(p)}.gfi-${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(tmp, data, { mode });
      fs.chmodSync(tmp, mode);
      fs.renameSync(tmp, at(p));
    },
    mkdir(p, mode) { fs.mkdirSync(at(p), { recursive: true, mode }); fs.chmodSync(at(p), mode); },
    chmod(p, mode) { fs.chmodSync(at(p), mode); },
    chown(p, uid, gid) { fs.lchownSync(at(p), uid, gid); },
    owner(p) { const s = sys.lstat(p); return s ? { uid: s.uid, gid: s.gid } : null; },
    symlink(target, p) {
      const tmp = `${at(p)}.gfi-${crypto.randomBytes(4).toString('hex')}`;
      fs.symlinkSync(target, tmp);
      fs.renameSync(tmp, at(p));
    },
    rename(a, b) { fs.renameSync(at(a), at(b)); },
    rm(p) { fs.rmSync(at(p), { recursive: true, force: true }); },
    copyFile(src, dest, mode) { fs.copyFileSync(src, at(dest)); fs.chmodSync(at(dest), mode); },

    randomHex(bytes) { return crypto.randomBytes(bytes).toString('hex'); },

    // ── the network, read-only ──
    // Free means: nothing answers a bind on every address, v4 and v6.
    portFree(port) {
      return new Promise((resolve) => {
        const s = net.createServer();
        s.once('error', () => resolve(false));
        s.listen({ port, host: '::', ipv6Only: false }, () => s.close(() => resolve(true)));
      });
    },
    httpGet(url, { headers = {}, timeoutMs = 3000 } = {}) {
      return new Promise((resolve) => {
        const req = http.get(url, { headers, timeout: timeoutMs }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { body += c; });
          res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', (e) => resolve({ status: 0, error: e.message }));
      });
    },
    // HTTPS to this machine's 443 under the public name, as a browser would ask for it. It
    // does not decide whether the certificate is trusted (the caller compares it with the one
    // it installed); it reports what was served and what the Team server answered through it.
    httpsGet(host, urlPath, { timeoutMs = 5000 } = {}) {
      return new Promise((resolve) => {
        const req = https.get({ host: '127.0.0.1', port: 443, path: urlPath, servername: host,
          headers: { host }, rejectUnauthorized: false, timeout: timeoutMs }, (res) => {
          const cert = res.socket.getPeerCertificate();
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { body += c; });
          res.on('end', () => resolve({ status: res.statusCode, body, fingerprint256: cert?.fingerprint256 }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', (e) => resolve({ status: 0, error: e.message }));
      });
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  return sys;
}
