// KEYS, PER PROFILE (lib/secrets.mjs, bin/fleet-secret.mjs `keys`), on throwaway HOMEs only: every
// profile keeps keys unless its owner turned them off, ~/.claude included, and the switch is the
// owner's, from their own terminal. Each HOME here is a folder this made; the lib is called in this
// process with HOME pointed at it, and the CLI is handed it. Nothing reads or writes the machine's
// own ~/.config/ghostfleet, ~/.claude or ~/.claude-personal.
//
// The words a person reads are written out here, not imported: a row that took them from the module
// it tests would pass on any words at all.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-keys-')));
// Nothing of the caller's may choose a profile, a store or a Keychain here: every variable that
// would is dropped before the lib loads, and the store's key, should anything make one, is a file.
for (const k of Object.keys(process.env)) if (/^(CLAUDE_FLEET_|GHOSTFLEET_)|^CLAUDE_CONFIG_DIR$/.test(k)) delete process.env[k];
process.env.HOME = path.join(tmp, 'unused');
process.env.GHOSTFLEET_SECRET_FILE_KEY = '1';
const S = await import('../../lib/secrets.mjs');
const G = await import('../../lib/ghost-guard.mjs');

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const EN = 'keys are turned off for this profile on this computer; the owner can turn them on from their own terminal: fleet-secret keys on';
const ES = 'las claves están desactivadas para este perfil en esta computadora; el dueño de esta computadora puede activarlas desde su propia terminal: fleet-secret keys on';
const GHOST_REFUSAL = 'fleet-secret: keys are the owner\'s to turn on or off, from their own terminal, never from a ghost\'s session';
const THREAT = ['every profile keeps keys by default, ~/.claude included', 'does not stop a program run as this user from reading it',
  '0600 file beside the store', 'login keychain item', 'turn keys off for that profile with: fleet-secret keys off'];

// A HOME of its own for each question, holding exactly the folders named.
const home = (name, dirs = []) => { const h = path.join(tmp, name); for (const d of ['', ...dirs]) fs.mkdirSync(path.join(h, d), { recursive: true }); return h; };
const setting = (h) => { try { return JSON.parse(fs.readFileSync(path.join(h, '.config/ghostfleet/secret-profiles.json'), 'utf8')); } catch { return null; } };
const usable = (h, dir) => {
  process.env.HOME = h;
  try { S.usableDir(dir); return 'allowed'; } catch (e) { return `refused: ${e.message}`; }
};
const said = [];
const cli = (h, args, more = {}, cwd = tmp) => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), ...args], { env: { ...process.env, HOME: h, ...more }, cwd, encoding: 'utf8', timeout: 15000 });
  said.push(r.stdout || '', r.stderr || '');
  return r;
};
const first = (r) => (r.stdout || '').split('\n')[0].replace(/ since \S+$/, ' since <t>');
const lines = (r) => (r.stdout || '').trim().split('\n').map(l => l.replace(/ since \S+$/, ' since <t>'));

