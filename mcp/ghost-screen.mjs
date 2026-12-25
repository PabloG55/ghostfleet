#!/usr/bin/env node
// mcp/ghost-screen.mjs — USE THE SCREEN: the tools a ghost uses another app's window with, on a
// Windows PC or a Mac.
//
//   windows   the open windows                    focus   ready a window, without taking the front
//   look      a picture of one window, covered or not      tree    what a window holds, by name
//   click     a thing by its name, or at a point  type    text and keys into a field by its name
//   steps     several clicks and fields of one window in one call, each checked as its own
//   open      an address, in a window of the ghost's own in the owner's browser (a Mac)
//   watch     a window the owner has a step in: be woken when its page moves on
//   done      give the screen back
//
// One stdio MCP server per ghost session, wired by lib/ghosts.mjs into the ghost's own .mcp.json
// only while the owner has "Use the screen" on for it (and taken out when they turn it off).
//
// WHY A SERVER AND NOT A COMMAND. What keeps the person in charge lives in a process: the banner,
// the low-level hook that hears their Esc while the ghost has their mouse, and what the ghost
// remembers of a press it tried in the background and of the owner's Allow once for this request. A
// command that exits after each call would lose all of it between calls. The helper also takes
// seconds to start (Windows compiles it from source each time), which a server pays once; a Mac's is
// an app made once, which macOS has let read and press other apps' windows. And the
// guard sees a named tool call with its arguments, not a command line to take apart.
//
// Every call asks the server first (POST /api/ghosts/screen-check, as the guard hook asks
// guard-check): whether this ghost may use the screen at all, and whether this press must wait for
// the owner; and after a press it says there which way the press went, which is the audit's row of
// it. A server that does not answer is a no. The work itself is lib/ghost-screen.mjs's.
import fs from 'node:fs';
import http from 'node:http';
import { Helper, Screen, helperCommand, ghostName, SHOTS_DIR, BROWSER_KEPT, STEPS_MAX } from '../lib/ghost-screen.mjs';
import { Watcher, WATCH_INPUT, WATCH_WHAT } from '../lib/ghost-watch.mjs';
import { Opener } from '../lib/screen-open.mjs';
import { loadPeers, peersFile } from '../lib/peers.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const DIR = arg('--dir');
const SERVE = arg('--serve');
const WAIT_MS = 20000;

