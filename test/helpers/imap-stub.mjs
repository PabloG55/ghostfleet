// imap-stub.mjs — a mail server for the sign-in code rows: IMAP over TLS on 127.0.0.1, with a
// certificate from a throwaway CA this file makes, and a record of every command it was sent.
//
//   makeCa(dir, { names, node })  → { ca, key, cert, how }   PEM files for a CA and one server
//                                    certificate it signed for `names` (DNS:… or IP:…). openssl
//                                    makes them; with `node: true`, or with no openssl on PATH,
//                                    node:crypto does (an X.509 v3 written out in DER here)
//   startImap({ key, cert, user, password, messages })
//                                  → { port, commands, add(msg), close() }
//   message({ from, subject, at, parts })  → a message's bytes, for `messages` and add()
//
// The stub answers what lib/otp-imap.mjs sends and records the rest without acting on it: a
// SELECT, a STORE, a COPY, a MOVE, an EXPUNGE or a DELETE is answered OK and written down, so a
// reader that sent one is caught by the record and not by a refusal it could have worked around.
// A FETCH of a body says whether it was BODY.PEEK[] or BODY[]. A password is never written into
// the record: its LOGIN is `LOGIN <user> <password>` with the password's form (quoted or literal).
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

// ── the CA ─────────────────────────────────────────────────────────────────────────────────
const hasOpenssl = () => spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0;
export function makeCa(dir, { names = ['DNS:localhost', 'IP:127.0.0.1'], node = false, cn = 'ghostfleet test CA' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (n) => path.join(dir, n);
  if (!node && hasOpenssl()) {
    const cnf = f('ca.cnf');
    fs.writeFileSync(cnf, ['[req]', 'distinguished_name=dn', 'prompt=no', '[dn]', `CN=${cn}`,
      '[v3_ca]', 'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash',
      '[v3_leaf]', 'basicConstraints=CA:FALSE', 'authorityKeyIdentifier=keyid', 'keyUsage=critical,digitalSignature,keyEncipherment', 'extendedKeyUsage=serverAuth',
      `subjectAltName=${names.join(',')}`, ''].join('\n'));
    const run = (...a) => { const r = spawnSync('openssl', a, { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`openssl ${a[0]}: ${r.stderr}`); };
    run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', f('ca.key'));
    run('req', '-x509', '-new', '-key', f('ca.key'), '-out', f('ca.pem'), '-days', '2', '-config', cnf, '-extensions', 'v3_ca', '-sha256');
    run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', f('leaf.key'));
    run('req', '-new', '-key', f('leaf.key'), '-out', f('leaf.csr'), '-subj', '/CN=imap stub', '-config', cnf);
    run('x509', '-req', '-in', f('leaf.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'), '-set_serial', String(Date.now()),
        '-out', f('leaf.pem'), '-days', '2', '-sha256', '-extfile', cnf, '-extensions', 'v3_leaf');
    return { ca: f('ca.pem'), key: f('leaf.key'), cert: f('leaf.pem'), how: 'openssl' };
  }
  const { caPem, keyPem, certPem } = nodeCa(names, cn);
  fs.writeFileSync(f('ca.pem'), caPem); fs.writeFileSync(f('leaf.key'), keyPem, { mode: 0o600 }); fs.writeFileSync(f('leaf.pem'), certPem);
  return { ca: f('ca.pem'), key: f('leaf.key'), cert: f('leaf.pem'), how: 'node' };
}

// DER, by hand: just what an X.509 v3 CA and server certificate need.
const dlen = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), dlen(body.length), body]);
const seq = (...x) => tlv(0x30, Buffer.concat(x));
const set = (...x) => tlv(0x31, Buffer.concat(x));
// The shortest form only: a leading 00 that no sign bit needs is illegal, and openssl refuses the
// whole certificate over it. Eight random bytes for a serial start that way 1 time in 512.
const int = (buf) => {
  let i = 0; while (i < buf.length - 1 && buf[i] === 0 && !(buf[i + 1] & 0x80)) i++;
  return tlv(0x02, buf[i] & 0x80 ? Buffer.concat([Buffer.from([0]), buf.subarray(i)]) : buf.subarray(i));
};
const oid = (s) => {
  const p = s.split('.').map(Number), out = [40 * p[0] + p[1]];
  for (const v of p.slice(2)) { const b = [v & 0x7f]; let x = v >>> 7; while (x) { b.unshift((x & 0x7f) | 0x80); x >>>= 7; } out.push(...b); }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const utc = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const bits = (b) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const octets = (b) => tlv(0x04, b);
const TRUE = tlv(0x01, Buffer.from([0xff]));
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const name = (cn) => seq(set(seq(oid('2.5.4.3'), utf8(cn))));
const ext = (id, critical, value) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
const keyUsage = (byte, unused) => tlv(0x03, Buffer.from([unused, byte]));
function san(names) {
  return seq(...names.map(n => {
    const [k, v] = n.split(':');
    if (k === 'IP') return tlv(0x87, Buffer.from(v.split('.').map(Number)));
    return tlv(0x82, Buffer.from(v, 'ascii'));
  }));
}
function cert({ issuer, subject, spki, signer, ca, names }) {
  const now = Date.now();
  const exts = ca
    ? [ext('2.5.29.19', true, seq(TRUE)), ext('2.5.29.15', true, keyUsage(0x06, 1))]
    : [ext('2.5.29.19', false, seq()), ext('2.5.29.15', true, keyUsage(0xa0, 5)), ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
       ext('2.5.29.17', false, san(names))];
  const tbs = seq(tlv(0xa0, int(Buffer.from([2]))), int(crypto.randomBytes(8)), ECDSA_SHA256, name(issuer),
    seq(utc(new Date(now - 3600e3)), utc(new Date(now + 2 * 86400e3))), name(subject), spki, tlv(0xa3, seq(...exts)));
  const sig = crypto.sign('sha256', tbs, signer);
  return seq(tbs, ECDSA_SHA256, bits(sig));
}
const pem = (der, label) => `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
function nodeCa(names, cn) {
  const ca = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leaf = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const caDer = cert({ issuer: cn, subject: cn, spki: ca.publicKey.export({ type: 'spki', format: 'der' }), signer: ca.privateKey, ca: true });
  const leafDer = cert({ issuer: cn, subject: 'imap stub', spki: leaf.publicKey.export({ type: 'spki', format: 'der' }), signer: ca.privateKey, ca: false, names });
  return { caPem: pem(caDer, 'CERTIFICATE'), certPem: pem(leafDer, 'CERTIFICATE'), keyPem: leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// ── a message ──────────────────────────────────────────────────────────────────────────────
// parts: [{ type: 'text/plain'|'text/html', charset, encoding: 'quoted-printable'|'base64'|'8bit', body }]
// One part is the whole message; more are a multipart/alternative.
const qp = (buf) => {
  let out = '', line = 0;
  for (const b of buf) {
    const c = (b >= 33 && b <= 126 && b !== 61) || b === 32 ? String.fromCharCode(b) : b === 10 ? '\n' : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    if (c === '\n') { out += '\r\n'; line = 0; continue; }
    if (line + c.length > 74) { out += '=\r\n'; line = 0; }
    out += c; line += c.length;
  }
  return out;
};
const encode = (p) => {
  const bytes = p.charset && /8859-1|latin/i.test(p.charset) ? Buffer.from(p.body, 'latin1') : Buffer.from(p.body, 'utf8');
  if (p.encoding === 'base64') return bytes.toString('base64').match(/.{1,76}/g).join('\r\n');
  if (p.encoding === 'quoted-printable') return qp(bytes);
  return bytes.toString('latin1');
};
const partHead = (p) => `Content-Type: ${p.type || 'text/plain'}; charset="${p.charset || 'utf-8'}"\r\nContent-Transfer-Encoding: ${p.encoding || '8bit'}\r\n`;
export function message({ from, subject = 'Your sign-in', at = Date.now(), parts }) {
  const head = `From: ${from}\r\nTo: heron@example.com\r\nSubject: ${subject}\r\nDate: ${new Date(at).toUTCString()}\r\nMIME-Version: 1.0\r\n`;
  if (parts.length === 1) return Buffer.from(`${head}${partHead(parts[0])}\r\n${encode(parts[0])}\r\n`, 'latin1');
  const b = `b-${crypto.randomBytes(6).toString('hex')}`;
  const body = parts.map(p => `--${b}\r\n${partHead(p)}\r\n${encode(p)}\r\n`).join('') + `--${b}--\r\n`;
  return Buffer.from(`${head}Content-Type: multipart/alternative; boundary="${b}"\r\n\r\nThis is a multi-part message.\r\n${body}`, 'latin1');
}

// ── the server ─────────────────────────────────────────────────────────────────────────────
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const idate = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`; };
const dayOf = (s) => { const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s); return m ? Date.UTC(+m[3], MONTHS.indexOf(m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()), +m[1]) : NaN; };
const fromOf = (raw) => (/^From:\s*(.*)$/mi.exec(raw.toString('latin1')) || [, ''])[1];

