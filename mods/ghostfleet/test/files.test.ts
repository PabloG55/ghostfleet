// The FILES section against the engine (`claude plugin test mods/ghostfleet`): which prompts
// lib/named-files.mjs is run for, what it is told, and that its answer rides in that prompt's own
// context. What the command decides, and what crosses, is test/helpers/named-file-check.mjs.
import { test, expect, mock } from 'claude-code/testing'

const DIR = '/fleet'
const ID = 'sess-1'
const CONF = '/home/u/.config/ghostfleet'
const BASE = { session_id: ID, sock: 'cf-acme-api', slot: 'w1', status: 'idle', ts: 1, cwd: '/w/acme-api' }
const SEE = 'look at ~/Downloads/quote.pdf'
const NOTE = "[ghostfleet] Files this message names that are not on this machine:\n- '~/Downloads/quote.pdf' is on vm."

type World = { files: Map<string, string>; asked: { argv: string[]; stdin: string }[]; entered: any[]; answer: { exitCode: number; stdout: string } | Error }

function world(on: any, { env = {}, record = BASE as object, paired = true, conf = CONF } = {}): World {
  const w: World = { files: new Map([[`${DIR}/${ID}.json`, JSON.stringify(record)]]), asked: [], entered: [], answer: { exitCode: 0, stdout: `${NOTE}\n` } }
  if (paired) w.files.set(`${conf}/serve-peers.json`, '{}')
  mock.env(on, { CLAUDE_FLEET_DIR: DIR, HOME: '/home/u', CLAUDE_FLEET_LEDGER: 'off', ...env })
  on('session.id', () => ({ value: ID }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('fs.exists', (_$: any, e: any) => ({ value: w.files.has(e.path) }))
  on('fs.read', (_$: any, e: any) => {
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_$: any, e: any) => {
    const argv = [...e.argv]
    if (!argv.some(a => String(a).endsWith('/lib/named-files.mjs'))) return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    w.asked.push({ argv: argv.map(String), stdin: String(e.init?.stdin ?? '') })
    if (w.answer instanceof Error) throw w.answer
    return { value: { ...w.answer, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_$: any, e: any) => { w.entered.push(e); return { text: e.text } })
  return w
}
const submit = ($: any, text: string, extra: object = {}) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false, ...extra } as any)
const contextOf = (w: World) => (w.entered.at(-1)?.context ?? []).join('\n')

test('a message from the box that names a path is put to the command, and its answer is that prompt\'s context', async ($, on) => {
  mock.clock(on, { now: 1_700_000_000_000 })
  const w = world(on)
  await submit($, SEE)
  expect(w.asked.length).toBe(1)
  expect(w.asked[0].stdin).toBe(SEE)
  expect(w.asked[0].argv.slice(-6)).toEqual(['terminal', `fleet=${DIR}`, 'sock=cf-acme-api', 'slot=w1', `session=${ID}`, 'at=1700000000000'])
  expect(w.entered.length).toBe(1)
  expect(w.entered[0].text).toBe(SEE)
  expect(contextOf(w)).toContain(NOTE)
})

test('a prompt from anywhere but the box is never put to it', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  for (const kind of ['task-notification', 'peer', 'peer-send-message', 'channel', 'plugin', 'scheduled-trigger', 'bridge', 'unclassified'])
    await submit($, SEE, { origin: { kind } })
  expect(w.asked).toEqual([])
})

test('nothing is run for a message that could name no path, for a command, or on a machine with no pairing', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await submit($, 'what is the total?')
  await submit($, '/review ~/Downloads/quote.pdf', { command: { name: 'review', args: '~/Downloads/quote.pdf' } })
  w.files.delete(`${CONF}/serve-peers.json`)
  await submit($, SEE)
  expect(w.asked).toEqual([])
  expect(w.entered.length).toBe(3)
})

test('the pairing is looked for where this machine\'s server keeps it', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on, { env: { GHOSTFLEET_SERVE_CONFIG: '/srv/gf/serve.json' }, conf: '/srv/gf' })
  await submit($, SEE)
  expect(w.asked.length).toBe(1)
})

test('an agent started inside another session\'s pane is not that session', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on, { record: { session_id: ID, nested_under: '42:claude', status: 'idle', ts: 1 }, env: { TMUX: '/tmp/tmux-501/cf-acme-api,1,0', CLAUDE_FLEET_SLOT: 'w1' } })
  await submit($, SEE)
  expect(w.asked).toEqual([])
})

test('a command that fails, or says nothing, leaves the prompt as it was', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  for (const answer of [{ exitCode: 1, stdout: 'half a no' }, { exitCode: 0, stdout: '' }, new Error('timed out')]) {
    w.answer = answer as any
    await submit($, SEE)
  }
  expect(w.asked.length).toBe(3)
  expect(w.entered.map(e => [e.text, e.context ?? []])).toEqual([[SEE, []], [SEE, []], [SEE, []]])
})
