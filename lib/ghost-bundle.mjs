// lib/ghost-bundle.mjs: a ghost, as one person shares a COPY of it with a teammate.
//
// Ghosts for companies (ee/team) gives each person a space of their own, and a ghost made in one
// may be shared with somebody else as a copy: the same job, skills and rules, running in the
// other person's space. What crosses is this bundle and nothing else: the maker's space writes it
// (lib/ghosts.mjs shareOut), the Team server holds it as an offer, and the teammate's space makes
// the ghost from it on accept (shareIn). It is checked by checkBundle() at BOTH ends, the same
// function, because the end that reads it cannot assume the end that wrote it was this code.
//
// WHAT IT CARRIES, an allowlist: the name, colour, the line of what it does and its role; the
// text files of each skill; its routines; its Ask-first rules that are on; and its allows of the
// three kinds a ghost hands on (http, program, tool), exactly as they are. Anything else the
// ghost has, never: its conversations, its notes (CLAUDE.md outside the role, HEARTBEAT.md), the
// files in its folder, its secrets and connected accounts, its audit, whether it is the
// principal, its switches. Not by filtering them out: the bundle is built field by field, and a
// field that is not named here does not exist in it.
//
// A SKILL IS TEXT. Every file in a skill's folder goes, or the share is refused and the maker is
// told which file and why. Refused: a link (to anywhere: a link that points inside the folder
// today is a path into somebody's space the day it is changed); anything that is not a plain
// file or folder; a path that is not a plain relative name; a file that is not UTF-8 text; one
// over the size; and one that looks like it holds a key or a token, in any of the shapes the
// fleet already redacts (lib/know.mjs SECRET_SHAPES). A skill that taught itself an API by
// writing the key into its notes would otherwise hand the key to the teammate.
//
// THE SIZE. 32 KB a file and 128 KB in all, at most 64 files. A skill is instructions, and the
// screen reads the first 16 KB of a SKILL.md (lib/ghosts.mjs skillsOf), so a file twice that is
// already a long one. The whole bundle crosses as JSON, which at most doubles text (a quote or a
// backslash becomes two characters; a control byte is refused, so nothing becomes six), so 128 KB
// of files plus a 2 KB role and six 4 KB prompts is under the 1 MB a space's gate reads in one
// request, with room to spare; and the Team server, which keeps every open offer in one file and
// caps how many one person has open, is never asked to hold more than that times the cap.
import fs from 'node:fs';
import path from 'node:path';
import { SECRET_SHAPES } from './know.mjs';
import * as G from './ghost-guard.mjs';
import * as M from './ghosts-model.mjs';

export const VERSION = 1;
export const CAPS = { file: 32 * 1024, total: 128 * 1024, files: 64, depth: 4, skills: 24 };
// A skill's folder, as lib/ghosts.mjs lists them; and each part of a path inside one. A part
// starts with a letter or a digit, so `.`, `..` and dot-files (`.env`) are never one.
export const SKILL_DIR_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PART_OK = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
// Text: UTF-8 with no control character but a tab, a line feed, a carriage return or a form feed.
const CONTROL = /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/;
// Who shared it: a Team server's user id (ee/ghosts-team/provisioner/spec.mjs ID_RE).
export const PERSON_OK = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

