#!/usr/bin/env node
// fleet-connect — the registry behind "connected apps" (docs/CONNECT.md).
//
// An app may sign in only if it is registered HERE, on the machine whose sessions it will talk
// to: the redirect it is sent back to is matched exactly, and the scope it is given — the MCP
// tools it may call, the folders it may read, its skills — is this machine's config. A token is
// shown once, to the app, at sign-in; nothing here prints one, and the store keeps only its hash.
import * as C from '../lib/connect-auth.mjs';

const usage = `fleet-connect client add <id> --name <display> --redirect <uri> [--setup <uri>]
                           [--mcp <tool glob>…] [--deny <tool glob>…] [--read <abs path>…] [--skill <name>…]
fleet-connect client list
fleet-connect client remove <id>          (also signs out every app holding one of its tokens)
fleet-connect tokens                      (client, session, last use — never a token)
fleet-connect revoke <token id>

A redirect is matched exactly. A --read path is stored resolved (realpath) and must exist.
The store is ${C.connectDir()}.`;

const die = (msg, code = 2) => { process.stderr.write(`fleet-connect: ${C.redact(String(msg))}\n`); process.exit(code); };

// --flag v [v…] or --flag=v, repeatable; a value runs until the next --flag.
function options(args, known) {
  const out = Object.fromEntries(known.map(k => [k, []]));
  const pos = [];
  let cur = null;
  for (const a of args) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(a);
    if (m) {
      if (!known.includes(m[1])) die(`unknown option --${m[1]}\n\n${usage}`);
      cur = m[1];
      if (m[2] !== undefined) { out[cur].push(m[2]); cur = null; }
      continue;
    }
    if (cur) out[cur].push(a); else pos.push(a);
  }
  return { out, pos };
}
const one = (o, k) => { if (o[k].length > 1) die(`--${k} takes one value`); return o[k][0] || ''; };
const ago = (iso) => {
  const t = Date.parse(iso || '');
  if (!t) return 'never';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 172800 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};
const table = (rows) => {
  if (!rows.length) return;
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length)));
  for (const r of rows) console.log(r.map((v, i) => String(v).padEnd(w[i])).join('  ').trimEnd());
};

const [cmd, sub, ...rest] = process.argv.slice(2);
try {
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { console.log(usage); process.exit(cmd ? 0 : 2); }
  if (cmd === 'client' && sub === 'add') {
    const { out, pos } = options(rest, ['name', 'redirect', 'setup', 'mcp', 'deny', 'read', 'skill']);
    if (pos.length !== 1) die(`client add takes one id\n\n${usage}`);
    const rec = C.addClient({ id: pos[0], name: one(out, 'name'), redirect: one(out, 'redirect'), setup: one(out, 'setup'),
                              scope: { tools: out.mcp, deny: out.deny, read: out.read, skills: out.skill } });
    console.log(`registered ${rec.id} (${rec.name}) → ${rec.redirect}`);
    const s = C.scopeSummary(rec.scope);
    console.log(`  may use: ${rec.scope.tools.join(' ') || '(no MCP tools)'}${rec.scope.deny.length ? `  · never: ${rec.scope.deny.join(' ')}` : ''}`);
    console.log(`  may read: ${rec.scope.read.join(' ') || '(nothing)'}${s.skills.length ? `  · skills: ${s.skills.join(' ')}` : ''}`);
    process.exit(0);
  }
  if (cmd === 'client' && sub === 'list') {
    const all = C.clients();
    if (!all.length) { console.log('no apps registered — fleet-connect client add <id> --name … --redirect …'); process.exit(0); }
    for (const c of all) {
      console.log(`${c.id}  ${c.name}`);
      console.log(`  redirect ${c.redirect}${c.setup ? `\n  setup    ${c.setup}` : ''}`);
      console.log(`  mcp      ${c.scope?.tools?.join(' ') || '-'}${c.scope?.deny?.length ? `\n  deny     ${c.scope.deny.join(' ')}` : ''}`);
      console.log(`  read     ${c.scope?.read?.join(' ') || '-'}${c.scope?.skills?.length ? `\n  skills   ${c.scope.skills.join(' ')}` : ''}`);
    }
    process.exit(0);
  }
  if (cmd === 'client' && sub === 'remove') {
    if (rest.length !== 1) die(`client remove takes one id\n\n${usage}`);
    const r = C.removeClient(rest[0]);
    if (!r.removed) die(`no app '${rest[0]}' is registered`, 1);
    console.log(`removed ${rest[0]}${r.tokens ? ` and revoked its ${r.tokens} token${r.tokens === 1 ? '' : 's'}` : ''}`);
    process.exit(0);
  }
  if (cmd === 'tokens' && sub === undefined) {
    const all = C.listTokens();
    if (!all.length) { console.log('no app holds a token'); process.exit(0); }
    table([['ID', 'CLIENT', 'SESSION', 'PROFILE', 'LAST USE', 'CREATED', ''],
      ...all.map(t => [t.id, t.client, `${t.agent.sock}/${t.agent.session}`, t.agent.profile || '-', ago(t.last_used), ago(t.created), t.expired ? 'expired (90 days unused)' : ''])]);
    process.exit(0);
  }
  if (cmd === 'revoke') {
    if (!sub || rest.length) die(`revoke takes one token id (fleet-connect tokens lists them)\n\n${usage}`);
    if (!C.revokeToken(sub)) die(`no token '${sub}'`, 1);
    console.log(`revoked ${sub} — the app is signed out on its next request`);
    process.exit(0);
  }
  die(`unknown command\n\n${usage}`);
} catch (e) { die(e.message); }