const WHERE = { type: 'string', description: 'Words from the title of the window to use.' };
const HANDLE = { type: 'integer', description: 'The window\'s handle, as the windows tool lists it: to say which one when windows share a title. Beside window, or instead of it.' };
const AGAIN = { type: 'boolean', description: 'Only when the last answer for this same press said nothing readable changed, and looking shows it did nothing: the next way is tried.' };
const TOOLS = [
  { name: 'windows', description: 'List the open windows on this computer\'s screen, with the one in front: each one\'s handle, program, size and place. When two share a title, pass the handle of the one you mean. A password manager\'s window is listed without its title, and no tool here looks inside one.', inputSchema: { type: 'object', properties: {} } },
  { name: 'focus', description: 'Make a window ready to work in without bringing it to the front, so the person keeps the window they are in. On Windows a minimized one is opened behind the others; on a Mac it is left minimized, since opening it would bring it forward.',
    inputSchema: { type: 'object', properties: { window: WHERE, handle: HANDLE } } },
  { name: 'look', description: 'A picture of one window, even one that is covered. Points in it are what click takes as x and y. The whole screen (no window) only while you have the person\'s mouse.',
    inputSchema: { type: 'object', properties: { window: WHERE, handle: HANDLE } } },
  { name: 'tree', description: 'What a window holds, by name and type (buttons, fields, lists), with each one\'s place in your last look.',
    inputSchema: { type: 'object', properties: { window: WHERE, handle: HANDLE, depth: { type: 'integer', description: 'How deep to read (default 12, and 40 on a Mac).' } } } },
  { name: 'click', description: 'Click one thing: by its name as tree shows it (best), by its automation id, or at x,y of your last look. It is done in the background, without the person\'s mouse, and the answer says which way it went; only when every way in the background was tried and failed is the owner asked for their mouse, and the words say which ways; a covered window is never a reason. In a web page, read it with tree first, and send a form by its own button. Ghostfleet reads what is there first, and asks the owner before a click that issues, sends, pays, deletes or voids, or on something with no name.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, automationId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, window: WHERE, handle: HANDLE,
      index: { type: 'integer', description: 'Which one, from 0, when several have that name.' }, button: { type: 'string', enum: ['left', 'right'] }, double: { type: 'boolean' }, nothingHappened: AGAIN } } },
  { name: 'type', description: 'Type text, then press keys, into a field by its name as tree shows it, or into what has the focus in a window. Done in the background like click. Keys are names like "tab", "enter", "f5"; one with Ctrl, Alt, Shift or Cmd ("ctrl+s", "cmd+s") needs the person\'s keyboard, which the owner is asked for, and on a Mac so does every key but Enter and Esc. In a web page, send a form by clicking its button, not with Enter.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } }, name: { type: 'string' }, automationId: { type: 'string' }, window: WHERE, handle: HANDLE,
      index: { type: 'integer', description: 'Which one, from 0, when several have that name.' }, replace: { type: 'boolean', description: 'Replace what the field holds instead of adding to it.' }, nothingHappened: AGAIN } } },
  { name: 'steps', description: `Several clicks and fields of one window in one call, in order: much faster than a call each. Use it whenever you already know the next ones, such as filling a form, pressing its button and reading what came. At most ${STEPS_MAX}. End it with tree or look to see the result: that one waits until the window has settled, and it can only be the last step (each click and field is read back by itself, so none is needed in between). Read the window with a tree of its own first, and name each thing as it is there. Every step is checked as a call of its own when its turn comes: the first that is held, refused, fails or is not plain stops the rest, and the answer says which ran and which did not.`,
    inputSchema: { type: 'object', properties: { window: WHERE, handle: HANDLE,
      steps: { type: 'array', minItems: 1, maxItems: STEPS_MAX, items: { type: 'object', properties: { do: { type: 'string', enum: ['click', 'type', 'tree', 'look'] }, name: { type: 'string', description: 'The thing to click or the field to type in, by its name.' }, automationId: { type: 'string' },
        index: { type: 'integer', description: 'Which one, from 0, when several have that name.' }, text: { type: 'string', description: 'For type.' }, keys: { type: 'array', items: { type: 'string' }, description: 'For type: pressed after the text, as in the type tool.' }, replace: { type: 'boolean', description: 'For type: replace what the field holds.' },
        button: { type: 'string', enum: ['left', 'right'] }, double: { type: 'boolean' }, depth: { type: 'integer', description: 'For tree.' } }, required: ['do'] } } }, required: ['steps'] } },
  // On a Mac only, so a ghost elsewhere is not offered a tool that would refuse it.
  ...(process.platform === 'darwin' ? [{ name: 'open', description: 'Open a web address in the owner\'s own Chrome or Brave, in a new window of yours, behind theirs. If you have a browser of your own (the ghost-browser tools), do the web there, and use this only when the person asks for theirs. The only way to go to an address in their browser: never type one in a browser\'s address bar, and never use a tab of a window the person has open. With more than one browser profile it answers with the list: ask the person once which one. The answer gives your window\'s handle.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The whole address, with https://.' }, browser: { type: 'string', enum: ['chrome', 'brave'] },
      profile: { type: 'string', description: 'The profile\'s name as the list gives it, once the person has said which.' } }, required: ['url'] } }] : []),
  { name: 'watch', description: `${WATCH_WHAT} It gives the screen back to the person too.`, inputSchema: { type: 'object', properties: { ...WATCH_INPUT, window: WHERE, handle: HANDLE }, required: ['reason'] } },
  { name: 'done', description: 'Give the screen back to the person when you have finished with it.', inputSchema: { type: 'object', properties: {} } },
];