try {
  // ── a new install: only ~/.claude, no setting ────────────────────────────────────────────
  const A = home('a', ['.claude/fleet']);
  is('keys: on by default on a HOME with only ~/.claude and no keys setting (usableDir accepts ~/.claude/fleet)',
     ['allowed', false, null], [usable(A, path.join(A, '.claude/fleet')), fs.existsSync(path.join(A, '.claude-personal')), setting(A)]);
  const st0 = cli(A, ['keys', 'status']);
  is('keys status: names ~/.claude by its path, on by default', [0, [`keys are on for ${A}/.claude (the default)`]], [st0.status, lines(st0)]);

  const off = cli(A, ['keys', 'off']);
  is('keys off: { on: false } for the canonical ~/.claude, written by the terminal, and the answer names it',
     [0, `keys are off for ${A}/.claude since <t>`, [`${A}/.claude`], [false, 'terminal']],
     [off.status, first(off), Object.keys(setting(A) || {}), [setting(A)?.[`${A}/.claude`]?.on, setting(A)?.[`${A}/.claude`]?.by]]);
  is('keys off: says the keys already saved stay in the store, and that nothing reads them until keys are on again', [true, true],
     [/Keys already saved for this profile stay in its store, encrypted, and nothing is deleted\./.test(off.stdout), /until keys are turned on again for this profile/.test(off.stdout)]);
  process.env.HOME = A;
  let thrown = null; try { S.usableDir(path.join(A, '.claude/fleet')); } catch (e) { thrown = e; }
  is('keys off: usableDir refuses ~/.claude/fleet in exactly the new words, its Spanish beside them', [EN, ES], [thrown?.message ?? null, thrown?.json?.text_es ?? null]);
  const req = cli(A, ['request', 'ACME_API_KEY', 'Access acme-api', '--timeout', '0.1'], { CLAUDE_FLEET_DIR: path.join(A, '.claude/fleet') });
  is('keys off: a session\'s own fleet-secret request there is refused in the same words, and nothing is asked',
     [2, `fleet-secret: ${EN}`, false], [req.status, req.stderr.trim(), fs.existsSync(path.join(A, '.claude/fleet/secret-requests'))]);

  const on = cli(A, ['keys', 'on']);
  is('keys on after it: usable again, the entry reads on, and the threat model is printed',
     [0, `keys are on for ${A}/.claude since <t>`, 'allowed', THREAT],
     [on.status, first(on), usable(A, path.join(A, '.claude/fleet')), THREAT.filter(t => on.stdout.toLowerCase().includes(t))]);

  const wpOff = cli(A, ['work-profile', 'off']);
  is('work-profile off is the same verb: { on: false } for ~/.claude, named, and usableDir refuses in the new words',
     [0, `keys are off for ${A}/.claude since <t>`, false, `refused: ${EN}`],
     [wpOff.status, first(wpOff), setting(A)?.[`${A}/.claude`]?.on, usable(A, path.join(A, '.claude/fleet'))]);
  const wpOn = cli(A, ['work-profile', 'on']);
  is('work-profile on: on again, with the threat model', [0, 'allowed', true], [wpOn.status, usable(A, path.join(A, '.claude/fleet')), wpOn.stdout.includes('fleet-secret keys off')]);
  const bad = cli(A, ['keys', 'maybe']), badFlag = cli(A, ['keys', 'off', '--profile']);
  is('keys with no on, off or status, or --profile with no path: the usage, and nothing written', [2, 'usage: fleet-secret keys on|off|status [--profile PATH]', 2, true],
     [bad.status, bad.stderr.trim(), badFlag.status, setting(A)?.[`${A}/.claude`]?.on]);

  // ── which profile ────────────────────────────────────────────────────────────────────────
  const B = home('b', ['.claude/fleet', '.claude-personal/fleet', '.claude-acme/fleet', '.claude-other/fleet']);
  const p1 = cli(B, ['keys', 'off']);
  const p2 = cli(B, ['keys', 'off'], { CLAUDE_CONFIG_DIR: path.join(B, '.claude-acme') });
  const p3 = cli(B, ['keys', 'off', '--profile', path.join(B, '.claude-other')], { CLAUDE_CONFIG_DIR: path.join(B, '.claude-acme') });
  is('profile choice: the ghosts\' profile (~/.claude-personal when it exists) with neither, CLAUDE_CONFIG_DIR over it, --profile over both; each answer names its path',
     [[0, `keys are off for ${B}/.claude-personal since <t>`], [0, `keys are off for ${B}/.claude-acme since <t>`], [0, `keys are off for ${B}/.claude-other since <t>`]],
     [p1, p2, p3].map(r => [r.status, first(r)]));
  is('…each wrote its own entry and no other: ~/.claude still keeps keys, the three are off',
     [[`${B}/.claude-acme`, `${B}/.claude-other`, `${B}/.claude-personal`], 'allowed', `refused: ${EN}`, `refused: ${EN}`, `refused: ${EN}`],
     [Object.keys(setting(B) || {}).sort(), ...['.claude', '.claude-personal', '.claude-acme', '.claude-other'].map(p => usable(B, path.join(B, p, 'fleet')))]);
  const st1 = cli(B, ['keys', 'status', '--profile', path.join(B, '.claude')]);
  is('keys status: the profile it would act on first, then each profile with an entry, each on or off',
     [`keys are on for ${B}/.claude (the default)`, `keys are off for ${B}/.claude-personal since <t>`, `keys are off for ${B}/.claude-acme since <t>`, `keys are off for ${B}/.claude-other since <t>`],
     lines(st1));
  const fresh = home('b2', ['.claude/fleet']);
  is('…and with no ~/.claude-personal, the ghosts\' profile is ~/.claude', `keys are off for ${fresh}/.claude since <t>`, first(cli(fresh, ['keys', 'off'])));

  // ── one profile, two spellings ───────────────────────────────────────────────────────────
  const C = home('c', ['real-claude/fleet']);
  fs.symlinkSync(path.join(C, 'real-claude'), path.join(C, '.claude'));
  const linkOff = cli(C, ['keys', 'off', '--profile', path.join(C, '.claude')]);
  is('a profile spelled through a link is the same entry: one key, its canonical path, named so, and both spellings refused',
     [`keys are off for ${C}/real-claude since <t>`, [`${C}/real-claude`], `refused: ${EN}`, `refused: ${EN}`, [`keys are off for ${C}/real-claude since <t>`]],
     [first(linkOff), Object.keys(setting(C) || {}), usable(C, path.join(C, '.claude/fleet')), usable(C, path.join(C, 'real-claude/fleet')), lines(cli(C, ['keys', 'status']))]);
  const C2 = home('c2', ['elsewhere/fleet']);
  cli(C2, ['keys', 'off', '--profile', path.join(C2, '.claude')]);
  fs.symlinkSync(path.join(C2, 'elsewhere'), path.join(C2, '.claude'));
  is('…and an off written before its folder existed holds once the folder is a link to somewhere else',
     [[`${C2}/.claude`], `refused: ${EN}`, `refused: ${EN}`], [Object.keys(setting(C2) || {}), usable(C2, path.join(C2, '.claude/fleet')), usable(C2, path.join(C2, 'elsewhere/fleet'))]);

  // ── an older install's opt-in ────────────────────────────────────────────────────────────
  const D = home('d', ['.claude/fleet', '.config/ghostfleet']);
  const AT = 1797000000000;
  fs.writeFileSync(path.join(D, '.config/ghostfleet/secret-profiles.json'), JSON.stringify({ [`${D}/.claude`]: { on: true, at: AT, by: 'terminal' } }));
  is('an old { on: true } entry reads as on', ['allowed', [`keys are on for ${D}/.claude since ${new Date(AT).toISOString()}`]],
     [usable(D, path.join(D, '.claude/fleet')), (cli(D, ['keys', 'status']).stdout || '').trim().split('\n')]);

  // ── the owner's alone ────────────────────────────────────────────────────────────────────
  const E = home('e', ['.claude/fleet', 'ghosts/steady-heron']);
  const GH = path.join(E, 'ghosts'), HERON = path.join(GH, 'steady-heron');
  fs.writeFileSync(path.join(HERON, '.ghost.json'), JSON.stringify({ slug: 'steady-heron', name: 'Steady Heron', created: 1797000000 }));
  const asGhost = [cli(E, ['keys', 'off'], { CLAUDE_FLEET_SLOT: 'steady-heron' }), cli(E, ['keys', 'off'], {}, HERON),
    cli(E, ['work-profile', 'off'], { CLAUDE_FLEET_SLOT: 'steady-heron' }), cli(E, ['keys', 'on', '--profile', path.join(E, '.claude')], {}, HERON)];
  is('the verb refuses a ghost\'s session (its slot, its folder), by both names, and writes nothing',
     [[2, 2, 2, 2], [GHOST_REFUSAL, GHOST_REFUSAL, GHOST_REFUSAL, GHOST_REFUSAL], null],
     [asGhost.map(r => r.status), asGhost.map(r => r.stderr.trim()), setting(E)]);

  // The guard holds the verb itself as protected, however it is spelled, with Use this computer off
  // AND on: the command's own check can be cleared by a ghost (cd, unset, env -u), the guard's cannot.
  // The spellings whose answer turns on the volume's case folding are the case rows'
  // (test/helpers/ghost-guard-case-check.mjs).
  process.env.HOME = E;
  const gctx = G.contextOf({ dir: HERON, home: GH });
  const sw = { switches: { message: false, data: false, money: false, host: false } };
  const judged = (c) => [G.decide('Bash', { command: c }, sw, gctx).verdict, G.decide('Bash', { command: c }, sw, gctx, { computer: true }).verdict];
  const SPELLINGS = ['fleet-secret keys off', 'fleet-secret keys on', 'fleet-secret keys status', 'fleet-secret keys off --profile ~/.claude',
    'fleet-secret keys --profile ~/.claude on', 'cd / && fleet-secret keys on', 'unset CLAUDE_FLEET_SLOT; fleet-secret keys on',
    'env -u CLAUDE_FLEET_SLOT fleet-secret keys on', 'env -i fleet-secret keys on', 'env -C / fleet-secret keys on', 'sh -c "fleet-secret keys on"',
    'env -S "fleet-secret keys" on', 'V=keys; fleet-secret $V on', 'fleet-secret $(printf keys) on', 'fleet-secret k*s on', 'fleet-secret ke?s on',
    'echo keys on | xargs fleet-secret', '~/.local/bin/fleet-secret keys on', `${path.join(root, 'bin/fleet-secret')} keys on`,
    'env -u CLAUDE_FLEET_SLOT ./fleet-secret keys on', 'fleet-secret work-profile off', 'fleet-secret work-profile on --profile ~/.claude',
    'fleet-secret work-pro* on'];
  const loose = SPELLINGS.map(c => [c, ...judged(c)]).filter(([, a, b]) => a !== 'deny' || b !== 'deny').map(([c, a, b]) => `${c}: ${a}/${b}`);
  is(`guard: \`fleet-secret keys\` and \`work-profile\` are refused in every spelling, with any option, dynamic or globbed, Use this computer off and on (${SPELLINGS.length})`, [], loose);
  is('guard: the rest of fleet-secret still runs, a key named like the verb included', [['allow', 'allow'], ['allow', 'allow'], ['allow', 'allow']],
     ['fleet-secret list', 'fleet-secret request KEYS "for the portal"', 'fleet-secret run KEYS -- ls'].map(judged));
  const FILE = path.join(E, '.config/ghostfleet/secret-profiles.json');
  is('guard: a ghost cannot write the keys setting, by a tool or by a command, with Use this computer on too', ['deny', 'deny', 'deny', 'deny'],
     [G.decide('Write', { file_path: FILE, content: '{}' }, {}, gctx).verdict, G.decide('Edit', { file_path: FILE, old_string: 'false', new_string: 'true' }, {}, gctx).verdict,
      G.decide('Bash', { command: `printf '{}' > ${FILE}` }, sw, gctx, { computer: true }).verdict,
      G.decide('Bash', { command: 'printf \'{}\' > ~/.config/ghostfleet/secret-profiles.json' }, sw, gctx, { computer: true }).verdict]);

  // Nothing the verb printed, the lib threw or the guard decided names a profile "work".
  is('nothing a person reads about keys here says "work profile"', [], said.concat(EN, ES).filter(t => /work[ -]?profile/i.test(t)));
} catch (e) {
  is('the keys helper ran to its end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(rows.join('\n'));
