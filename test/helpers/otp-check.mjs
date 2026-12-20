// TOTP, checked against the published tables (lib/otp.mjs): RFC 6238 Appendix B for every
// algorithm at every time it lists, RFC 4226 Appendix D for HOTP, RFC 4648 §10 for base32, and an
// otpauth:// address that changes the period and the algorithm. The expected codes are typed in
// from the RFCs, never computed here: a row that made its answer with the code it checks passes
// on any code at all.
import * as OTP from '../../lib/otp.mjs';

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const err = (fn) => { try { fn(); return null; } catch (e) { return e.status || 'thrown'; } };

// RFC 6238 Appendix B: the seed is the ASCII digits, as long as each algorithm's block wants.
const SEEDS = {
  SHA1: Buffer.from('12345678901234567890'),
  SHA256: Buffer.from('12345678901234567890123456789012'),
  SHA512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
};
const TABLE = [
  [59, { SHA1: '94287082', SHA256: '46119246', SHA512: '90693936' }],
  [1111111109, { SHA1: '07081804', SHA256: '68084774', SHA512: '25091201' }],
  [1111111111, { SHA1: '14050471', SHA256: '67062674', SHA512: '99943326' }],
  [1234567890, { SHA1: '89005924', SHA256: '91819424', SHA512: '93441116' }],
  [2000000000, { SHA1: '69279037', SHA256: '90698825', SHA512: '38618901' }],
  [20000000000, { SHA1: '65353130', SHA256: '77737706', SHA512: '47863826' }],
];
for (const alg of ['SHA1', 'SHA256', 'SHA512']) {
  const want = TABLE.map(([, c]) => c[alg]);
  const got = TABLE.map(([t]) => OTP.totp(SEEDS[alg], { algorithm: alg, digits: 8, now: t * 1000 }));
  is(`RFC 6238 Appendix B: ${alg}, 8 digits, at all six times`, want, got);
}
// The same seed as base32 text gives the same codes: what a seed saved from a sheet is.
is('a base32 seed gives the codes its bytes give', '94287082',
   OTP.totp(OTP.base32Encode(SEEDS.SHA1), { digits: 8, now: 59000 }));
// The defaults are the ones every authenticator app assumes: 30 s, 6 digits, SHA-1. RFC 4226
// Appendix D is the same seed counted 0..9.
is('defaults are 30 s, 6 digits, SHA-1 (RFC 6238 at 59 s, last six digits)', '287082', OTP.totp(SEEDS.SHA1, { now: 59000 }));
is('RFC 4226 Appendix D: HOTP counters 0–9',
   ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'],
   Array.from({ length: 10 }, (_, c) => OTP.hotp(SEEDS.SHA1, c)));

// RFC 4648 §10.
const B32 = [['', ''], ['f', 'MY======'], ['fo', 'MZXQ===='], ['foo', 'MZXW6==='], ['foob', 'MZXW6YQ='], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI======']];
is('RFC 4648 §10: base32 decodes every vector', B32.map(([t]) => t), B32.map(([, b]) => OTP.base32Decode(b).toString()));
is('base32 is read as people paste it: lower case, spaces, dashes, no padding', 'foobar', OTP.base32Decode('mzxw 6ytb-oi').toString());
// Every vector above is ASCII, which never sets a byte's top bit: a decoder that dropped it would
// pass them all. These bytes set it, and their text is Python's base64.b32encode, not this code's.
is('base32 keeps the top bit of every byte (a seed is random bytes, not text)', 'ff00807fa55adeadbeef', OTP.base32Decode('74AIA75FLLPK3PXP').toString('hex'));
is('base32 refuses a letter it does not have (0, 1, 8, 9)', [400, 400], [err(() => OTP.base32Decode('MZXW6YTB0I')), err(() => OTP.base32Decode('MZXW1YTB'))]);

// AN OTPAUTH ADDRESS THAT CHANGES WHAT A CODE IS. A 60 s period counts T=1 at 119 s, which is the
// table's SHA-256 code at 59 s for a 30 s period: the same counter. Its secret is the SHA-256 seed.
const uri = `otpauth://totp/Portal%20Inc:heron%40example.com?secret=${OTP.base32Encode(SEEDS.SHA256).replace(/=+$/, '')}&issuer=Portal%20Inc&algorithm=SHA256&digits=8&period=60`;
const p = OTP.parseOtpauth(uri);
is('otpauth://: period, digits, algorithm, issuer and label are read', [60, 8, 'SHA256', 'Portal Inc', 'Portal Inc:heron@example.com'],
   [p.period, p.digits, p.algorithm, p.issuer, p.label]);
is('otpauth://: its secret is the seed\'s', SEEDS.SHA256.toString('hex'), OTP.base32Decode(p.secret).toString('hex'));
is('otpauth://: a 60 s SHA-256 code, at 119 s and at 60 s (the same counter)', ['46119246', '46119246'],
   [OTP.codeOrSeed(uri, 119000), OTP.codeOrSeed(uri, 60000)]);
is('otpauth://: at 120 s the next 60 s window has begun, and its code is another', true, OTP.codeOrSeed(uri, 120000) !== '46119246');
is('a code a source made is passed through as it is', '123456', OTP.codeOrSeed(' 123456\n'));

// WHAT IS REFUSED: each is a 400, so a sheet says so, and none of them is a code.
const base = `secret=${OTP.base32Encode(SEEDS.SHA1)}`;
is('refused: hotp, a short secret, 5 digits, a 0 s period, MD5, a non-otpauth scheme',
   [400, 400, 400, 400, 400, 400],
   [err(() => OTP.parseOtpauth(`otpauth://hotp/x?${base}&counter=1`)), err(() => OTP.parseOtpauth('otpauth://totp/x?secret=MZXW6YTB')),
    err(() => OTP.parseOtpauth(`otpauth://totp/x?${base}&digits=5`)), err(() => OTP.parseOtpauth(`otpauth://totp/x?${base}&period=0`)),
    err(() => OTP.parseOtpauth(`otpauth://totp/x?${base}&algorithm=MD5`)), err(() => OTP.parseOtpauth(`https://portal.example.com/?${base}`))]);
is('a bare seed is at least 16 base32 letters (80 bits)', [400, null], [err(() => OTP.seedOf('MZXW6YTBOI')), err(() => OTP.seedOf('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'))]);

console.log(rows.join('\n'));