const KB = (n) => `${Math.round(n / 1024)} KB`;
// A refusal says which file and why, in both languages the screens speak; `file` and `why` go
// back with it, so the maker's screen can name the file rather than parse the sentence.
function refuse(why, file, en, es, status = 422) {
  return Object.assign(new Error(en), { status, json: { why, ...(file ? { file } : {}), text_es: es } });
}
const LINES = {
  link: (f) => [`${f} is a link. A shared skill holds only its own files: replace the link with the file, or take it out`,
                `${f} es un enlace. Una habilidad compartida solo lleva sus propios archivos: cambia el enlace por el archivo o quítalo`],
  kind: (f) => [`${f} is not a file or a folder`, `${f} no es un archivo ni una carpeta`],
  path: (f) => [`${f} is not a plain path inside its skill's folder`, `${f} no es una ruta simple dentro de la carpeta de su habilidad`],
  deep: (f) => [`${f} is more than ${CAPS.depth} folders deep`, `${f} está a más de ${CAPS.depth} carpetas de profundidad`],
  size: (f) => [`${f} is larger than ${KB(CAPS.file)}, the most one shared file may be`, `${f} pesa más de ${KB(CAPS.file)}, lo máximo para un archivo compartido`],
  total: () => [`the skills come to more than ${KB(CAPS.total)}, the most a shared ghost carries`, `las habilidades suman más de ${KB(CAPS.total)}, lo máximo que lleva un ghost compartido`],
  files: () => [`the skills hold more than ${CAPS.files} files, the most a shared ghost carries`, `las habilidades tienen más de ${CAPS.files} archivos, lo máximo que lleva un ghost compartido`],
  binary: (f) => [`${f} is not text. A shared skill carries text files only`, `${f} no es texto. Una habilidad compartida solo lleva archivos de texto`],
  secret: (f, k) => [`${f} looks like it holds a key or a token (${k}). Take it out of the skill and share again`,
                     `${f} parece contener una clave o un token (${k}). Quítalo de la habilidad y vuelve a compartir`],
};
const refused = (why, file, ...a) => { const [en, es] = LINES[why](file, ...a); return refuse(why, file, en, es); };
const bad = (en, es) => refuse('shape', null, en, es, 400);

// The first shape of a secret the text holds, by its kind, or null. The shapes are global
// expressions, so each is tried as a fresh one: a shared lastIndex would skip the next file's start.
// A shape with a function beside it matches MORE than a secret, and the function decides: the
// callback shape is every URL, and only one carrying `code=` or `state=` is scrubbed. Testing the
// expression alone refused a skill for naming the plain https address of the API it teaches.
export function secretIn(text) {
  for (const [kind, re, keep] of SECRET_SHAPES) {
    for (const m of String(text).matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) {
      if (typeof keep !== 'function' || keep(...m, m.index, m.input) !== m[0]) return kind;
    }
  }
  return null;
}
// Bytes, as text, or why not.
function textOf(buf, file) {
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { throw refused('binary', file); }
  if (CONTROL.test(s)) throw refused('binary', file);
  return s;
}

// A skill's name and its one line, from its SKILL.md's frontmatter: lib/ghosts.mjs reads skills
// with this too, so the offer names a skill exactly as the copy's Edit will.
export function frontmatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  const lines = m ? m[1].split(/\r?\n/) : [];
  return (key) => {
    const i = lines.findIndex(l => new RegExp(`^${key}\\s*:`).test(l));
    if (i < 0) return '';
    let v = lines[i].replace(new RegExp(`^${key}\\s*:\\s*`), '').trim();
    if (/^[>|][-+]?$/.test(v)) v = lines.slice(i + 1).filter((l, k, all) => all.slice(0, k + 1).every(x => /^\s+\S|^\s*$/.test(x))).join(' ');
    return v.replace(/^(["'])(.*)\1$/, '$2').trim();
  };
}
const skillOf = (dir, text) => { const f = frontmatter(text.slice(0, 16384)); return { title: M.skillTitle(f('name') || dir), line: M.skillLine(f('description')) }; };

// ── the maker's end: a ghost's skills folder, read ─────────────────────────────────────────────
// Every folder in `root` that holds a SKILL.md is a skill (as lib/ghosts.mjs skillsOf lists them);
// anything else directly in `root` is not one and is not shared. Inside a skill, EVERY entry is
// read or refused, so nothing in a shared skill's folder is left behind silently either.
export function readSkills(root) {
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  let total = 0, count = 0;
  for (const e of ents.sort((x, y) => x.name.localeCompare(y.name))) {
    const top = path.join(root, e.name);
    if (!SKILL_DIR_OK.test(e.name)) continue;
    const st = fs.lstatSync(top);
    if (st.isSymbolicLink()) {
      // A link where a skill would be: refused only when it would have been listed as one.
      let target = null; try { target = fs.statSync(path.join(top, 'SKILL.md')); } catch {}
      if (target) throw refused('link', e.name);
      continue;
    }
    if (!st.isDirectory() || !fs.existsSync(path.join(top, 'SKILL.md'))) continue;
    const files = [];
    const walk = (dir, rel, depth) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
        const name = rel ? `${rel}/${f.name}` : f.name, shown = `${e.name}/${name}`, at = path.join(dir, f.name);
        const s = fs.lstatSync(at);
        if (s.isSymbolicLink()) throw refused('link', shown);
        if (!PART_OK.test(f.name)) throw refused('path', shown);
        if (s.isDirectory()) {
          if (depth + 1 >= CAPS.depth) throw refused('deep', shown);
          walk(at, name, depth + 1);
          continue;
        }
        if (!s.isFile()) throw refused('kind', shown);
        if (s.size > CAPS.file) throw refused('size', shown);
        if ((count += 1) > CAPS.files) throw refused('files');
        if ((total += s.size) > CAPS.total) throw refused('total');
        files.push({ path: name, text: textOf(fs.readFileSync(at), shown) });
      }
    };
    walk(top, '', 0);
    out.push({ dir: e.name, files });
    if (out.length > CAPS.skills) throw bad(`more than ${CAPS.skills} skills`, `más de ${CAPS.skills} habilidades`);
  }
  return out;
}