// messages: [{ at (ms, the INTERNALDATE), raw (Buffer) }]
export function startImap({ key, cert, user, password, messages = [] }) {
  const box = messages.map(m => ({ ...m }));
  const commands = [], socks = new Set();
  const server = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (sock) => {
    socks.add(sock); sock.on('close', () => socks.delete(sock));
    sock.on('error', () => {});
    sock.write('* OK [CAPABILITY IMAP4rev1] stub ready\r\n');
    let buf = Buffer.alloc(0), want = 0, line = '', forms = [];
    const answer = (tag, verb, args, form) => {
      const V = verb.toUpperCase();
      commands.push({ verb: V, args: V === 'LOGIN' ? `${args.split(' ')[0]} <${form}>` : args });
      const ok = (t = 'done') => sock.write(`${tag} OK ${t}\r\n`);
      if (V === 'CAPABILITY') { sock.write('* CAPABILITY IMAP4rev1\r\n'); return ok(); }
      if (V === 'LOGIN') return sock.loginOk ? ok() : sock.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      if (V === 'LOGOUT') { sock.write('* BYE\r\n'); ok(); return sock.end(); }
      if (V === 'EXAMINE' || V === 'SELECT') { sock.write(`* ${box.length} EXISTS\r\n* 0 RECENT\r\n`); return ok(V === 'EXAMINE' ? '[READ-ONLY] EXAMINE done' : '[READ-WRITE] SELECT done'); }
      if (V === 'NOOP') { sock.write(`* ${box.length} EXISTS\r\n`); return ok(); }
      if (V === 'SEARCH') {
        const since = dayOf((/SINCE (\S+)/i.exec(args) || [])[1] || '');
        const from = (/FROM "([^"]*)"/i.exec(args) || [])[1];
        const hits = box.map((m, i) => [m, i + 1]).filter(([m]) => (!Number.isFinite(since) || m.at >= since) && (!from || fromOf(m.raw).toLowerCase().includes(from.toLowerCase())));
        sock.write(`* SEARCH${hits.map(([, n]) => ` ${n}`).join('')}\r\n`); return ok();
      }
      if (V === 'FETCH') {
        const m = /^([\d,:*]+) \((.*)\)$/.exec(args);
        if (!m) return sock.write(`${tag} BAD fetch\r\n`);
        const nums = m[1].split(',').map(Number).filter(n => n >= 1 && n <= box.length);
        const items = m[2].toUpperCase();
        for (const n of nums) {
          const msg = box[n - 1];
          const bits = [`INTERNALDATE "${idate(msg.at)}"`];
          if (items.includes('RFC822.SIZE')) bits.push(`RFC822.SIZE ${msg.raw.length}`);
          if (items.includes('BODY')) {
            sock.write(`* ${n} FETCH (${bits.join(' ')} BODY[] {${msg.raw.length}}\r\n`);
            sock.write(msg.raw); sock.write(')\r\n');
          } else sock.write(`* ${n} FETCH (${bits.join(' ')})\r\n`);
        }
        return ok();
      }
      // STORE, COPY, MOVE, EXPUNGE, DELETE and anything else: written down, answered, not done.
      return ok();
    };
    const take = () => {
      for (;;) {
        if (want) {
          if (buf.length < want) return;
          const lit = buf.subarray(0, want); buf = buf.subarray(want); want = 0;
          line += ` \u0000${forms.length}\u0000`; forms.push(lit.toString('utf8'));
          continue;
        }
        const crlf = buf.indexOf('\r\n');
        if (crlf < 0) return;
        let l = buf.subarray(0, crlf).toString('utf8'); buf = buf.subarray(crlf + 2);
        const lit = /\{(\d+)\}$/.exec(l);
        if (lit) { line += (line ? '' : '') + l.slice(0, lit.index).replace(/ $/, ''); want = Number(lit[1]); sock.write('+ go on\r\n'); continue; }
        line += l;
        const full = line; line = '';
        const lits = forms; forms = [];
        const m = /^(\S+) (\S+) ?(.*)$/.exec(full);
        if (!m) { sock.write('* BAD what\r\n'); continue; }
        let [, tag, verb, args] = m;
        let form = 'none';
        if (verb.toUpperCase() === 'LOGIN') {
          // `LOGIN "user" "pass"`, either of them a literal; unquoted for the check.
          const toks = [];
          const re = /"((?:[^"\\]|\\.)*)"|\u0000(\d+)\u0000|(\S+)/g;
          let t;
          while ((t = re.exec(args))) toks.push(t[1] != null ? { v: t[1].replace(/\\(.)/g, '$1'), f: 'quoted' } : t[2] != null ? { v: lits[Number(t[2])], f: 'literal' } : { v: t[3], f: 'atom' });
          form = toks[1]?.f || 'none';
          sock.loginOk = toks[0]?.v === user && toks[1]?.v === password;
          args = `${toks[0]?.v ?? ''}`;
        }
        answer(tag, verb, args, form);
      }
    };
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); take(); });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port, commands,
    add(m) { box.push({ ...m }); },
    close: () => new Promise(r => { server.close(() => r()); for (const s of socks) try { s.destroy(); } catch {} setTimeout(r, 500); }),
    server,
  })));
}
