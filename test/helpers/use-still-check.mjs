// THE WAIT ALWAYS ENDS BY ITSELF (web/ui/ui.jsx useStill), whatever drew the request, in a headless
// Chrome over the real hook on the real preact.
//
// WHAT IT IS FOR. The hook takes `ready` away while it draws and gives it back from a timer, which an
// effect starts once the draw is committed, and the two have to go together. A place can go and come
// back with nothing committed in between: preact draws a component again at once when it set a state
// while drawing. To an effect that compares places nothing changed, so no timer is started, and the
// answers stay dim for good, until somebody presses. No screen does that today, which is why
// asks-wait-check.mjs cannot see it: it asks what a finger does, on the screens as they are.
//   - one draw that asks for another place and then for the first again, before anything is committed;
//   - and the plain change, which must go on starting one.
// In each, nothing presses: the answers have to come back on their own.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir whose ui/ui.jsx is asked.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { launch, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));

const HARNESS = `
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { useStill } from ${JSON.stringify(path.join(WEB, 'ui/ui.jsx'))};

// What each draw is told to ask for, one after the other; then \`place\`.
const T = window.T = { place: 'A', next: [], passes: [] };

function Told() {
  const [, draw] = useState(0);
  T.draw = () => draw(n => n + 1);
  const place = T.next.length ? T.next.shift() : T.place;
  T.passes.push(place);
  const wait = useStill(place);
  if (T.next.length) draw(n => n + 1);
  return <p id="told" aria-disabled={wait.still ? undefined : 'true'}>{place}</p>;
}

T.go = {
  there: () => { T.next = ['B', 'A']; T.draw(); },
  left: () => { T.place = 'B'; T.draw(); setTimeout(() => T.draw(), 50); },
};
T.show = () => { T.place = 'A'; T.next = []; render(null, document.body); render(<Told />, document.body); };
`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'use-still-'));
let srv = null, b = null;
try {
  const entry = path.join(tmp, 'harness.jsx'), site = path.join(tmp, 'site');
  fs.writeFileSync(entry, HARNESS);
  await build({ configFile: false, root: ROOT, logLevel: 'error', resolve: { dedupe: ['preact'] }, esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
    build: { outDir: site, emptyOutDir: true, minify: false, lib: { entry, formats: ['es'], fileName: () => 'harness.js' }, rollupOptions: { output: { assetFileNames: '[name][extname]' } } } });
  fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><html lang="en"><meta charset="utf-8"><title>useStill</title><body><script type="module" src="./harness.js"></script></body></html>');
  srv = await serveDir(site);
  b = await wholeApp(launch({ width: 390, height: 844, scale: 1, mobile: true }));
  await b.call('Page.navigate', { url: `${srv.base}/` });
  // `go` (T.go) runs in the page once the first wait of what is shown is over, and nothing else happens: how
  // long until the answers are ready again, and what the draws after it asked for.
  const after = (go) => b.evaluate(async (go) => {
    const pause = (ms) => new Promise(r => setTimeout(r, ms));
    const until = async (f, ms) => { for (const t0 = performance.now(); performance.now() - t0 < ms; await pause(10)) if (f()) return true; return false; };
    if (!await until(() => window.T, 8000)) return 'no harness';
    T.show();
    const live = () => { const n = document.getElementById('told'); return !!n && n.getAttribute('aria-disabled') !== 'true'; };
    if (!await until(live, 4000)) return 'never ready to begin with';
    await pause(1600);
    T.passes.length = 0;
    const t0 = performance.now();
    await T.go[go]();
    await until(() => T.passes.length > 1, 1000);
    const passes = T.passes.slice(0, 2), waited = !live(), back = await until(live, 5000), ms = Math.round(performance.now() - t0);
    return { passes, waited, back: !back ? 'still not ready 5 s later' : ms >= 690 && ms < 4000 ? 'by itself' : `after ${ms} ms` };
  }, go);
  is('one draw that asks for another place and then the first again: the answers wait, and are ready again by themselves',
    { passes: ['B', 'A'], waited: true, back: 'by itself' }, await after('there'));
  is('another place, drawn and left there: the same',
    { passes: ['B', 'B'], waited: true, back: 'by itself' }, await after('left'));
} finally {
  if (b) await b.close().catch(() => {});
  srv?.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.stdout.write(rows.join('\n') + '\n');
