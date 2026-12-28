// A computer that asks to join with no invite: node stranger.mjs <package> <relay url> <key file> → its id, or the refusal.
import fs from 'node:fs'; import crypto from 'node:crypto'; import path from 'node:path';
const [pkg, url, file] = process.argv.slice(2), { signIn } = await import(path.join(pkg, 'lib/relay/machine.mjs'));
if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
try { const r = await signIn({ url, kind: process.argv[5] || 'signup', machine: process.argv[6], linkKey: crypto.createPrivateKey(fs.readFileSync(file)) }); console.log(r.machine); r.ws.terminate(); process.exit(0); }
catch (e) { console.log(`refused: ${e.reason || e.message}`); process.exit(1); }
