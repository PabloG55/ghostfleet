// lib/screen/mac-start.js — starts the Mac's screen helper as its own program to macOS, whoever
// started this. Run by lib/ghost-screen.mjs (macCommand) and by nothing else:
//
//   /usr/bin/osascript -l JavaScript lib/screen/mac-start.js <app>/Contents/MacOS/ghost-screen --serve
//
// WHY THE HELPER CANNOT DO IT ALONE. macOS judges a program by the one "responsible" for it, so the
// helper starts itself again disclaiming its parent (disclaimSelf in GhostScreenMac.swift), but only
// when macOS names another program as responsible. Once the program that began the chain has ended,
// macOS answers "itself" to that question and goes on judging the helper by the one that ended. A
// ghost lives in a tmux server that fleet-serve started, and a deploy restarts fleet-serve: from then
// on every helper under that server took itself for its own program, skipped the step, and was
// refused Accessibility and Screen Recording with both switches on. Measured, three starts each: none
// refused with the starter alive, three with it gone, none with it gone when started from here.
//
// SO THE START DISCLAIMS, ALWAYS, and asks macOS nothing first. osascript is on every Mac and its
// JavaScript can call posix_spawn. POSIX_SPAWN_SETEXEC turns this very process into the helper: the
// same pid, the same three pipes, and nothing left in between that anyone could talk to.
//
// IT LENDS NOTHING. The grants are the helper's, by its signature, and any program of this user's can
// already start it. Its path is an argument and must be the helper's own, so this is no way to start
// anything else, and naming that path here is what makes the guard refuse a ghost that runs this file
// (lib/ghost-guard.mjs SCREEN_HELPER_MARK: the words after a script's name are not read, the script is).
const HELPER = '/Contents/MacOS/ghost-screen';
const SETEXEC = 0x40;

function run(argv) {
  if (!String(argv[0] || '').endsWith(HELPER)) throw new Error(`this starts Ghostfleet Screen only (${HELPER} in its app)`);
  // Pointers go across as whole numbers: JavaScript for Automation has no way to build a char**.
  const PTR = 'unsigned long long';
  const c = (name, ret, args) => { ObjC.bindFunction(name, [ret, args]); };
  c('malloc', PTR, [PTR]); c('strdup', PTR, ['char *']); c('memset', PTR, [PTR, 'int', PTR]);
  const room = (n) => Number($.malloc(n));
  const put = (at, v) => { for (let i = 0, n = Number(v); i < 8; i++, n = Math.floor(n / 256)) $.memset(at + i, n % 256, 1); };
  const list = (words) => {
    const p = room(8 * (words.length + 1));
    words.forEach((w, i) => put(p + 8 * i, $.strdup(w)));
    put(p + 8 * words.length, 0);
    return p;
  };
  const args = list(argv);
  try {
    const env = ObjC.deepUnwrap($.NSProcessInfo.processInfo.environment);
    c('posix_spawnattr_init', 'int', [PTR]); c('posix_spawnattr_setflags', 'int', [PTR, 'short']);
    c('responsibility_spawnattrs_setdisclaim', 'int', [PTR, 'int']);
    c('posix_spawn', 'int', [PTR, 'char *', PTR, PTR, PTR, PTR]);
    const attr = room(8), pid = room(8);
    put(attr, 0);
    $.posix_spawnattr_init(attr);
    $.posix_spawnattr_setflags(attr, SETEXEC);
    $.responsibility_spawnattrs_setdisclaim(attr, 1);
    $.posix_spawn(pid, argv[0], 0, attr, args, list(Object.keys(env).map(k => `${k}=${env[k]}`)));
  } catch (e) { /* a macOS without one of those calls: below */ }
  // Only reached when it could not be done: the helper as it was always started, which then disclaims
  // for itself when it can.
  c('execv', 'int', ['char *', PTR]);
  $.execv(argv[0], args);
  throw new Error('Ghostfleet Screen could not be started');
}
