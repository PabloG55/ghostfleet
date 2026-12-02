// A stdio MCP server that RECORDS ITS LIFE, for the shared server's lazy proxy: each start
// appends `start <pid>` to $FAKE_MCP_LOG and each exit `exit <pid>`, so the suite can say
// whether a server was spawned, by whom and whether it is gone — from the file, not from a
// process table other runs share. One tool, `whoami`, answers with its pid, cwd and the
// identity variables it was started with; `sleep` holds a call open.
import fs from 'node:fs';
const log = process.env.FAKE_MCP_LOG;
const rec = (s) => { if (log) fs.appendFileSync(log, `${s} ${process.pid}\n`); };
rec('start');
process.on('exit', () => rec('exit'));
process.on('SIGTERM', () => process.exit(0));
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id === undefined) continue;
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'a fake server' } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [
      { name: 'whoami', description: 'pid, cwd and identity', inputSchema: { type: 'object', properties: {} } },
      { name: 'sleep', description: 'hold a call open', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } }] } });
    else if (m.method === 'tools/call' && m.params.name === 'sleep') setTimeout(() => send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'slept' }] } }), Number(m.params.arguments?.ms) || 100);
    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, cwd: process.cwd(), slot: process.env.CLAUDE_FLEET_SLOT || '', sock: process.env.CLAUDE_FLEET_SOCK || '', quiet: process.env.CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS || '' }) }] } });
    else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'nope' } });
  }
});
process.stdin.on('end', () => process.exit(0));
