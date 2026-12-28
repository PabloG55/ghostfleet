// ee/ghosts-team/space/screen.mjs: Claude Code's own sign-in screen, for a person whose browser is all
// they have. Under the ghostfleet Team License (ee/LICENSE).
//
// Connect Claude (login.mjs) does the one common way, a subscription. Whoever pays another way (the
// Console, a cloud's own Claude) signs in on a menu that is Claude Code's and changes with it, so this
// shows that menu as it is and passes on what the person presses.
//
//   open()         `claude /login` in a private tmux pane; opened again, it is the same one
//   read()         { state: 'open' | 'closed', lines, cursor, link }
//   type({ text }) or type({ key })   one line of text, or one key of KEYS
//   close()
//
// WHAT IT IS NOT: a terminal. One program runs in it, and when that ends the pane is gone. A person can
// have a ghost run anything in this same space, so this is no wall; it is a small thing to offer a page.
// WHAT IS TYPED CAN BE A KEY. It is held only while it is typed, is in no log and in no error (a tmux
// call that fails says so by its status, never by the command line), and what the screen shows goes to
// the page that asked and is kept nowhere. Ten minutes with nobody looking, and it closes.
// `link` is an address on the screen only when it is one of Anthropic's sign-in pages (login.mjs); a
// page must show `lines` as text and make no other address in them a link.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { signInAddress } from './login.mjs';
import { signinFolder } from './claude-first-run.mjs';

export const COLS = 100, ROWS = 32;
export const KEYS = { enter: 'Enter', esc: 'Escape', up: 'Up', down: 'Down', left: 'Left', right: 'Right', tab: 'Tab', backspace: 'BSpace', clear: 'C-u' };
const SESSION = '_screen';

export function createScreen({ home, env = process.env, tmux = 'tmux', claude = 'claude', socket = 'ghost-screen', idleMs = 10 * 60000 } = {}) {
  const run = (args) => new Promise((resolve) => execFile(tmux, ['-u', '-L', socket, '-f', '/dev/null', ...args],
    { env: { ...env, HOME: home }, cwd: home, timeout: 15000, maxBuffer: 1 << 20 }, (err, out) => resolve({ ok: !err, out: String(out || '') })));
  const target = `=${SESSION}:`;
  let idle = null;
  const seen = () => { clearTimeout(idle); idle = setTimeout(() => { void run(['kill-server']); }, idleMs); idle.unref(); };
  const refuse = (why) => Object.assign(new Error(why), { status: 400, why });

  async function read() {
    const at = await run(['display-message', '-p', '-t', target, '#{cursor_x}\t#{cursor_y}']);
    const cap = at.ok ? await run(['capture-pane', '-p', '-t', target]) : at;
    if (!cap.ok) return { state: 'closed' };
    seen();
    const [x, y] = at.out.trim().split('\t').map(Number);
    const link = signInAddress(cap.out)?.url;
    return { state: 'open', cols: COLS, lines: cap.out.replace(/\n+$/, '').split('\n'), cursor: { x, y }, ...(link ? { link } : {}) };
  }
  return {
    read,
    async open() {
      if (!(await run(['has-session', '-t', `=${SESSION}`])).ok) {
        const folder = signinFolder(home);
        try { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); } catch { return { state: 'closed' }; }
        // The allocator setting claude-here gives every other claude: 35-40 MB less, out of the space's 2 GB.
        const r = await run(['new-session', '-d', '-s', SESSION, '-e', 'MIMALLOC_PURGE_DELAY=0', '-c', folder, '-x', String(COLS), '-y', String(ROWS), '--', claude, '/login']);
        if (!r.ok) return { state: 'closed' };
      }
      return read();
    },
    async type(b = {}) {
      const text = typeof b?.text === 'string' ? b.text : null, key = typeof b?.key === 'string' ? b.key : null;
      if ((text === null) === (key === null)) throw refuse('text-or-key');
      if (key !== null && !Object.hasOwn(KEYS, key)) throw refuse('no-such-key');
      // A line break inside a text would be an Enter nobody pressed.
      if (text !== null && (!text || text.length > 4096 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))) throw refuse('text');
      const r = await run(['send-keys', '-t', target, ...(key !== null ? [KEYS[key]] : ['-l', '--', text])]);
      if (!r.ok) return { state: 'closed' };
      await new Promise((s) => setTimeout(s, 150));
      return read();
    },
    async close() { clearTimeout(idle); await run(['kill-server']); return { state: 'closed' }; },
  };
}
