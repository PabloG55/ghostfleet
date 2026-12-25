#!/usr/bin/env node
// otp-imap-check — lib/otp-imap.mjs against a mail server stub that records every command.
//
//     node test/helpers/otp-imap-check.mjs [root]      # "name <US> want <US> got" rows
//
// THE SHAPE OF WHAT IT GUARDS. A ghost signing in reads the owner's mailbox for a code. Three
// things must hold, each a row here: it finds the right code (the newest from the sign-in's sender
// after the moment it asked, not an older one and not another sender's); it changes nothing in the
// mailbox (EXAMINE and never SELECT, BODY.PEEK[] and never BODY[], and no STORE, COPY, MOVE, EXPUNGE
// or DELETE, read off the stub's record of what it was sent); and it says nothing it read (a wait
// that runs out, a refused password and a certificate it does not trust are each plain words with
// no code, no message text and no password in them). The stub's certificate comes from a CA made
// here (test/helpers/imap-stub.mjs), handed to the reader through GHOSTFLEET_IMAP_CA, which adds a
// root and never turns checking off: a server with a certificate from another CA, or for another
// name, is refused before it is sent anything at all.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { makeCa, startImap, message } from './imap-stub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'otp-imap.')));
const servers = [];

const USER = 'heron@example.com', PASS = 'pä"ss-wörd\\1';
const ca = makeCa(path.join(tmp, 'ca'));
const other = makeCa(path.join(tmp, 'other'), { cn: 'some other CA' });                 // a CA nobody added
const misnamed = makeCa(path.join(tmp, 'misnamed'), { names: ['DNS:imap.other.example'], cn: 'misnamed test CA' }); // the right kind, the wrong name
// The fallback, always tried, with the serials that 1 run in 512 draws: they start 00 and then a
// byte under 80. Written as drawn, the certificate is refused as badly padded.
const randomBytes = crypto.randomBytes;
let drawn = 0;
crypto.randomBytes = (n, ...rest) => n === 8 ? Buffer.from([0, 2, 0, 0, 0, 0, 0, ++drawn]) : randomBytes(n, ...rest);
const nodeMade = makeCa(path.join(tmp, 'node'), { node: true, cn: 'node-made test CA' });
crypto.randomBytes = randomBytes;
// One file of roots, as an owner with a private mail server would give one: the test CA, the CA
// that signed the misnamed certificate, and the node-made one.
const roots = path.join(tmp, 'roots.pem');
fs.writeFileSync(roots, [ca.ca, misnamed.ca, nodeMade.ca].map(f => fs.readFileSync(f, 'utf8')).join(''));
process.env.GHOSTFLEET_IMAP_CA = roots;
const I = await import(pathToFileURL(path.join(ROOT, 'lib', 'otp-imap.mjs')).href);
const OC = await import(pathToFileURL(path.join(ROOT, 'lib', 'otp-code.mjs')).href);

// ── who an emailed code is from: the whole address, or a glob anchored to the whole of it ──────
// 'no-reply@bank.example' is a substring of 'no-reply@bank.example.evil.net', and a substring match
// handed that sender a sign-in's code; a glob tried against the whole header let a display name
// carry an address past it.
is('an email sender matches the whole address: never a longer one that contains it, nor a part of one',
   [true, true, false, false, false],
   [OC.senderMatches('"Bank" <no-reply@bank.example>', 'no-reply@bank.example'), OC.senderMatches('NO-REPLY@Bank.Example', 'no-reply@bank.example'),
    OC.senderMatches('no-reply@bank.example.evil.net', 'no-reply@bank.example'), OC.senderMatches('"Bank" <no-reply@bank.example.evil.net>', 'no-reply@bank.example'),
    OC.senderMatches('no-reply@bank.example', 'bank.example')]);
is('an email sender glob is anchored to the whole address, and never tried against a display name',
   [true, true, false, false, false],
   [OC.senderMatches('"Bank" <alerts@bank.example>', '*@bank.example'), OC.senderMatches('no-reply@mail.bank.example', 'no-reply@*.bank.example'),
    OC.senderMatches('alerts@bank.example.evil.net', '*@bank.example'), OC.senderMatches('"alerts@bank.example" <x@evil.net>', '*@bank.example'),
    OC.senderMatches('"no-reply@bank.example" <x@evil.net>', '*bank.example*')]);

