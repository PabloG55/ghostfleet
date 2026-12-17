#!/usr/bin/env node
// npx entry point: `npx ghostfleet` runs THIS (the npm package's "ghostfleet" bin),
// not bin/ghostfleet (the actual control plane — that one assumes the runtime is
// already staged, which is exactly what hasn't happened yet on a first install).
//
// install.sh stays the single source of truth for the install logic (staging,
// symlinks, hook/MCP wiring) — this is a thin shim so `npx ghostfleet` reaches it
// without requiring a manual git clone first. After install.sh finishes, the real
// `ghostfleet` command is on $PATH (~/.local/bin), independent of npm/npx.
//
// Two first words are not install.sh's: `install` and `uninstall` are the company install
// of Ghosts on a Linux VM (ee/install/, docs/ghosts-team.md). Everything else, no argument
// included, goes to install.sh exactly as before.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const installSh = path.join(repoRoot, 'install.sh');
const argv = process.argv.slice(2);

if (argv[0] === 'install' || argv[0] === 'uninstall') {
  const cli = path.join(repoRoot, 'ee', 'install', 'cli.mjs');
  if (!fs.existsSync(cli)) {
    console.error(`ghostfleet ${argv[0]}: this build of ghostfleet-cli has no company installer (ee/install/ is not in it).`);
    console.error('`npx ghostfleet-cli` with no argument is the one-person install.');
    process.exit(2);
  }
  const { main } = await import(pathToFileURL(cli).href);
  process.exit(await main(argv));
}

// The reader's own working directory, NOT the package's. install.sh finds itself from its
// own path, and the one thing it reads the cwd for is the closing re-run line: with
// cwd = the package dir it decided the reader was standing next to an install.sh, and told
// them to run `./install.sh --verbose` from a directory that has none.
// NPM'S GUESS IS NOT THE READER'S EDITOR. npm puts EDITOR into every child it runs: the
// reader's EDITOR, else their VISUAL, else `vi` (measured, npm 11: `npm exec -c env` with
// neither set prints EDITOR=vi). install.sh offers Neovim only to somebody who named no
// editor, so under npx nobody was ever offered it, and a fresh Linux image (which has no vi)
// was told "vi (your editor, which ^N opens) is not installed". `vi` with no VISUAL is what
// npm writes when the reader set nothing, so it is dropped here; a reader who did choose vi
// is asked about Neovim once and can say no.
const env = { ...process.env };
if (env.npm_command && env.EDITOR === 'vi' && !env.VISUAL) delete env.EDITOR;
const res = spawnSync('bash', [installSh, ...argv], {
  stdio: 'inherit',
  env,
});

if (res.error) {
  console.error(`ghostfleet: failed to run install.sh — ${res.error.message}`);
  process.exit(1);
}
process.exit(res.status ?? 1);
