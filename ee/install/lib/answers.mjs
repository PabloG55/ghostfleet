// lib/answers.mjs: the flags, the questions, and what makes an answer acceptable. Every
// answer ends up in a config file (the Caddyfile, team.env) or an argv, so each one is
// checked against a strict shape here, before anything is written anywhere.
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';

export const USAGE = `usage:
  npx ghostfleet-cli install   [--domain <name>] [--https public|private]
                               [--cert <file> --key <file>] [--admin <name>]
                               [--trusted-proxies <list>|none] [--relay|--no-relay]
                               [--relay-domain <name>|none] [--old-domain <list>|none]
                               [--hosted|--no-hosted] [--contact <address>] [--privacy-url <url>]
                               [--max-people <n>] [--trial|--no-trial] [--space-disk <size>|none]
                               [--yes] [--dry-run]
  npx ghostfleet-cli uninstall [--keep-data] [--yes] [--dry-run]

The company install of Ghosts, on a Linux VM with systemd, Docker (userns-remap) and Node 20+.
  --domain    the name people will use, e.g. ghosts.acme.example
  --https     public: Caddy gets the certificate (the name points here; 80 and 443 are open)
              private: the company's own CA; give --cert and --key
  --admin     the first admin's name; their invite link is printed once, at the end
  --trusted-proxies
              only when another proxy of yours sits in front of this VM (a load balancer,
              the host's own reverse proxy): its addresses or CIDRs, comma-separated, e.g.
              10.0.0.0/8,192.0.2.10. Without it every sign-in seems to come from that proxy
              and shares one failure limit. Requests from anywhere else still count as the
              address that reached this VM, whatever they claim. "none" removes the setting.
  --relay     also run the relay, so a phone reaches its person's machine without Tailscale
              (docs/relay.md): its own service and user, and https://<domain>/relay/v1/*
              routed to it. --no-relay takes the service and the route out and keeps the
              list of machines in /var/lib/ghostfleet/relay.
  --relay-domain
              a name of its own for the relay, e.g. relay.acme.example: only /relay/v1/* answers
              there, and --domain serves the pages alone. "none" puts it back on --domain.
  --old-domain
              names this VM had before, comma-separated. The computers that joined the relay under
              one go on working there, and its pages send people on to --domain. "none" drops them.
  --hosted    this server is yours for other people, not a company's for its own: they come in with
              a code you give, speak to nobody's admin, and can delete everything themselves
              (docs/ghosts-team.md, "A server for people"). Needs --contact. With --relay, the phone
              app can sign people up as well.
  --contact   where those people write to you: a mail address or an https:// page
  --privacy-url
              the page that says what is kept of a person, linked before they come in
  --max-people
              how many people this VM has room for; 0 is no limit
  --trial     say that this server is free while it is a trial
  --space-disk
              each person's share of the disk, e.g. 4g. The disk for it comes first:
              ee/ghosts-team/host/disk.sh setup <size of all of it>. "none" is no limit.
  --dry-run   print every step, file and command, and change nothing
  --yes       answer yes to "Proceed?"
  --keep-data (uninstall) keep the people's volumes, /var/lib/ghostfleet and the Team key

A re-run with no flags uses the answers of the last install, and changes only what differs.
\`npx ghostfleet-cli\` with no argument is the one-person install.`;

const VALUE = new Set(['--domain', '--https', '--cert', '--key', '--admin', '--trusted-proxies',
  '--relay-domain', '--old-domain', '--contact', '--privacy-url', '--max-people', '--space-disk']);
const BOOL = { install: ['--yes', '--dry-run', '--help', '--relay', '--no-relay', '--hosted', '--no-hosted', '--trial', '--no-trial'], uninstall: ['--yes', '--dry-run', '--keep-data', '--help'] };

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

// Several names, or "none". The same shape as --domain, each.
export function checkDomains(v, flag) {
  const raw = String(v ?? '').trim();
  if (raw === '' || raw.toLowerCase() === 'none') return { value: [] };
  const out = [];
  for (const d of raw.split(/[\s,]+/).filter(Boolean)) {
    const r = checkDomain(d);
    if (r.error) return { error: `--${flag}: ${r.error}` };
    if (!out.includes(r.value)) out.push(r.value);
  }
  return { value: out };
}

// Both land in team.env, which systemd reads and a shell sources (reinviteCommand), so what a shell
// would act on is not an address here: no quote, $, ;, &, ~ or space.
const LINK = /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._\/?=%+@#-]*)?$/;
export function checkLink(v, flag, { mail = false } = {}) {
  const raw = String(v ?? '').trim(), at = raw.replace(/^mailto:/i, '');
  if (raw === '') return { value: '' };
  if (LINK.test(raw)) return { value: raw };
  if (mail && /^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/.test(at)) return { value: `mailto:${at}` };
  return { error: `--${flag}: "${v}" is not ${mail ? 'a mail address or ' : ''}an https:// address` };
}