const plain = (body, more = {}) => ({ type: 'text/plain', encoding: 'quoted-printable', body, ...more });
const at = Date.now();
const mail = (from, when, parts, subject) => ({ at: when, raw: message({ from, at: when, parts, subject }) });
async function server(messages, c = ca) {
  const s = await startImap({ key: c.key, cert: c.cert, user: USER, password: PASS, messages });
  servers.push(s);
  return s;
}
const ask = (s, more = {}) => I.emailCode({ imap: { host: '127.0.0.1', port: s.port, user: USER }, password: PASS, from: '*@example.com', since: at, timeout: 3, pollMs: 150, ...more })
  .then(code => ({ code }), e => ({ status: e.status, text: e.message }));
const verbs = (s) => s.commands.map(c => c.verb);

try {
  is('the stub\'s CA is made with openssl here, or by node where there is none', true, ['openssl', 'node'].includes(ca.how));

  // ── the right code ─────────────────────────────────────────────────────────────────────
  const s1 = await server([
    mail('"Portal" <no-reply@example.com>', at - 120000, [plain('Your verification code is 111111.')]),     // before the ask
    mail('Billing <alerts@billing-svc.example>', at + 1000, [plain('Your verification code is 222222.')]),  // another sender, newer
    mail('"Portal" <no-reply@example.com>', at + 2000, [plain('Your verification code is 333333.')]),
    mail('"Portal" <no-reply@example.com>', at + 3000, [plain('Your verification code is 444444. It expires at 12:30.'),
      { type: 'text/html', encoding: 'base64', body: '<p>Your verification code is <b>444444</b></p>' }]),
    mail('Billing <alerts@billing-svc.example>', at + 4000, [plain('Your verification code is 555555.')]),  // another sender, newer
    // Another sender wearing the sign-in's address as its name: the server's SEARCH FROM, a
    // substring, lets it through, so only the match made here keeps its code out.
    mail('"no-reply@example.com" <alerts@billing-svc.example>', at + 5000, [plain('Your verification code is 666666.')]),  // newest
  ]);
  const r1 = await ask(s1);
  is('the newest code from the sign-in\'s sender, after the moment it asked; never another sender\'s, not one named like it', { code: '444444' }, r1);

  // ── read only, from the stub's own record ─────────────────────────────────────────────────
  is('the inbox is opened with EXAMINE, and never SELECT', [true, false], [verbs(s1).includes('EXAMINE'), verbs(s1).includes('SELECT')]);
  is('nothing is marked, moved or deleted: no STORE, COPY, MOVE, EXPUNGE or DELETE was sent', [],
     verbs(s1).filter(v => ['STORE', 'UID', 'COPY', 'MOVE', 'EXPUNGE', 'DELETE', 'CLOSE', 'APPEND'].includes(v)));
  const bodies = s1.commands.filter(c => c.verb === 'FETCH' && /BODY/i.test(c.args));
  is('every body is fetched with BODY.PEEK[], which leaves a message unread', [true, true],
     [bodies.length >= 1, bodies.every(c => /BODY\.PEEK\[\]/i.test(c.args) && !/BODY\[\]/i.test(c.args.replace(/BODY\.PEEK\[\]/ig, '')))]);
  is('a body is fetched only for a message newer than the ask, and the sign-in\'s sender is asked of the server',
     [true, true], [bodies.every(c => !/^1 /.test(c.args)), s1.commands.some(c => c.verb === 'SEARCH' && /FROM "@example\.com"/.test(c.args))]);
  is('a password with a quote, a backslash and a letter outside ASCII goes as a literal, and logs in',
     ['LOGIN', `${USER} <literal>`, true], [s1.commands[0]?.verb, s1.commands[0]?.args, verbs(s1).includes('LOGOUT')]);

  // ── what is read: the parts a code hides in ───────────────────────────────────────────────
  const latin = I.readMessage(message({ from: '=?iso-8859-1?Q?Portal_Se=F1al?= <no-reply@example.com>',
    parts: [{ type: 'text/plain', charset: 'iso-8859-1', encoding: 'quoted-printable', body: 'Su código de verificación es 739104' }] }));
  is('quoted-printable latin-1, and an encoded From: the code, the name and the sender read right',
     ['739104', 'Portal Señal <no-reply@example.com>'], [I.codeOf(latin), latin.from]);
  const html = I.readMessage(message({ from: 'no-reply@example.com', parts: [{ type: 'text/html', encoding: 'base64',
    body: '<html><head><style>.x{width:123456px}</style></head><body><p>Hola,</p><p>Tu c&oacute;digo es</p><table><tr><td>&nbsp;582014&nbsp;</td></tr></table><p>© 2026</p></body></html>' }] }));
  is('a base64 html-only message: the code in it, not a number in its style sheet or its footer', '582014', I.codeOf(html));
  const pattern = I.readMessage(message({ from: 'no-reply@example.com', parts: [plain('Ref 900100. Sign-in code: AB-12-CD.')] }));
  is('a sign-in\'s own pattern wins over the default', ['AB-12-CD', '900100'], [I.codeOf(pattern, 'code: ([A-Z0-9-]+)'), I.codeOf(pattern)]);

  // ── a code that comes while it waits ──────────────────────────────────────────────────────
  const s2 = await server([mail('"Portal" <no-reply@example.com>', at - 600000, [plain('Your verification code is 111111.')])]);
  const waiting = ask(s2, { timeout: 5 });
  setTimeout(() => s2.add(mail('"Portal" <no-reply@example.com>', Date.now(), [plain('Your one-time code: 864209')])), 600);
  const r2 = await waiting;
  is('a code that arrives during the wait is found on a later poll', [{ code: '864209' }, true], [r2, verbs(s2).includes('NOOP')]);

  // ── what it says when it cannot ──────────────────────────────────────────────────────────
  const s3 = await server([
    mail('"Portal" <no-reply@example.com>', at - 120000, [plain('Your verification code is 111111.')]),
    mail('Billing <alerts@billing-svc.example>', at + 1000, [plain('Your verification code is 222222.')]),
  ]);
  const t0 = Date.now();
  const r3 = await ask(s3, { timeout: 2 });
  const quiet = (r) => !['111111', '222222', '333333', '444444', 'verification', PASS, 'Billing', 'billing-svc'].some(v => String(r.text || '').includes(v));
  is('with only an older message and another sender\'s, the wait runs out and says so plainly, with neither code in it',
     [504, 'no code came by email in 2 seconds', true, true], [r3.status, r3.text, quiet(r3), Date.now() - t0 >= 1800]);
  const r4b = await I.emailCode({ imap: { host: '127.0.0.1', port: s3.port, user: USER }, password: 'not-the-password', from: '*@example.com', since: at, timeout: 2, pollMs: 150 })
    .then(() => ({}), e => ({ status: e.status, text: e.message }));
  is('a refused password says so plainly, without the password or the server\'s words', [502, true, false, false],
     [r4b.status, /refused the mailbox's user and password/.test(r4b.text), r4b.text.includes('not-the-password'), /AUTHENTICATIONFAILED|Invalid credentials/.test(r4b.text)]);

  // ── certificates ──────────────────────────────────────────────────────────────────────────
  const rogue = await server([mail('"Portal" <no-reply@example.com>', at + 1000, [plain('Your verification code is 999999.')])], other);
  const r5 = await ask(rogue);
  is('a certificate from a CA nobody added is refused, and the server is sent nothing: not the user, not the password',
     [502, true, []], [r5.status, /did not show a certificate this computer trusts/.test(r5.text || ''), rogue.commands]);
  const wrongName = await server([mail('"Portal" <no-reply@example.com>', at + 1000, [plain('Your verification code is 999999.')])], misnamed);
  const r6 = await ask(wrongName);
  is('a certificate from a trusted CA for another name is refused too, and nothing is sent',
     [502, true, []], [r6.status, /did not show a certificate this computer trusts/.test(r6.text || ''), wrongName.commands]);
  delete process.env.GHOSTFLEET_IMAP_CA;
  const r7 = await ask(s1);
  process.env.GHOSTFLEET_IMAP_CA = roots;
  is('without GHOSTFLEET_IMAP_CA the test CA is not trusted: the extra root is added, never assumed', 502, r7.status);
  const byNode = await server([mail('"Portal" <no-reply@example.com>', at + 1000, [plain('Your verification code is 135790.')])], nodeMade);
  is('the node-made certificates did draw the padded serials', 2, drawn);
  is('a CA made by node (where there is no openssl) works the same', { code: '135790' }, await ask(byNode));
} catch (e) {
  is('the email code check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  for (const s of servers) await s.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(rows.join('\n'));
