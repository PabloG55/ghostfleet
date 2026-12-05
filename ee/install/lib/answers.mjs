// lib/answers.mjs: the flags, the questions, and what makes an answer acceptable. Every
// answer ends up in a config file (the Caddyfile, team.env) or an argv, so each one is
// checked against a strict shape here, before anything is written anywhere.
import fs from 'node:fs';
import crypto from 'node:crypto';

export const USAGE = `usage:
  npx ghostfleet-cli install   [--domain <name>] [--https public|private]
                               [--cert <file> --key <file>] [--admin <name>]
                               [--yes] [--dry-run]
  npx ghostfleet-cli uninstall [--keep-data] [--yes] [--dry-run]

The company install of Ghosts, on a Linux VM with systemd, Docker (userns-remap) and Node 20+.
  --domain    the name people will use, e.g. ghosts.acme.example
  --https     public: Caddy gets the certificate (the name points here; 80 and 443 are open)
              private: the company's own CA; give --cert and --key
  --admin     the first admin's name; their invite link is printed once, at the end
  --dry-run   print every step, file and command, and change nothing
  --yes       answer yes to "Proceed?"
  --keep-data (uninstall) keep the people's volumes, /var/lib/ghostfleet and the Team key

A re-run with no flags uses the answers of the last install, and changes only what differs.
\`npx ghostfleet-cli\` with no argument is the one-person install.`;

const VALUE = new Set(['--domain', '--https', '--cert', '--key', '--admin']);
const BOOL = { install: ['--yes', '--dry-run', '--help'], uninstall: ['--yes', '--dry-run', '--keep-data', '--help'] };

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd, flags: {}, errors: [] };
  for (let i = 0; i < rest.length; i++) {
    let a = rest[i];
    let v;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (a === '-h') a = '--help';
    if (a === '-y') a = '--yes';
    if (cmd === 'install' && VALUE.has(a)) {
      if (v === undefined) v = rest[++i];
      if (v === undefined || v.startsWith('--')) o.errors.push(`${a} needs a value`);
      else o.flags[a.slice(2)] = v;
    } else if ((BOOL[cmd] || []).includes(a) && v === undefined) {
      o.flags[a.slice(2)] = true;
    } else {
      o.errors.push(`unknown ${a.startsWith('-') ? 'flag' : 'argument'} for ${cmd}: ${a}`);
    }
  }
  return o;
}

// A DNS name with a dot in it, lower case, nothing else: no port, no path, no scheme, no
// whitespace, so it can sit in a Caddyfile site address and an env line as it is.
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export function checkDomain(d) {
  const v = String(d || '').trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN.test(v)) return { error: `"${d}" is not a host name like ghosts.acme.example (no scheme, port or path)` };
  return { value: v };
}

export function checkHttps(h) {
  const v = String(h || '').trim().toLowerCase();
  return v === 'public' || v === 'private' ? { value: v } : { error: `--https is public or private, not "${h}"` };
}

// Shown in Ghosts and passed as one argv entry; never through a shell.
export function checkAdmin(n) {
  const v = String(n || '').trim().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,63}$/u.test(v)) return { error: `"${n}" is not a name (letters, digits, spaces and . ' _ -, up to 64)` };
  return { value: v };
}

// The certificate must name the domain, be in date, and match the key: Caddy would start
// with a mismatched pair and every browser would refuse it, which looks like the install
// worked and the network did not.
export function checkCertPair(certPem, keyPem, domain, now = new Date()) {
  let cert;
  try { cert = new crypto.X509Certificate(certPem); } catch (e) { return { error: `the certificate does not parse as PEM: ${e.message}` }; }
  let key;
  try { key = crypto.createPrivateKey(keyPem); } catch (e) { return { error: `the key does not parse as a PEM private key: ${e.message}` }; }
  if (!cert.checkPrivateKey(key)) return { error: 'the key is not the certificate\'s key' };
  if (!cert.checkHost(domain)) return { error: `the certificate is not for ${domain} (it names: ${cert.subjectAltName || cert.subject})` };
  if (new Date(cert.validTo) < now) return { error: `the certificate expired on ${cert.validTo}` };
  if (new Date(cert.validFrom) > now) return { error: `the certificate is not valid until ${cert.validFrom}` };
  return { value: { certPem, keyPem } };
}

/**
 * Flags first, then the last install's answers, then a question (only on a terminal).
 * @returns {Promise<{answers?: object, errors: string[]}>}
 */
export async function resolveAnswers(flags, saved, { ask, readFile = (f) => fs.readFileSync(f, 'utf8'), installed = {} } = {}) {
  const errors = [];
  const a = {};

  const pick = async (key, question, check) => {
    let raw = flags[key] ?? saved?.[key];
    if (raw === undefined && ask) raw = await ask(question);
    if (raw === undefined || raw === '') { errors.push(`--${key} is needed (no terminal to ask on)`); return; }
    const r = check(raw);
    if (r.error) errors.push(r.error); else a[key] = r.value;
  };

  await pick('domain', 'The name people will use (e.g. ghosts.acme.example): ', checkDomain);
  await pick('https', 'HTTPS: "public" (Caddy gets the certificate; the name points here, 80/443 open) or "private" (your CA\'s certificate and key files): ', checkHttps);
  await pick('admin', 'The first admin\'s name: ', checkAdmin);

  if (a.https === 'private') {
    let certPem = installed.cert ?? null;
    let keyPem = installed.key ?? null;
    let certFile = flags.cert;
    let keyFile = flags.key;
    if (!certFile && !certPem && ask) certFile = await ask('The certificate file (PEM, with its chain): ');
    if (!keyFile && !keyPem && ask) keyFile = await ask('Its private key file (PEM): ');
    try { if (certFile) certPem = readFile(certFile); } catch (e) { errors.push(`--cert ${certFile}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`); }
    try { if (keyFile) keyPem = readFile(keyFile); } catch (e) { errors.push(`--key ${keyFile}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`); }
    if (!certPem || !keyPem) {
      if (!errors.length) errors.push('--https private needs --cert <file> and --key <file>');
    } else if (a.domain) {
      const r = checkCertPair(certPem, keyPem, a.domain);
      if (r.error) errors.push(r.error);
      else Object.assign(a, { certPem, keyPem, keyFrom: keyFile || null });
    }
  } else if (flags.cert || flags.key) {
    errors.push('--cert and --key go with --https private');
  }
  return errors.length ? { errors } : { answers: a, errors };
}