export function checkMaxPeople(v) {
  const raw = String(v ?? '').trim() || '0';
  return /^\d{1,5}$/.test(raw) ? { value: Number(raw) } : { error: `--max-people is how many people may have a space here: a whole number, or 0 for no limit, not "${v}"` };
}

// The provisioner's own rule (ee/ghosts-team/provisioner/spec.mjs checkDisk), said before anything is written.
export function checkSpaceDisk(v) {
  const raw = String(v ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'none') return { value: '' };
  const m = /^(\d{1,4})g$/.exec(raw), g = m ? Number(m[1]) : 0;
  return g >= 1 && g <= 1024 ? { value: `${g}g` } : { error: `--space-disk is a size from 1g to 1024g, like 4g, not "${v}"` };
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

// The proxies in front of this VM: addresses and CIDRs, nothing else, since the list is written into
// team.env and the Caddyfile as it is. "none" or nothing is no list, which trusts nothing. The Team
// server parses the same variable with its own copy of these rules (ee/team/server/proxy.mjs), which
// it cannot import from here: this folder runs on its own (npx-install.mjs). A row in
// install.test.mjs puts one table of lists through both, so the two refuse the same things.
export function checkTrustedProxies(v) {
  const raw = String(v ?? '').trim();
  if (raw === '' || raw.toLowerCase() === 'none') return { value: '' };
  const items = raw.split(/[\s,]+/).filter(Boolean);
  for (const item of items) {
    const [addr, bits, extra] = item.split('/');
    const kind = net.isIP(addr);
    const why = !kind || extra !== undefined ? 'is not an address or a CIDR'
      : bits === undefined ? null
      : !/^\d{1,3}$/.test(bits) || Number(bits) > (kind === 4 ? 32 : 128) ? `has no prefix length an ipv${kind} CIDR can have`
      : Number(bits) === 0 ? 'trusts every address, so any client could choose the address it is counted as' : null;
    if (why) return { error: `--trusted-proxies: "${item}" ${why} (give addresses or CIDRs, comma-separated, or "none")` };
  }
  return { value: items.join(',') };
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
  // Never asked: most VMs have no proxy in front, and the question would only confuse them.
  const tp = checkTrustedProxies(flags['trusted-proxies'] ?? saved?.trustedProxies ?? '');
  if (tp.error) errors.push(tp.error); else a.trustedProxies = tp.value;
  // Never asked either: a re-run keeps what the last one had, and only a flag changes it.
  if (flags.relay && flags['no-relay']) errors.push('--relay and --no-relay say opposite things');
  a.relay = flags.relay ? true : flags['no-relay'] ? false : saved?.relay === true;

  // The rest is never asked either, and is kept by a re-run in the same way.
  const quiet = (key, value, check) => { const r = check(value); if (r.error) errors.push(r.error); else a[key] = r.value; };
  const yesNo = (key) => {
    if (flags[key] && flags[`no-${key}`]) errors.push(`--${key} and --no-${key} say opposite things`);
    a[key] = flags[key] ? true : flags[`no-${key}`] ? false : saved?.[key] === true;
  };
  yesNo('hosted'); yesNo('trial');
  quiet('relayDomain', flags['relay-domain'] ?? saved?.relayDomain, (v) => {
    const r = checkDomains(v, 'relay-domain');
    return r.error ? r : r.value.length > 1 ? { error: '--relay-domain is one name' } : { value: r.value[0] === a.domain ? '' : r.value[0] || '' };
  });
  quiet('oldDomains', flags['old-domain'] ?? (saved?.oldDomains || []).join(','), (v) => checkDomains(v, 'old-domain'));
  // Said now, and not only remembered: plan() lets an address go only on somebody's word.
  a.oldSaid = flags['old-domain'] !== undefined; a.relaySaid = flags['relay-domain'] !== undefined;
  quiet('contact', flags.contact ?? saved?.contact, (v) => checkLink(v, 'contact', { mail: true }));
  quiet('privacyUrl', flags['privacy-url'] ?? saved?.privacyUrl, (v) => checkLink(v, 'privacy-url'));
  quiet('maxPeople', flags['max-people'] ?? saved?.maxPeople, checkMaxPeople);
  quiet('spaceDisk', flags['space-disk'] ?? saved?.spaceDisk, checkSpaceDisk);
  if (a.relayDomain && !a.relay) errors.push('--relay-domain goes with --relay');
  if (a.hosted && !a.contact) errors.push('--hosted needs --contact: somebody who has lost their phone and their passkey can only write to you');
  if (a.trial && !a.hosted) errors.push('--trial goes with --hosted');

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
      const bad = [...new Set([a.domain, a.relayDomain, ...(a.oldDomains || [])].filter(Boolean))].map((d) => checkCertPair(certPem, keyPem, d).error).find(Boolean);
      if (bad) errors.push(bad);
      else Object.assign(a, { certPem, keyPem, keyFrom: keyFile || null });
    }
  } else if (flags.cert || flags.key) {
    errors.push('--cert and --key go with --https private');
  }
  return errors.length ? { errors } : { answers: a, errors };
}
