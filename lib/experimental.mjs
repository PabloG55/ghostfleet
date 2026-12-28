// lib/experimental.mjs — the fleet's EXPERIMENTAL features, and the one switch each has.
//
// A feature here is off on a new install and can be turned on and off again:
//
//     fleet-experimental list | enable <name> | disable <name>
//     the settings page (`,` on the Projects screen), its Experimental section
//
// ONE ENTRY PER FEATURE, and a third feature is one more entry below — never a copy of the
// switch. Each entry says only what is particular to it: where its switch file lives, how
// to tell an install that has ALREADY USED it, and (optionally) what turning it on or off
// has to do besides flipping the file. Everything else — the file format, the default, the
// writing-down — is the same rule for all of them and lives once, here.
//
// THE RULE. The switch is a file holding `on` or `off`. With no file yet the answer is
// derived, not defaulted: an install that has already used the feature is ON, so making a
// feature experimental changes nothing for somebody who uses it; anywhere else it is OFF.
// settle() writes that answer down the first time anything asks deliberately (install.sh,
// fleet-experimental, the feature's own command), so from then on the file IS the answer
// and evidence of use that appears later does not quietly switch a feature on.
//
// Node builtins only: the MCP server and the phone's daemon import this through
// lib/jarvis.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { inSpace } from './space.mjs';

const home = () => os.homedir();
// CLAUDE_FLEET_EXPERIMENTAL_DIR moves the switch files (and nothing else), so a scratch run —
// the suite above all — never writes the owner's own ~/.config/ghostfleet. Jarvis's switch
// lives beside Jarvis's marker instead, and moves with CLAUDE_FLEET_JARVIS_DIR, because the
// shell readers that gate on it look for it there.
export const cfgDir = () => process.env.CLAUDE_FLEET_EXPERIMENTAL_DIR || path.join(home(), '.config', 'ghostfleet');
export const jarvisDir = () => process.env.CLAUDE_FLEET_JARVIS_DIR || path.join(home(), '.config', 'ghostfleet');
const fleetDir = () => process.env.CLAUDE_FLEET_DIR || path.join(home(), '.claude', 'fleet');

export const TAG = 'experimental';

