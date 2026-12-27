// A computer on the relay, made of the package's own client (lib/relay/machine.mjs), for the rig's
// upgrade: it joined the pilot at the old name, and it signs that name into every sign-in.
//   node machine.mjs <package> join <relay url> <join code>   enrols, and keeps its key and its id
//   node machine.mjs <package> auth <relay url>               signs in; prints the id, or the refusal
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const [pkg, verb, url, code] = process.argv.slice(2), KEEP = '/root/machine.json';
const { signIn } = await import(path.join(pkg, 'lib/relay/machine.mjs'));
const { parseJoinCode } = await import(path.join(pkg, 'lib/relay/join-code.mjs'));
try {
  let r;
  if (verb === 'join') {
    const linkKey = crypto.generateKeyPairSync('ed25519').privateKey;
    r = await signIn({ url, kind: 'join', invite: parseJoinCode(code).invite, linkKey });
    fs.writeFileSync(KEEP, JSON.stringify({ machine: r.machine, key: linkKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  } else {
    const k = JSON.parse(fs.readFileSync(KEEP, 'utf8'));
    r = await signIn({ url, machine: k.machine, linkKey: crypto.createPrivateKey(k.key) });
  }
  console.log(r.machine); r.ws.terminate(); process.exit(0);
} catch (e) { console.log(`refused: ${e.reason || e.message}`); process.exit(1); }
