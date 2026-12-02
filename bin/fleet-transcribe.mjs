#!/usr/bin/env node
// fleet-transcribe — the words in an audio file, by whisper.cpp on this machine.
//
//   fleet-transcribe <file> [--lang auto|<code>] [--threads <n>] [--prompt <words>]
//
// It is lib/transcribe.mjs on the command line: the same function the Telegram daemon runs on a
// voice note and the phone and the desk run on what they hear, so a script, a transcribe-cmd or
// a person at a terminal gets exactly what they would. A long recording is cut at its pauses into
// chunks a window long, silence is skipped (Silero VAD, when `fleet-jarvis voice --install` has
// fetched it), each chunk finds its own language, and a phrase repeated past anything said on
// purpose is cut back to one copy and marked, with roughly when — so a transcript that loses
// words says so instead of ending in "y eso es" thirteen times.
//
// Reads what ffmpeg reads (Telegram's Ogg/Opus, an MP4 video note, MP3…) and a 16 kHz mono WAV
// without it. Nothing leaves the machine. Prints the words; what it had to do without (no VAD
// model, no ffmpeg) goes to stderr. Exits 1 when it heard nothing it could print, 3 when there is
// no whisper.cpp to hear with.
//
// As the Telegram transcriber, for an owner who set another one and wants this back:
//   fleet-telegram config transcribe-cmd ''                      (it is the default)
//   fleet-telegram config transcribe-cmd 'fleet-transcribe "$1"'  (the same, said out loud)
import * as J from '../lib/jarvis.mjs';
import * as T from '../lib/transcribe.mjs';

const argv = process.argv.slice(2);
const say = (s) => process.stderr.write(`fleet-transcribe: ${s}\n`);
const die = (s, code = 1) => { say(s); process.exit(code); };
const flag = (k) => { const i = argv.indexOf(k); if (i < 0) return undefined; const v = argv[i + 1]; if (v === undefined) die(`${k} needs a value`, 2); argv.splice(i, 2); return v; };

if (argv.includes('-h') || argv.includes('--help')) {
  process.stdout.write(`usage: fleet-transcribe <audio file> [--lang auto|<code>] [--threads <n>] [--prompt <words>]\n`);
  process.exit(0);
}
const lang = flag('--lang') || 'auto';
const threads = flag('--threads');
const prompt = flag('--prompt') || '';
const file = argv[0];
if (!file || argv.length > 1) die('usage: fleet-transcribe <audio file> [--lang auto|<code>] [--threads <n>] [--prompt <words>]', 2);
if (threads !== undefined && !/^[1-9]\d*$/.test(threads)) die('--threads takes a whole number', 2);

const v = J.voiceStatus();
if (!v.ready) die(`${v.why}\n  ${v.how}`, 3);
const r = await T.transcribe({
  file, bin: v.bin, model: J.whisperModel(), vad: J.vadModel(), vadWhere: J.MODEL_DIR(),
  lang, threads: threads ? Number(threads) : J.whisperThreads(), prompt, log: say,
});
if (r.error) die(r.error);
if (!r.text) die('heard nothing in it');
process.stdout.write(`${r.text}\n`);