// ── both ends: the check ───────────────────────────────────────────────────────────────────────
// What comes back is a NEW object holding only what is named here, normalized; an unknown field
// anywhere in what was given is gone. Throws a refusal with {why, file} for a file, 400 for a
// bundle that is not one at all.
const str = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
export function checkBundle(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== VERSION) throw bad('that is not a shared ghost this version reads', 'eso no es un ghost compartido que esta versión pueda leer');
  const g = raw.ghost && typeof raw.ghost === 'object' ? raw.ghost : {};
  const name = str(g.name, M.LIMITS.name).replace(/\s+/g, ' ');
  if (!name || !M.slugOf(name)) throw bad('a shared ghost needs a name with a letter in it', 'un ghost compartido necesita un nombre con alguna letra');
  const ghost = { name, color: M.GHOST_COLORS.includes(g.color) ? g.color : 'teal',
                  about: str(g.about, M.LIMITS.about).replace(/\s+/g, ' '), role: str(g.role, M.LIMITS.role) };

  const list = Array.isArray(raw.skills) ? raw.skills : [];
  if (list.length > CAPS.skills) throw bad(`more than ${CAPS.skills} skills`, `más de ${CAPS.skills} habilidades`);
  const skills = [], seen = new Set();
  let total = 0, count = 0;
  for (const s of list) {
    const dir = typeof s?.dir === 'string' ? s.dir : '';
    if (!SKILL_DIR_OK.test(dir) || seen.has(dir)) throw refused('path', String(dir).slice(0, 80) || '(a skill with no name)');
    seen.add(dir);
    const files = [], paths = new Set();
    for (const f of Array.isArray(s.files) ? s.files : []) {
      const p = typeof f?.path === 'string' ? f.path : '';
      const shown = `${dir}/${p.slice(0, 120)}`;
      const parts = p.split('/');
      // A plain relative name: no leading slash, no backslash, no empty part, no `.` or `..`, and
      // every part one a folder on any of the systems a space runs on may hold.
      if (!p || p.includes('\\') || parts.some(x => !PART_OK.test(x)) || paths.has(p)) throw refused('path', shown);
      if (parts.length > CAPS.depth) throw refused('deep', shown);
      if (typeof f.text !== 'string') throw refused('binary', shown);
      const size = Buffer.byteLength(f.text);
      if (size > CAPS.file) throw refused('size', shown);
      if ((count += 1) > CAPS.files) throw refused('files');
      if ((total += size) > CAPS.total) throw refused('total');
      if (CONTROL.test(f.text) || f.text.includes('�')) throw refused('binary', shown);
      const k = secretIn(f.text);
      if (k) throw refused('secret', shown, k);
      paths.add(p);
      files.push({ path: p, text: f.text });
    }
    // A folder whose parent is a file in the same skill cannot be written: `a` and `a/b` both files.
    for (const p of paths) for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) if (paths.has(p.slice(0, i))) throw refused('path', `${dir}/${p}`);
    const main = files.find(f => f.path === 'SKILL.md');
    if (!main) throw refused('path', `${dir}/SKILL.md`);
    skills.push({ dir, ...skillOf(dir, main.text), files });
  }

  // The role and the routines' prompts are text a person wrote and the teammate will read, so
  // they are held to the same rule as a skill's files.
  for (const [where, text] of [['role', ghost.role], ['about', ghost.about]]) {
    const k = secretIn(text);
    if (k) throw refused('secret', where, k);
  }
  const routines = [];
  for (const [i, r] of (Array.isArray(raw.routines) ? raw.routines : []).entries()) {
    if (routines.length >= M.LIMITS.routines) break;
    let n;
    try { n = M.normalizeRoutine(r); } catch (e) { throw bad(`routine ${i + 1}: ${e.message}`, `rutina ${i + 1}: ${e.message}`); }
    const k = secretIn(n.prompt);
    if (k) throw refused('secret', `routine ${i + 1}`, k);
    routines.push({ ...n.trigger.mode === 'days' ? { mode: 'days', days: n.trigger.days } : { mode: 'once', date: n.trigger.date },
                    at: n.trigger.at, prompt: n.prompt, ...(n.about ? { about: n.about } : {}) });
  }

  // Rules and allows go through the guard's own reading of .ghost.json, so a shape the guard
  // would drop is dropped here too, and nothing the guard does not enforce can be carried.
  const ID = /^[a-f0-9]{6,16}$/;
  const parsed = G.guardOf({
    rules: (Array.isArray(raw.rules) ? raw.rules : []).filter(r => r && ID.test(String(r.id)))
      .map(r => ({ id: r.id, words: r.words, state: 'on', rule: r.rule })),
    allows: (Array.isArray(raw.allows) ? raw.allows : []).filter(x => x && ['http', 'program', 'tool'].includes(x.kind))
      .map(({ id, kind, method, host, path: p, program, tool, label }) => ({ id, kind, method, host, path: p, program, tool, label })),
  });
  const rules = parsed.rules.map(r => ({ id: r.id, words: r.words, rule: r.rule }));
  // The name the maker's screen gave an allow (the skill that uses it) comes along; it is a label,
  // and the guard keeps one only beside a `from`, which a bundle never carries.
  const labelOf = new Map((Array.isArray(raw.allows) ? raw.allows : []).map(x => [x?.id, typeof x?.label === 'string' ? x.label.trim().slice(0, 60) : '']));
  const allows = parsed.allows.map(({ at, from, copied, label, ...x }) => ({ ...x, ...(labelOf.get(x.id) ? { label: labelOf.get(x.id) } : {}) }));
  const ids = [...rules, ...allows].map(x => x.id);
  if (new Set(ids).size !== ids.length) throw bad('two rules in a shared ghost have the same id', 'dos reglas del ghost compartido tienen el mismo id');
  for (const r of rules) { const k = secretIn(r.words); if (k) throw refused('secret', 'a rule', k); }
  return { v: VERSION, ghost, skills, routines, rules, allows };
}

// What an offer shows the teammate: everything that comes, by name, and no file's text.
export function summaryOf(b) {
  return {
    ghost: b.ghost,
    skills: b.skills.map(s => ({ dir: s.dir, title: s.title, line: s.line, files: s.files.length })),
    routines: b.routines.map(r => ({ trigger: M.routineTrigger(r), about: r.about || '', prompt: r.prompt.slice(0, 200) })),
    rules: b.rules.map(r => ({ id: r.id, words: r.words, says: G.ruleWords(r.rule) })),
    allows: b.allows,
  };
}
