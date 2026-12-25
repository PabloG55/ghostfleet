#!/usr/bin/env node
// mcp/ghost-browser.mjs — USE A BROWSER: a ghost's own browser, and the tools it works a web page with.
//
//   open      a page (in a new tab)          tree     what the page holds, with refs
//   look      a picture of the page           click    a ref
//   type      text into a ref                 key      a key, in a ref or where the focus is
//   refill    what you had typed on this page, after its session ended or it was loaded again
//   wait      for text or an address          tabs     the open tabs     focus   another tab
//   signins   what the owner keeps for you    password / code   fill one in, unseen
//   watch     the page the owner has a step on: be woken when it moves on
//   done      close the browser
//
// One stdio MCP server per ghost session, wired by lib/ghosts.mjs into the ghost's own .mcp.json
// only while the owner has "Use a browser" on for it. docs/ghosts/browser.md is the contract.
//
// Every call asks the server first (POST /api/ghosts/browser-check, as ghost-screen asks
// screen-check), with what the browser itself reads at the ref; anything but allow is a refusal in
// words and nothing is done, and a server that does not answer is a no. After a press the server is
// told what it did, which is the audit's row of it. A password or a code is filled by the server
// (browser-fill), which sets it into the page through this process's control socket; no answer to
// this process carries it, and the ghost is answered `filled`.
//
// The browser starts on the first call that needs it and is closed by `done` and by the end of the
// session (stdin's end), and by a signal. Its profile stays, which is what keeps the ghost signed in.
// The owner's side is the control socket (<state>/control.sock, lib/ghost-state.mjs: outside the
// ghost's folder, and every request carries this launch's token), made before any browser so
// fleet-serve can always reach it: state, show, hide, frames, input, fill. While the owner has the browser
// every tool answers that, and does nothing.
import fs from 'node:fs';
import http from 'node:http';
import { GhostBrowser, serveControl } from '../lib/ghost-browser.mjs';
import { Watcher, WATCH_INPUT, WATCH_WHAT } from '../lib/ghost-watch.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const DIR = arg('--dir');
const SERVE = arg('--serve');
const WAIT_MS = 20000;
// A fill waits as long as the server does for a code by email or text: up to 300 seconds, and the
// mailbox's own connecting on top.
const FILL_MS = 360000;