export const FEATURES = [
  { name: 'jarvis', what: 'Jarvis — one session above every fleet, typed or talked to (docs/jarvis.md); talking to a session does not need it',
    file: () => path.join(jarvisDir(), 'jarvis.enabled'),
    // Never derived: off on every install until somebody turns it on and says which profile it
    // serves. A marker left by a Jarvis from before profiles is not that.
    used: () => false,
    // Asked before the switch is written: on needs a profile, and only its own command takes one.
    ready: (on) => (on && !/^scope=./m.test((() => { try { return fs.readFileSync(path.join(jarvisDir(), 'jarvis'), 'utf8'); } catch { return ''; } })())
      ? 'Jarvis serves one profile, so say which: fleet-jarvis enable --profile <profile>' : ''),
    // Turning Jarvis off stops its session and keeps its conversation; on resumes it.
    apply: async (on) => (await import('../bin/fleet-jarvis.mjs')).applySwitch(on) },
  { name: 'shots', what: 'fleet-shots — a flow recorded as video plus requests, for a human to approve',
    file: () => path.join(cfgDir(), 'shots.enabled'),
    used: () => fs.existsSync(path.join(fleetDir(), 'shots')) },
  // Never "already used" on an install that predates it: no profile can hold an accounts.json
  // before this feature wrote one, so it is off until somebody turns it on.
  { name: 'accounts', what: 'several Claude logins per profile, moved between at a usage limit (fleet-accounts)',
    file: () => path.join(cfgDir(), 'accounts.enabled'),
    used: () => fs.existsSync(path.join(fleetDir(), 'accounts.json')),
    // Never in a person's space on a Team server: the sign-in there is the person's own, written by
    // Claude Code alone, and a saved copy of it would be one more place on somebody else's machine.
    ready: (on) => (on && inSpace() ? 'a space holds one Claude sign-in, the person\'s own, and keeps no copy of it: this stays off here' : ''),
    // Off releases the workers it parked when every login had run out: nothing else would,
    // since the governor only ever releases parks of its own.
    apply: async (on) => { if (!on) (await import('./accounts.mjs')).releaseParked(); } },
  // New, so nobody has used it: nothing on disk can show otherwise, and it is off until somebody
  // turns it on. The mod reads this same file (mods/ghostfleet/hooks/register.js, PEEK) at a
  // session's start and at every turn's end, so turning it off reaches a running session too.
  { name: 'peek', what: "a pasted [Image #N] previewed on hover in Claude Code, while the prompt is written and after it is sent",
    file: () => path.join(cfgDir(), 'peek.enabled'),
    used: () => false },
  // The memory's third layer (docs/MEMORY.md): a small model reads a finished turn for the
  // decisions in it. OFF until turned on, because it sends a turn's text to the model vendor;
  // and even on, never for a project or profile whose memory setting is private or exclude.
  // The mod reads this file at every turn's end (register.js, KNOW), so off reaches a running
  // session at once.
  { name: 'know-infer', what: "the fleet's memory reads each finished turn with a small model for decisions and why (never a private project)",
    file: () => path.join(cfgDir(), 'know-infer.enabled'),
    used: () => false },
  // The lead's briefing (lib/know-brief.mjs). New, so nobody has used it. The hook reads this same
  // file at every SessionStart and PreCompact, so off reaches a running fleet at once. install.sh
  // wires PreCompact for everyone: the hook leaves at once when this is off.
  { name: 'know-brief', what: "a project's lead starts, resumes and comes back from /compact knowing the owner's rules, the decisions that hold and what waits on the owner",
    file: () => path.join(cfgDir(), 'know-brief.enabled'),
    used: () => false },
  // The look before a lead asks the owner (lib/know-who.mjs): at the lead's Stop and before its
  // AskUserQuestion, the fleet's memory is searched for what it is about to ask, and the turn or the
  // question is held once when it holds something. New, so nobody has used it. Both hooks read this
  // file on every call, so off reaches a running fleet at once.
  { name: 'know-lookfirst', what: "a lead about to ask the owner something, or tell him something waits on him, is shown first what the fleet's memory holds on it, and which project to ask",
    file: () => path.join(cfgDir(), 'know-lookfirst.enabled'),
    used: () => false },
  // The warm model (lib/know-warm.mjs): the recall and the look-first also find rows by MEANING,
  // by asking one process per machine and user that keeps the embedding model loaded (~800 MB
  // resident) and leaves after 30 idle minutes. New, so nobody has used it. The hooks read this
  // file on every call, and the warm process at every tick of its clock, so off stops both at once.
  { name: 'know-warm', what: "the recall and the look-first also find the fleet's memory by meaning, from a model kept loaded while you work (~800 MB, gone after 30 idle minutes)",
    file: () => path.join(cfgDir(), 'know-warm.enabled'),
    used: () => false },
  // New, so nobody has used it: its file only exists once somebody saved an automation, which
  // needs the switch on. Off it runs nothing and watches nothing (lib/automations.mjs).
  { name: 'automations', what: 'a trigger and steps fleet-serve runs on its own — on a schedule or when a session changes (docs/automations.md)',
    file: () => path.join(cfgDir(), 'automations.enabled'),
    used: () => fs.existsSync(path.join(process.env.CLAUDE_FLEET_AUTOMATIONS_DIR || path.join(home(), '.config', 'ghostfleet', 'automations'), 'automations.json')) },
];
export const feature = (name) => FEATURES.find(f => f.name === name) || null;
export const howToEnable = (name) => `fleet-experimental enable ${name}`;
export const disabledWhy = (name, label = name) => `${label} is experimental and disabled — enable with: ${howToEnable(name)}`;

const need = (name) => { const f = feature(name); if (!f) throw new Error(`no experimental feature called '${name}' (have: ${FEATURES.map(x => x.name).join(', ')})`); return f; };
const readSetting = (f) => { try { return fs.readFileSync(f.file(), 'utf8').trim(); } catch { return ''; } };

export function enabled(name) {
  const f = need(name);
  const v = readSetting(f);
  if (v === 'on') return !(f.ready && f.ready(true));   // on, and still missing what it cannot run without: off
  if (v === 'off') return false;
  return !!f.used();
}
export function set(name, on) {
  const f = need(name);
  const file = f.file();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, on ? 'on\n' : 'off\n');
  fs.renameSync(tmp, file);
}
// What the switch now says, and whether this call is the one that wrote it down.
export function settle(name) {
  const f = need(name);
  const v = readSetting(f);
  if (v === 'on' || v === 'off') return { on: v === 'on', wrote: false };
  const on = enabled(name);
  try { set(name, on); } catch { return { on, wrote: false }; }
  return { on, wrote: true };
}
export const list = () => FEATURES.map(f => ({ name: f.name, what: f.what, on: enabled(f.name), file: f.file() }));
