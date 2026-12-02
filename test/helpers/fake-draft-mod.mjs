#!/usr/bin/env node
// test/helpers/fake-draft-mod.mjs <fleet dir> <session id> <box file> <order log> [<sock> <slot>]
//
// The ghostfleet mod's half of the spool, played by a process of its own for the suite's draft
// rows: its pid is the mod's — written to .ready and .drafts, and named by the session's record
// — and the prompt box is a FILE, so a row can put words in it and read them back as bytes.
// It answers what mods/ghostfleet/hooks/register.js answers (THE DRAFT): a read hands back the
// box as it is; a fill writes only into an EMPTY box and answers with the box read back; and a
// prompt handed over (<id>.json) is submitted without touching the box, as $.prompt.submit is.
// Every one appends a line to the order log, so a row can ask which reached the box FIRST —
// the question a send that pastes into a woken session turns on.
//   Given a socket and slot it also keeps the session's status record the way the mod does
// (hooks/shape.js withState): merged into whatever the record holds, `source: "mod"`, its own
// pid and a heartbeat refreshed every second, and the pane it runs in. So a row that kills its
// pane kills the mod with it, and the record goes on naming a dead pid until the next one —
// started by the woken agent — writes its own, which is the order a real wake has.
//   What is under test here is the relay and the shell around it: the mod's own reads and
// fills of a real box are register.test.ts's, and a real claude's is the live proof.
import fs from 'node:fs';
import path from 'node:path';

const [dir, sid, boxFile, orderLog, sock, slot] = process.argv.slice(2);
if (!dir || !sid || !boxFile || !orderLog) {
  process.stderr.write('usage: fake-draft-mod.mjs <fleet dir> <session id> <box file> <order log>\n');
  process.exit(2);
}
const spool = path.join(dir, `${sid}.handoff`);
fs.mkdirSync(spool, { recursive: true });
const note = s => fs.appendFileSync(orderLog, `${s}\n`);
const box = () => { try { return fs.readFileSync(boxFile, 'utf8'); } catch { return ''; } };
const answer = (name, obj) => {
  const tmp = path.join(spool, `.${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, path.join(spool, name));
};
const take = f => { try { const t = fs.readFileSync(f, 'utf8'); fs.rmSync(f, { force: true }); return t; } catch { return null; } };

fs.writeFileSync(path.join(spool, '.ready'), `${process.pid}\n`);
fs.writeFileSync(path.join(spool, '.drafts'), `${process.pid}\n`);

// The pane as the mod names it, `%N@<server pid>`: lib/mod-target.mjs holds a record to the
// server being addressed by that suffix.
const server = String(process.env.TMUX || '').split(',')[1] || '';
const pane = process.env.TMUX_PANE && server ? `${process.env.TMUX_PANE}@${server}` : undefined;
function heartbeat() {
  if (!sock || !slot) return;
  const f = path.join(dir, `${sid}.json`);
  let rec = {};
  try { rec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  const now = Date.now();
  rec = { ...rec, session_id: sid, sock, slot, status: 'ready', state: 'ready', source: 'mod',
          ...(pane ? { pane } : {}), mod: { v: '0.1.0', pid: process.pid, hb: now, at: now } };
  const tmp = path.join(dir, `.${sid}.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(rec));
  fs.renameSync(tmp, f);
}
heartbeat();
setInterval(heartbeat, 1000);

function tick() {
  let names = [];
  try { names = fs.readdirSync(spool).sort(); } catch { return; }
  for (const n of names) {
    if (n.startsWith('.')) continue;
    const f = path.join(spool, n);
    if (n.endsWith('.draftq')) {
      if (take(f) === null) continue;
      const t = box();
      answer(n.replace(/\.draftq$/, '.draft'), { text: t, cursor: t.length });
      note(`read ${JSON.stringify(t)}`);
    } else if (n.endsWith('.fillq')) {
      const raw = take(f);
      if (raw === null) continue;
      let req = null;
      try { req = JSON.parse(raw); } catch {}
      const id = n.replace(/\.fillq$/, '');
      const before = box();
      if (!req || typeof req.text !== 'string') { answer(`${id}.filled`, { isFilled: false, why: 'unreadable request' }); continue; }
      if (before !== '') {
        answer(`${id}.filled`, { isFilled: false, text: before, cursor: before.length, why: 'the prompt box already holds something else' });
        note('fill refused');
        continue;
      }
      fs.writeFileSync(boxFile, req.text);
      const back = box();
      answer(`${id}.filled`, { isFilled: back === req.text, text: back, cursor: req.cursor });
      note(`fill ${JSON.stringify(back)}`);
    } else if (n.endsWith('.json')) {
      const id = n.replace(/\.json$/, '');
      try { fs.renameSync(f, path.join(spool, `${id}.taken`)); } catch { continue; }
      let e = {};
      try { e = JSON.parse(fs.readFileSync(path.join(spool, `${id}.taken`), 'utf8')); } catch {}
      note(`submit ${JSON.stringify(e.text || '')}`);
      fs.rmSync(path.join(spool, `${id}.taken`), { force: true });
      answer(`${id}.done`, { id, turnId: `t-${Date.now()}` });
    }
  }
}
setInterval(tick, 50);
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => process.exit(0));