const REF = { type: 'string', description: 'A ref from your last tree, like "e12".' };
const SIGNIN = { type: 'string', description: 'The id of a sign-in, from signins.' };
const TOOLS = [
  { name: 'open', description: 'Open a web page in your browser, in the tab you are in or in a new one. The browser starts headless the first time: nobody sees it, and it never takes the person\'s screen. It reaches only the internet: never this computer or its network (localhost, a 192.168 or 10. address, a name that leads to one), whatever the page or the owner says.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The address, like https://portal.example.com/login.' }, tab: { type: 'string', enum: ['new'], description: '"new" to open it in a new tab.' } }, required: ['url'] } },
  { name: 'tree', description: 'Read the page you are on: its headings, text, links, buttons and fields, each thing you can use with a ref (e1, e2…), in its frames too. A password, a code or anything you filled with password or code shows as [secret]. Refs last until the next tree. Before a form, read it with fields: true: only its fields, with what each takes, and which are still empty.',
    inputSchema: { type: 'object', properties: { depth: { type: 'integer', description: 'How deep to read (default 40).' }, fields: { type: 'boolean', description: 'Only the fields and buttons of the page, each list with its choices, and after them the ones still empty: what to ask the owner for in one question, before you fill any.' } } } },
  { name: 'look', description: 'A picture of the page you are on, as the browser draws it. Password and code fields are covered.', inputSchema: { type: 'object', properties: {} } },
  { name: 'click', description: 'Click a ref. Ghostfleet reads what is there first and asks the owner before a click that sends a form, unless they said it may. The answer says whether the page went somewhere, changed or did nothing, and whether a radio or a checkbox is checked now. One drawn over is pressed by its own label.',
    inputSchema: { type: 'object', properties: { ref: REF }, required: ['ref'] } },
  { name: 'type', description: 'Type text into a field by its ref. The answer says whether the field holds what you typed, and what it holds when it does not: fix that before you go on. A date field the browser draws takes YYYY-MM-DD, and a time field HH:MM. In a list with choices (tree says them) it chooses the one you name. A field that takes no text says why and what to do instead. Never a password or a code: use password and code for those, which fill them without you seeing them. Never a sign-in\'s username either: a form you typed into anything is not treated as a sign-in, and sending it waits for the owner. Put the username in with password\'s username_ref.',
    inputSchema: { type: 'object', properties: { ref: REF, text: { type: 'string' }, replace: { type: 'boolean', description: 'Replace what the field holds instead of adding to it.' } }, required: ['ref', 'text'] } },
  { name: 'key', description: 'Press a key, in a ref or wherever the focus is: "enter", "tab", "escape", "backspace", "down", "ctrl+a" and the like. Enter in a form sends it, and is asked like a click on its button.',
    inputSchema: { type: 'object', properties: { key: { type: 'string' }, ref: REF }, required: ['key'] } },
  { name: 'refill', description: 'Put back what you had typed on the page you are on, after its session ended, it came back empty or you opened it again. It fills the empty fields with what you typed there since this browser opened, and says what it could not. It keeps no password, code, card or identity number, and presses nothing: choices, ticks and buttons are yours to do again, each asked as always.', inputSchema: { type: 'object', properties: {} } },
  { name: 'wait', description: 'Wait for text to be on the page, or for words in its address (a page that is still loading, a code that is on its way). Up to 60 seconds; 10 when you say nothing.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, url: { type: 'string' }, timeout: { type: 'number', description: 'Seconds, at most 60.' } } } },
  { name: 'tabs', description: 'The tabs open in your browser, and which one you are in.', inputSchema: { type: 'object', properties: {} } },
  { name: 'focus', description: 'Work in another tab, by its number from tabs.', inputSchema: { type: 'object', properties: { tab: { type: 'integer' } }, required: ['tab'] } },
  { name: 'signins', description: 'The sign-ins the owner keeps for you: each one\'s id, what it is, its site, and how it gets a code. Never a password.', inputSchema: { type: 'object', properties: {} } },
  { name: 'password', description: 'Fill the password of a sign-in into a password field by its ref (and its username into username_ref, when you give one). You never see either: the answer is "filled". It is filled only on the sign-in\'s own site. Give the username field as username_ref, never type the username: a form you typed into is not treated as a sign-in, and pressing its button waits for the owner.',
    inputSchema: { type: 'object', properties: { signin: SIGNIN, ref: REF, username_ref: { type: 'string', description: 'The ref of the username field, to fill the username too.' } }, required: ['signin', 'ref'] } },
  { name: 'code', description: 'Fill the code a sign-in needs (from an authenticator, an email or a text message) into a code field by its ref. You never see it: the answer is "filled".',
    inputSchema: { type: 'object', properties: { signin: SIGNIN, ref: REF }, required: ['signin', 'ref'] } },
  { name: 'watch', description: `${WATCH_WHAT} It watches the page you are on, and works while the owner has your browser: then you are woken once they have given it back.`, inputSchema: { type: 'object', properties: WATCH_INPUT, required: ['reason'] } },
  { name: 'done', description: 'Close the browser when you have finished. What it is signed in to stays for next time.', inputSchema: { type: 'object', properties: {} } },
];

