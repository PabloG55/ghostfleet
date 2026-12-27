// ee/ghosts-team/test/rig/browse.mjs <url> <address to refuse...>: the browser of a ghost, driven by
// the ghost's own engine from inside a space. Under the ghostfleet Team License (ee/LICENSE).
// `key value` lines, and no judging: what opened, what the browser itself says of its sandbox
// (chrome://sandbox), whether a page's process shares the space's namespaces, and what was refused.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GhostBrowser } from '/opt/ghostfleet/lib/ghost-browser.mjs';
const [url, ...refuse] = process.argv.slice(2);
const dir = path.join(os.homedir(), 'ghosts', 'probe'); fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ slug: 'probe', created: 1 }));
const gb = new GhostBrowser({ dir, check: async () => ({ verdict: 'allow' }), fill: async () => ({ ok: false }), signins: async () => ({ signins: [] }), ports: [8787] });
const text = (r) => (r.content || []).map((c) => c.text || '').join(' ').replace(/\s+/g, ' ');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(), o = text(await gb.call('open', { url }));
console.log(`page ${/^Opened "/.test(o) ? 'open' : o.slice(0, 200)}`); console.log(`page_ms ${Date.now() - t0}`);
if (gb.b) {
  const { cdp } = gb.b, { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://sandbox' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
  let v = '';
  for (let i = 0; i < 25 && !/adequately/i.test(v); i++) { await wait(200); v = (await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, sessionId).catch(() => null))?.result?.value || ''; }
  console.log(`sandbox ${/You are adequately sandboxed/.test(v) ? 'on' : /NOT adequately/.test(v) ? 'off' : 'unknown'}`);
  await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  const ps = fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)).filter((p) => { try { return /--type=renderer/.test(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8')); } catch { return false; } });
  const own = (k) => { try { return fs.readlinkSync(`/proc/${ps[0]}/ns/${k}`) !== fs.readlinkSync(`/proc/self/ns/${k}`); } catch { return false; } };
  console.log(`page_process ${['user', 'pid', 'net'].every(own) ? 'apart' : 'shared'}`);
}
for (const a of refuse) { const r = text(await gb.call('open', { url: a })); console.log(`refuse ${a} ${/never may|nothing was loaded/.test(r) ? 'refused' : r.slice(0, 120)}`); }
await gb.call('done', {}).catch(() => {});
process.exit(0);
