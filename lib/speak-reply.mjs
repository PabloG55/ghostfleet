// lib/speak-reply.mjs — an answer spoken back, the one way every channel that hears does it.
//
// A voice note sent from Telegram gets a voice note back (bin/fleet-telegram.mjs), and one sent
// from a connected app gets a clip the app can play (lib/connect-audio.mjs). The owner asked for
// ONE voice across the two: the same setting, read by the same loader (lib/voice.mjs settings,
// the Telegram config's `speak_cmd`), the same words telling the agent its answer will be heard,
// and the same way of running the command with the same caps. Each of those lived in
// fleet-telegram alone; a second copy is how the app's voice would drift from Telegram's the
// first time either was changed.
//
// Node builtins only: this is on the import path of the daemons.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { settings } from './voice.mjs';

// What a turn whose answer will be heard is told, after the words it was sent.
export const HEARD = 'your answer will reach the owner as a voice note, so write it to be heard: conversational, in the language they spoke, no markdown';

// THE CAPS, Telegram's: a bot may upload 50 MB, and a speaker gets three minutes.
// GHOSTFLEET_TELEGRAM_SPEAK_TIMEOUT moves the time for both channels, so the suite can make a
// speaker that hangs time out in a second on either.
export const SPEAK_MAX_BYTES = 50 * 1024 * 1024;
export const speakSecs = () => Math.max(1, Number(process.env.GHOSTFLEET_TELEGRAM_SPEAK_TIMEOUT) || 180);
// The owner's speaker, or '' for none. Read on every answer, so `fleet-telegram config
// speak-cmd` takes effect on the next one without a restart of anything.
export const speakCmd = () => String(settings().speak_cmd || '');

// The owner's command, run as `/bin/sh -c <cmd> fleet-telegram-speak <out-file>` with the text
// on stdin, never in an argument. Spawned rather than execFile'd for three reasons. Nothing is
// piped from it, so a helper it leaves running cannot hold the caller open by holding a pipe.
// Its stdin errors are caught, because a command that exits without reading makes the write
// fail with EPIPE, and unhandled that takes the whole daemon down. And it is a process group, so
// a timeout or a stop ends a `say | ffmpeg` pipeline and not only the shell.
//   Resolves '' or why it failed: 'stopped' when `signal` aborted it, `timed out after Ns`, or the
// exit. Never the command's output, which may quote the answer.
export function runSpeak(cmd, out, text, { signal = null, secs = speakSecs() } = {}) {
  return new Promise((done) => {
    let why = '', killer = null, timer = null;
    const child = spawn('/bin/sh', ['-c', cmd, 'fleet-telegram-speak', out], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
    const kill = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
    const end = (reason) => { if (!why) why = reason; kill('SIGTERM'); killer = setTimeout(() => kill('SIGKILL'), 2000); };
    const onStop = () => end('stopped');
    const finish = (reason) => {
      clearTimeout(timer); clearTimeout(killer);
      signal?.removeEventListener?.('abort', onStop);
      child.stdin?.destroy();
      done(reason);
    };
    timer = setTimeout(() => end(`timed out after ${secs}s`), secs * 1000);
    if (signal?.aborted) onStop();
    else signal?.addEventListener?.('abort', onStop, { once: true });
    child.on('error', (e) => finish(why || `could not run: ${e.code || 'error'}`));
    child.on('exit', (code, sig) => finish(why || (code === 0 ? '' : `exit ${code ?? sig}`)));
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

// What the speaker wrote, judged: '' for an Ogg file under the cap, else why not, in the words
// the Telegram log has always used. `big` says the one failure that is the cap's.
export function oggProblem(out) {
  let size = 0;
  try { size = fs.statSync(out).size; } catch {}
  if (!size) return { why: 'it wrote no file' };
  if (size > SPEAK_MAX_BYTES) return { why: `it wrote ${Math.round(size / 1048576)} MB, over the 50 MB a bot may send`, big: true };
  const head = Buffer.alloc(4);
  try { const fd = fs.openSync(out, 'r'); try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); } } catch {}
  // Telegram turns anything else into a document, and a stray file in the chat is exactly what a
  // failure must not produce; an app is promised audio, and gets none rather than noise.
  if (head.toString('latin1') !== 'OggS') return { why: 'what it wrote is not an Ogg file' };
  return { why: '', size };
}

// Links need an openable text reply; reading their addresses aloud adds noise. Keep labels
// and sentence punctuation in the speech, and balanced parentheses within the extracted URL.
export function voiceParts(text) {
  const urls = [];
  const speech = String(text).replace(/\bhttps?:\/\/[^\s<>"`]+/gi, (match) => {
    let url = match.replace(/[.,!?;:]+$/, '');
    while (/[)\]}]$/.test(url)) {
      const close = url.at(-1), open = { ')': '(', ']': '[', '}': '{' }[close];
      if (url.split(close).length <= url.split(open).length) break;
      url = url.slice(0, -1).replace(/[.,!?;:]+$/, '');
    }
    urls.push(url);
    return match.slice(url.length);
  }).replace(/\[([^\]\n]+)\]\(\)/g, '$1').replace(/<>/g, '').trim();
  return { speech, links: [...new Set(urls)].join('\n') };
}