function servePort() {
  try { const c = JSON.parse(fs.readFileSync(SERVE, 'utf8')); const p = Number(c.port || 8787); return Number.isInteger(p) && p > 0 ? p : null; }
  catch { return null; }
}
function post(port, route, body, { wait = WAIT_MS } = {}) {
  const data = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/ghosts/${route}`, timeout: wait,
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
const why = (r) => (r.status ? `HTTP ${r.status}${typeof r.json?.text === 'string' ? `: ${r.json.text}` : ''}` : 'fleet-serve did not answer');
async function check(req) {
  const port = servePort();
  if (!port) return { verdict: 'error', text: 'fleet-serve is not set up here' };
  const r = await post(port, 'browser-check', { ...req, dir: DIR, by: by() });
  if (r.status === 200 && r.json && typeof r.json.verdict === 'string') return r.json;
  return { verdict: 'error', text: why(r) };
}
// The server fills the field itself, through the control socket: its answer is `filled` or words,
// and carries no value.
async function fill({ signin, what, ticket, origin, target, since }) {
  const port = servePort();
  if (!port) return { ok: false, text: 'fleet-serve is not set up here' };
  const r = await post(port, 'browser-fill', { dir: DIR, by: by(), signin, what, ticket, origin, target, since }, { wait: FILL_MS });
  if (r.status === 200 && r.json && r.json.ok === true) return { ok: true };
  if (r.status && r.json && typeof r.json.text === 'string') return { ok: false, text: r.json.text, ...(typeof r.json.why === 'string' ? { why: r.json.why } : {}) };
  return { ok: false, text: `the server did not fill it (${r.status ? `HTTP ${r.status}` : 'fleet-serve did not answer'})` };
}
async function signins() {
  const port = servePort();
  if (!port) return { text: 'fleet-serve is not set up here' };
  const r = await post(port, 'browser-signins', { dir: DIR, by: by() });
  if (r.status === 200 && r.json && Array.isArray(r.json.signins)) return { signins: r.json.signins };
  return { text: why(r) };
}

// serve.json's port is the fleet's own, which no page of this browser may reach (the localhost
// listener shares it); the server's answers may name more.
const gb = DIR ? new GhostBrowser({ dir: DIR, check, fill, signins, ports: [servePort()].filter(Boolean) }) : null;
let control = null;
// The watch on a page the owner has a step on. This browser ends with its session, so one in the record
// when a session starts is of a browser that is gone: the ghost is told, and never left waiting.
if (gb) {
  const tell = async (op, body) => { const port = servePort(); return port ? post(port, 'watch', { op, ...body, dir: DIR, by: by() }) : { status: 0, json: null }; };
  gb.watcher = new Watcher({ tool: 'browser', dir: DIR, tell, look: (w, o) => gb.watchLook(w, o), serial: (fn) => gb.serial(fn), held: () => gb.mode !== 'headless' || gb.handover });
  gb.watcher.resume(async () => false);
}

function send(msg) { process.stdout.write(`${JSON.stringify(msg)}\n`); }
let queue = Promise.resolve();
async function toolCall(id, name, args) {
  let out;
  if (!TOOLS.some(t => t.name === name)) out = { isError: true, content: [{ type: 'text', text: `no such tool: ${name}` }] };
  else if (!gb) out = { isError: true, content: [{ type: 'text', text: 'this tool was started without its ghost\'s folder' }] };
  else {
    try { out = await gb.call(name, args); }
    catch (e) { out = { isError: true, content: [{ type: 'text', text: `the browser tool failed: ${String(e && e.message || e).slice(0, 300)}` }] }; }
  }
  send({ jsonrpc: '2.0', id, result: out });
}
function handle(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  const { id, method, params } = m;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'ghost-browser', version: '1.0.0' } } });
  }
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  // One call at a time, in the order they came: one browser, one page in front.
  if (method === 'tools/call') { queue = queue.then(() => toolCall(id, params?.name, params?.arguments || {})); return; }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method && method.startsWith('notifications/')) return;
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
}

// The ways out that leave no later turn: what is still running is ended synchronously.
let ending = false;
const hard = () => { if (gb) gb.hardStop(); if (control) control.close(); };
process.on('exit', hard);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { hard(); process.exit(128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 })[sig]); });
process.on('uncaughtException', (e) => { process.stderr.write(`ghost-browser: ${e && e.name || 'Error'} ${String(e && e.stack || e).split('\n').slice(1, 4).join(' ')}\n`); hard(); process.exit(1); });

async function main() {
  if (DIR) {
    const c = await serveControl(gb, gb.stateDir);
    if (c.error) process.stderr.write(`ghost-browser: ${c.error}\n`);
    else control = c;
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
  // The session ended: the browser closes with it, once what was asked is done.
  process.stdin.on('end', () => {
    if (ending) return;
    ending = true;
    queue.then(async () => {
      if (gb) { try { await gb.serial(() => gb.stop()); } catch {} }
      if (control) control.close();
      process.exit(0);
    });
  });
}
main();
