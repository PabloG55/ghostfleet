// lib/pane-capture.mjs — every pane one refresh of the grid reads, captured in one tmux call.
//
// Each reader of a card's status (busy, blocked, limit, interrupted, signed out) used to run its own
// `capture-pane`: four processes a session. With 40 sessions that was 640 ms of every 1200 ms tick,
// and no key is read during a tick. A tmux process costs about 4 ms and the capture inside it almost
// nothing, so what is saved is the processes: one call carries every session's captures, and the
// readers share what it returns.
//
// TWO FORMS OF EACH PANE, because neither can be worked out from the other. The status patterns are
// tested per line of the screen as drawn. The sign-in reader needs `-J`, a row tmux wrapped joined
// back to the one before it with the spaces at the break kept: without them "Please run /login"
// broken after "run" reads "Please run/login" and is missed. `-J` does not say where it joined, and
// the plain form does not say which rows were wrapped or what was trimmed from them. Both are taken
// in the same instant, so two readers can no longer see two different screens either.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { accountPaneLease } from './account-logins.mjs';

// HOW MUCH ONE CALL MAY CARRY, inside both limits measured: tmux 3.7b refuses more than 1000
// arguments, 3.4 refuses about 16000 bytes of them, and each says only "command too long". A session
// takes 19 arguments here.
const MAX_SESSIONS = 40, MAX_BYTES = 12000;

// -> Map(name -> { plain, joined }), each exactly what a `capture-pane` of its own prints. A session
// that is not in it could not be read: it is gone, or its sign-in is being submitted, and then
// nothing may read its pane (accountPaneLease).
export function capturePanes(sock, names, dir) {
  const shots = new Map(), held = [], todo = [];
  try {
    for (const name of names) {
      try { held.push(accountPaneLease(dir, sock, name)); todo.push(name); } catch {}
    }
    while (todo.length) if (!captureSome(sock, todo, shots)) break;
  } finally {
    for (const release of held) { try { release(); } catch {} }
  }
  return shots;
}

// The joined form alone, for the sign-ins' look, which runs in a server and must not hold it: `run(sock,
// args)` resolves to { err, out }. -> Map(name -> text), a session that could not be read not in it.
export async function captureJoined(sock, names, dir, run) {
  const shots = new Map(), held = [], todo = [];
  try {
    for (const name of names) {
      try { held.push(accountPaneLease(dir, sock, name)); todo.push(name); } catch {}
    }
    while (todo.length) {
      const call = request(todo, [['-J']]), { err, out } = await run(sock, call.args);
      if (err && typeof err.code !== 'number') break;
      take(call, out, todo, err, (name, [joined]) => shots.set(name, joined));
    }
  } finally {
    for (const release of held) { try { release(); } catch {} }
  }
  return shots;
}

// One call: takes what it read off the front of `todo`. False when tmux is not answering at all.
function captureSome(sock, todo, shots) {
  const call = request(todo, [[], ['-J']]);
  let text = '', failed = null;
  try {
    // 1 MB, node's default, is a few dozen large panes.
    text = execFileSync('tmux', ['-u', '-L', sock, ...call.args],
      { encoding: 'utf8', timeout: 5000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) { failed = e; text = String(e.stdout || ''); }
  if (failed?.code === 'ETIMEDOUT') return false;
  take(call, text, todo, failed, (name, [plain, joined]) => shots.set(name, { plain, joined }));
  return true;
}

// The arguments of one call for as many of `todo` as it may carry, each session in every one of `forms`.
function request(todo, forms) {
  // The line between two captures. Random, and new for each call, so no pane can be showing it.
  const mark = crypto.randomBytes(12).toString('hex');
  const batch = [], args = [];
  let bytes = 0;
  for (const name of todo) {
    const pane = ['-t', `=${name}:`, ';', 'display-message', '-p', mark, ';'];
    const more = forms.flatMap(form => ['capture-pane', '-p', ...form, ...pane]);
    const size = more.reduce((n, a) => n + Buffer.byteLength(a) + 1, 0);
    if (batch.length && (batch.length >= MAX_SESSIONS || bytes + size > MAX_BYTES)) break;
    batch.push(name); args.push(...more); bytes += size;
  }
  return { mark, batch, args: args.slice(0, -1), forms: forms.length };
}
function take({ mark, batch, forms }, text, todo, failed, keep) {
  const parts = text.split(`\n${mark}\n`);
  const whole = Math.floor((parts.length - 1) / forms);
  for (let i = 0; i < whole && i < batch.length; i++) keep(batch[i], parts.slice(forms * i, forms * (i + 1)).map(p => p + '\n'));
  // tmux stops at the first command that fails. That is a session that went away since it was
  // listed: it is skipped, and the ones behind it are asked again.
  todo.splice(0, failed ? whole + 1 : batch.length);
}