function servePort() {
  try { const c = JSON.parse(fs.readFileSync(SERVE, 'utf8')); const p = Number(c.port || 8787); return Number.isInteger(p) && p > 0 ? p : null; }
  catch { return null; }
}
function post(port, route, body) {
  const data = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/ghosts/${route}`, timeout: WAIT_MS,
      headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, json: null }));
    req.end(data);
  });
}
const by = () => (process.env.CLAUDE_FLEET_SOCK && process.env.CLAUDE_FLEET_SLOT ? { sock: process.env.CLAUDE_FLEET_SOCK, slot: process.env.CLAUDE_FLEET_SLOT } : undefined);
async function check(req) {
  const port = servePort();
  if (!port) return { verdict: 'error', text: 'fleet-serve is not set up here' };
  const r = await post(port, 'screen-check', { ...req, dir: DIR, by: by() });
  if (r.status === 200 && r.json && typeof r.json.verdict === 'string') return r.json;
  return { verdict: 'error', text: r.status ? `HTTP ${r.status}${r.json?.text ? `: ${r.json.text}` : ''}` : 'fleet-serve did not answer' };
}

// This computer's own ghostfleet, whose page a ghost never presses in: the port it answers on here, the
// names it answers on, and those of the machines paired with it, which show this one's ghosts too.
function fleet() {
  const hosts = new Set(), add = (u) => { try { hosts.add(new URL(u).hostname.toLowerCase()); } catch {} };
  try { for (const o of JSON.parse(fs.readFileSync(SERVE, 'utf8')).origins || []) add(o); } catch {}
  try { for (const p of loadPeers(peersFile(SERVE)).peers) add(p.url); } catch {}
  for (const h of ['localhost', '127.0.0.1', '[::1]']) hosts.delete(h);
  const port = servePort();
  return { ports: port ? [port] : [], hosts: [...hosts] };
}

// The helper: Windows' own or the Mac's, or — for the suite, which has neither — a stand-in that speaks
// the same lines (GHOSTFLEET_SCREEN_HELPER, a node script).
function command() {
  const stub = process.env.GHOSTFLEET_SCREEN_HELPER;
  if (stub) return { file: process.execPath, args: [stub], cwd: undefined };
  return helperCommand();
}

const cmd = command();
const screen = cmd.error || !DIR ? null : new Screen({ helper: new Helper(cmd), check, name: ghostName(DIR), dir: DIR, shots: SHOTS_DIR(DIR),
  opener: process.platform === 'darwin' ? new Opener({ keep: BROWSER_KEPT(DIR) }) : null, fleet });

function send(msg) { process.stdout.write(`${JSON.stringify(msg)}\n`); }
let queue = Promise.resolve();
// The watch on a window the owner has a step in. Its looks go in the same line as the calls: the helper
// does one thing at a time.
if (screen) {
  const tell = async (op, body) => { const port = servePort(); return port ? post(port, 'watch', { op, ...body, dir: DIR, by: by() }) : { status: 0, json: null }; };
  screen.watcher = new Watcher({ tool: 'screen', dir: DIR, tell, look: (w, o) => screen.watchLook(w, o), ended: () => screen.watchEnded(),
    serial: (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; } });
  screen.watcher.resume();
}
// The calls that were taken back: Stop in the ghost's chat takes back the one that runs and any sent with it.
// One that waits its turn is not made, and one of several steps makes no more of them. A press that is on
// its way is not undone. `null` is all of them: the session has ended.
const back = new Set();
let running = null;
function takeBack(id) {
  back.add(id);
  if (screen && (id === null || id === running)) screen.cancel();
}
async function toolCall(id, name, args) {
  let out;
  if (back.delete(id) || back.has(null)) return;
  running = id;
  if (!TOOLS.some(t => t.name === name)) out = { isError: true, content: [{ type: 'text', text: `no such tool: ${name}` }] };
  else if (!screen) out = { isError: true, content: [{ type: 'text', text: cmd.error || 'this tool was started without its ghost\'s folder' }] };
  else {
    try { out = await screen.call(name, args); }
    catch (e) { out = { isError: true, content: [{ type: 'text', text: `the screen tool failed: ${e.message}` }] }; }
  }
  running = null;
  back.delete(id);
  send({ jsonrpc: '2.0', id, result: out });
}
function handle(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  const { id, method, params } = m;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'ghost-screen', version: '1.0.0' } } });
  }
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  // One call at a time, in the order they came: the helper does one thing at a time on one screen.
  if (method === 'tools/call') { queue = queue.then(() => toolCall(id, params?.name, params?.arguments || {})); return; }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'notifications/cancelled' && params?.requestId !== undefined) return takeBack(params.requestId);
  if (method && method.startsWith('notifications/')) return;
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (line.trim()) handle(line);
  }
});
// The session ended: the screen goes back with it, banner and hook too, once what was asked is done.
process.stdin.on('end', () => { takeBack(null); queue.then(async () => { if (screen) { try { await screen.release(); } catch {} screen.close(); } process.exit(0); }); });
