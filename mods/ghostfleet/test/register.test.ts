// The mod's hooks against the engine itself (`claude plugin test mods/ghostfleet`).
//
// Beneath the plugin sits a fleet dir in memory: `fs.read`/`fs.write` answer from a map,
// `process.run` performs the `mv` the record writer renames with and records every
// other command, and the clock is mocked so a stalled call can be proved bounded without
// waiting for it. Each test drives one event the way a session raises it and reads the
// record the shell hook would read next.
import { test, expect, mock } from 'claude-code/testing'
import { codeId } from '../hooks/shape.js'
import { hostRefusal } from '../hooks/handoff.js'

const DIR = '/fleet'
const ID = 'sess-1'
const FILE = `${DIR}/${ID}.json`
const BASE = { session_id: ID, sock: 'cf-acme-api', slot: 'w1', status: 'idle', ts: 1, cwd: '/w/acme-api' }

// `hang`: commands whose run never settles, as a run whose environment a reload dropped never
// does. `takeBack`: an entry the sender renames away in the instant the mod marks it submitted.
// `code`: the files of the plugin's own hooks folder, wherever `$.plugin.root` puts it, each read
// held until `codeGate` resolves when one is set.
// `unbound`: the process has no session bound, as a background host has none, so every op the
// host gates on a bound session is refused with its HooksError (register.js, DELIVERY). The
// harness skips a mock that throws, so a refusal is modelled by passing the call down, where
// the engine refuses it with a HooksError of its own ("no implementation for ..."): the name is
// what the mod reads, and the host's words are never the prompt's. `refuse`: a bound session's
// submit refused the same way, for the refusals that are not the background host's. `drop`: a
// submit a hook dropped (the engine answers `{ drop }`). `listHang`: a command list that never
// answers, as a host too busy to reply within the mod's bound.
type World = { files: Map<string, string>; runs: string[][]; stall: boolean; submitted: any[]; commands: any[]; order: string[]; hang: Set<string>; takeBack: string; code: Record<string, string> | null; codeGate: Promise<void> | null; unbound: boolean; refuse: boolean; lists: number; drop: string; listHang: boolean }

function world(on: any, env: Record<string, string> = {}, record: object | null = BASE): World {
  const w: World = { files: new Map(), runs: [], stall: false, submitted: [], commands: [], order: [], hang: new Set(), takeBack: '', code: null, codeGate: null, unbound: false, refuse: false, lists: 0, drop: '', listHang: false }
  const codeAt = (p: string) => (w.code && /\/hooks\/[^/]+$/.test(p) ? w.code[p.slice(p.lastIndexOf('/') + 1)] : undefined)
  if (record) w.files.set(FILE, JSON.stringify(record))
  mock.env(on, { CLAUDE_FLEET_DIR: DIR, HOME: '/home/u', ...env })
  // Ops answer `{ value }`; the engine's own events answer their result shape.
  on('session.id', () => ({ value: ID }))
  on('session.turns', () => ({ value: 0 }))
  on('fs.read', async (_$: any, e: any) => {
    if (w.stall) return new Promise(() => {})
    if (w.codeGate && codeAt(e.path) !== undefined) await w.codeGate
    const text = w.files.get(e.path) ?? codeAt(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_$: any, e: any) => { w.files.set(e.path, e.text); return { value: undefined } })
  on('process.run', (_$: any, e: any) => {
    const argv = [...e.argv]
    w.runs.push(argv)
    w.order.push(`${String(argv[0]).split('/').pop()} ${argv[1] ?? ''}${e.init?.stdin !== undefined ? ` <${e.init.stdin}` : ''}`.trim())
    let exitCode = argv[1] === 'delivered' && w.files.has('/mark-fails') ? 1 : 0
    if (argv[0] === 'mv') {
      // `mv [-f|-n] src dst`: a rename, which fails when there is nothing to rename. The
      // handoff's claims and revokes are decided by exactly that failure.
      const [src, dst] = argv.slice(-2)
      if (w.takeBack && dst === `${src.slice(0, -'.taken'.length)}.sent` && src.endsWith(`/${w.takeBack}.taken`)) {
        w.files.set(`${src.slice(0, -'.taken'.length)}.revoked`, w.files.get(src) ?? ''); w.files.delete(src)
      }
      if (w.files.has(src)) { w.files.set(dst, w.files.get(src) ?? ''); w.files.delete(src) } else exitCode = 1
    }
    if (argv[0] === 'rm') for (const f of argv.slice(2)) w.files.delete(f)
    const stdout = argv[0] === '/bin/sh' ? '4242\n' : argv[0] === 'wc' ? '  17 x\n'
      : argv[0].endsWith('fleet-inbox') ? 'w2  need-you  permission\n' : ''
    return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.exists', (_$: any, e: any) => ({ value: w.files.has(e.path) }))
  on('fs.list', (_$: any, e: any) => {
    if (w.code && e.path.endsWith('/hooks')) return { value: Object.keys(w.code).map(name => ({ name, kind: 'file', size: 1 })) }
    const pre = `${e.path}/`
    const names = [...w.files.keys()].filter(f => f.startsWith(pre) && !f.slice(pre.length).includes('/'))
    return { value: names.map(f => ({ name: f.slice(pre.length), kind: 'file', size: 1 })) }
  })
  on('prompt.submit', (_$: any, e: any, next: any) => {
    if (w.unbound || w.refuse) return next(e)
    if (w.drop) return { drop: w.drop }
    w.submitted.push(e); w.order.push(`submit ${e.text}`); return { text: e.text }
  })
  on('command.register', (_$: any, e: any) => ({ value: { command: e.name } }))
  on('command.list', (_$: any, e: any, next: any) => { w.lists++; return w.listHang ? new Promise(() => {}) : w.unbound ? next(e) : { value: [] } })
  // A slash command the plugin runs: it runs and answers no text, as a skill does (its turn
  // follows). `no-such` is left unanswered, and the harness rejects that run as the host
  // rejects an unknown name (measured: "$.command.run: no command named /x in this session").
  on('command.run', (_$: any, e: any, next: any) => {
    if (w.unbound || e.command === 'no-such') return next(e)
    w.commands.push(e); w.order.push(`command /${e.command} ${e.args}`.trim())
    return w.hang.has(e.command) ? new Promise(() => {}) : {}
  })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on('session.measure', (_$: any, e: any) => ({ changed: e.changed }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  return w
}

const rec = (w: World) => JSON.parse(w.files.get(FILE) ?? 'null')
const complete = (reason: 'answer' | 'aborted', agentId?: string) =>
  ({ answer: '', durationMs: 1, isAborted: reason === 'aborted', turnId: 't1', reason, ...(agentId ? { agentId } : {}) })

test('a turn reads working, then ready, from the mod', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(rec(w)).toEqual(expect.objectContaining({ status: 'working', state: 'working', source: 'mod', turnId: 't1', slot: 'w1' }))
  await $.turn.complete(complete('answer') as any)
  expect(rec(w).state).toBe('ready')
})

test('an Esc reads interrupted; a subagent finishing does not end the turn', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(complete('answer', 'agent-7') as any)
  expect(rec(w).state).toBe('working')
  await $.turn.complete(complete('aborted') as any)
  expect(rec(w).state).toBe('interrupted')
})

// The dialog is read from the verdict that opens it (register.js says why not from
// classic.PermissionRequest): `ask` on a real call.
type Verdict = 'allow' | 'ask' | 'deny'
function verdicts(on: any, decision: Verdict) {
  on('tool.check', () => ({ decision }))
  on('tool.call', () => ({ result: 'ran' }))
}
const check = ($: any) => $.tool.check({ tool: 'Write', input: { file_path: 'notes.txt', content: 'hi' }, tool_use_id: 'u1' } as any)

test('an ask on a real call reads need-you, and the call resolving moves it back', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  verdicts(on, 'ask')
  await $.turn.start({ text: 'go', turnId: 't1' })
  await check($)
  expect(rec(w).state).toBe('need-you')
  await $.tool.call({ tool: 'Write', file_path: 'notes.txt', content: 'hi', tool_use_id: 'u1' } as any)
  expect(rec(w).state).toBe('working')
})

test('an allow (bypass mode, a rule) is not a need', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  verdicts(on, 'allow')
  await $.turn.start({ text: 'go', turnId: 't1' })
  await check($)
  expect(rec(w).state).toBe('working')
})

test('a bare verdict query (no tool_use_id) is never a need', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  verdicts(on, 'ask')
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.check({ tool: 'Write', input: {} } as any)
  expect(rec(w).state).toBe('working')
})

test('with no record the mod writes nothing: the shell hook owns its existence', async ($, on) => {
  mock.clock(on)
  const w = world(on, {}, null)
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(w.files.size).toBe(0)
})

// WHICH CODE THIS PROCESS LOADED, for `fleet-mod reload` to hold against the runtime's
// (shape.js codeId): the hooks folder's code files, read at the module's first session.start.
// A /clear starts the session again in the same module, and must not read the disk again: what
// is there now may be a deploy this process never loaded.
test('the record names the code this module loaded, read once: a /clear does not read it again', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.code = { 'register.js': 'one', 'shape.js': 'two', 'hooks.json': '{}', '.shape.js.swp': 'no', 'notes.md': 'no' }
  await start($)
  const first = rec(w).mod.code
  expect(first).toBe(codeId([{ name: 'register.js', text: 'one' }, { name: 'shape.js', text: 'two' }, { name: 'hooks.json', text: '{}' }]))
  expect(first).not.toBe(codeId([{ name: 'register.js', text: 'one!' }, { name: 'shape.js', text: 'two' }, { name: 'hooks.json', text: '{}' }]))
  w.code['register.js'] = 'deployed after this process loaded'
  await start($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(rec(w).mod.code).toBe(first)
})

// Measured on a scratch session started on a busy machine: the read outlasted the start, and an
// idle session's record then named no code at all, which reads as stale.
test('a code read that outlasts the start is patched into the record when it lands', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.code = { 'register.js': 'one', 'shape.js': 'two' }
  let open = () => {}
  w.codeGate = new Promise<void>(r => { open = r })
  const started = start($)
  await clock.advance(6000)
  await started
  expect(rec(w).mod.pid).toBe(4242)
  expect(rec(w).mod.code).toBeUndefined()
  open()
  await clock.settle()
  expect(rec(w).mod.code).toBe(codeId([{ name: 'register.js', text: 'one' }, { name: 'shape.js', text: 'two' }]))
  expect(rec(w).state).toBe('idle')
})

test('a hooks folder that cannot be read names no code, rather than a wrong one', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(rec(w).mod.pid).toBe(4242)
  expect(rec(w).mod.code).toBeUndefined()
})

test('the budget lands in the record with the moment its window resets', async ($, on) => {
  mock.clock(on, { now: 5_000_000 })
  const w = world(on)
  await $.session.measure({
    context: { tokens: 1000, window: 200000, percent: 1 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 42.5, resetsAt: '2026-10-07T18:00:00Z' }],
    changed: ['rateLimits'],
  } as any)
  expect(rec(w).usage).toEqual(expect.objectContaining({
    at: 5000,
    limits: { five_hour: { pct: 42.5, resets: Date.parse('2026-10-07T18:00:00Z') / 1000 } },
  }))
})

test('SessionEnd leaves no record behind, and nothing after it makes one', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: ID, resume: { id: ID } } as any)
  expect(w.files.has(FILE)).toBe(false)
  await $.turn.start({ text: 'late', turnId: 't9' })
  expect(w.files.has(FILE)).toBe(false)
})

test('/inbox runs fleet-inbox for the record\'s fleet, mid-turn or not', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  await $.session.start({ cwd: '/w/acme-api', surface: null, isInteractive: false })
  const out = await $.command.run({ command: 'inbox', args: '' } as any)
  expect(out.text).toContain('need-you')
  const call = w.runs.find(a => a[0].endsWith('/bin/fleet-inbox'))
  expect(call?.slice(1)).toEqual(['-s', 'cf-acme-api'])
})

test('a backgrounded process with no record names no fleet, whatever its env says', async ($, on) => {
  mock.clock(on)
  const w = world(on, { CLAUDE_JOB_DIR: '/jobs/1', CLAUDE_FLEET_SOCK: 'cf-billing-svc', CLAUDE_FLEET_SLOT: 'master' }, null)
  const out = await $.command.run({ command: 'fleet', args: '' } as any)
  expect(out.text).toContain('not in a fleet')
  expect(w.runs.some(a => a[0].endsWith('/bin/fleet-list'))).toBe(false)
})

// A probe a worker started from its Bash tool: the worker's pane, server and slot in its env,
// and a record the shell hook wrote with no slot because the process tree says it is nested.
test('a nested agent names no fleet, though its env is the worker\'s whole', async ($, on) => {
  mock.clock(on)
  const w = world(on, { TMUX: '/tmp/tmux-1/cf-acme-api,1,0', TMUX_PANE: '%3', CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'w1' },
    { ...BASE, sock: '', slot: '', pane: '', nested_under: 4242 })
  const out = await $.command.run({ command: 'fleet', args: '' } as any)
  expect(out.text).toContain('not in a fleet')
  expect(w.runs.some(a => a[0].endsWith('/bin/fleet-list'))).toBe(false)
})

test('a stalled filesystem cannot hold a turn open', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  w.stall = true
  let started = false
  const turn = $.turn.start({ text: 'go', turnId: 't1' }).then(r => { started = true; return r })
  await clock.advance(1000)
  expect(started).toBe(false)
  await clock.advance(5000)
  await turn
  expect(started).toBe(true)
})

// ── DELIVERY ────────────────────────────────────────────────────────────────
// fleet-send leaves <id>.json in <fleet dir>/<session_id>.handoff/; the mod claims it on
// its poll while idle, submits it as the person's own words, and names the turn it began.
const SPOOL = `${DIR}/${ID}.handoff`
const entry = (id: string, text: string, reply?: object) =>
  [`${SPOOL}/${id}.json`, JSON.stringify({ id, text, ...(reply ? { reply } : {}) })] as const
const start = ($: any) => $.session.start({ cwd: '/w/acme-api', surface: null, isInteractive: false })
const json = (w: World, f: string) => JSON.parse(w.files.get(f) ?? 'null')

test('an idle session takes a handed-over prompt and names the turn it started', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  w.files.set(...entry('1000-1', 'run the tests'))
  await clock.advance(500)
  expect(w.submitted.map(e => [e.text, e.origin])).toEqual([['run the tests', expect.objectContaining({ kind: 'plugin', asUser: true })]])
  expect(w.files.has(`${SPOOL}/1000-1.json`)).toBe(false)
  await $.turn.start({ text: 'run the tests', turnId: 't7' })
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ id: '1000-1', turnId: 't7' }))
  expect(w.files.has(`${SPOOL}/1000-1.taken`)).toBe(false)
  expect(rec(w).turnId).toBe('t7')
})

// A claim whose turn never comes, on a session that then sits idle: no turn.start will ever
// arrive to notice it, so the poll does. Before, `pending` stayed set and every later handoff
// waited out its claim window unclaimed, with no receipt saying why.
test('a claim whose turn never starts is written off on the poll, and the spool takes the next', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['wake up'])
  w.files.set(...entry('2000-1', 'the next one'))
  await clock.advance(60_000)
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  expect(w.submitted.map(e => e.text)).toEqual(['wake up'])
  await clock.advance(61_000)
  const r = json(w, `${SPOOL}/1000-1.done`)
  expect(r.error).toBe('its turn never started')
  expect(r.head).toBe('wake up')
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['wake up', 'the next one'])
})

test('a claim the sender took back is let go without a failure receipt', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  // fleet-send gave up on it and renamed it away (a wake it then pasted)
  w.files.delete(`${SPOOL}/1000-1.sent`)
  await clock.advance(121_000)
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  w.files.set(...entry('2000-1', 'the next one'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['wake up', 'the next one'])
})

test('a plain prompt is submitted, never run as a command', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', 'fix the build, see /tmp/log for the error'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['fix the build, see /tmp/log for the error'])
  expect(w.commands).toEqual([])
})

// A brief that opens with a skill. The host refuses `prompt.submit` for a text beginning
// with "/", and that refusal used to be the receipt nobody read; the worker sat idle.
const commandTurn = (name: string, args: string) =>
  `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`

test('a prompt that starts with a slash command runs as that command, and its receipt names the turn', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on, {}, { ...BASE, transcript: '/t/sess-1.jsonl' })
  await start($)
  w.files.set(...entry('1000-1', '/some-skill redo the page\n\nkeep the colours  ', { sock: 'cf-toolbox', sess: 'master', dir: '/fleet' }))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  expect(w.commands.map(e => [e.command, e.args])).toEqual([['some-skill', 'redo the page\n\nkeep the colours']])
  // A person's own command in the same second is theirs, not this delivery's turn.
  await $.turn.start({ text: commandTurn('other-skill', 'x'), turnId: 't1' })
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  await $.turn.complete(complete('answer') as any)
  await $.turn.start({ text: commandTurn('some-skill', 'redo the page\n\nkeep the colours'), turnId: 't2' })
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ id: '1000-1', turnId: 't2' }))
  expect(w.files.get(`${DIR}/cf-acme-api.w1.reply-to.armed`)).toBe('17\nturn t2\n')
  await clock.advance(20_000)
  expect(json(w, `${SPOOL}/1000-1.done`).ran).toBeUndefined()
})

test('a command that starts no turn is receipted as ran, not left to time out', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', '/compact'))
  await clock.advance(500)
  expect(w.commands.map(e => [e.command, e.args])).toEqual([['compact', '']])
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  await clock.advance(10_500)
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ id: '1000-1', ran: '/compact' }))
  // ...and the spool is free again for the next prompt.
  w.files.set(...entry('2000-1', 'next'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['next'])
})

test('a refused delivery names the error and the session it failed in', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', '/no-such arg'))
  await clock.advance(500)
  const r = json(w, `${SPOOL}/1000-1.done`)
  expect(r).toEqual(expect.objectContaining({ id: '1000-1', sock: 'cf-acme-api', slot: 'w1' }))
  expect(r.error).toContain('command.run')
  expect(r.turnId).toBeUndefined()
})

test('a // or a bare / names no command: refused in words, nothing run or submitted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', '//literal slash'))
  await clock.advance(500)
  expect(w.commands).toEqual([])
  expect(w.submitted).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.done`).error).toContain('reword it')
})

test('the mod\'s own commands are refused, not reported as run: the host skips its own hooks', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', '/inbox'))
  await clock.advance(500)
  expect(w.commands).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.done`).error).toContain('run fleet-inbox instead')
})

test('past the hour a delivered receipt is cleared, a failed one is kept for the inbox', async ($, on) => {
  const clock = mock.clock(on, { now: 10_000_000 })
  const w = world(on)
  w.files.set(`${SPOOL}/1000-1.done`, JSON.stringify({ id: '1000-1', turnId: 't1' }))
  w.files.set(`${SPOOL}/1000-2.done`, JSON.stringify({ id: '1000-2', error: 'refused', sock: 'cf-acme-api', slot: 'w1' }))
  await start($)
  await clock.advance(500)
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  expect(w.files.has(`${SPOOL}/1000-2.done`)).toBe(false)
  expect(json(w, `${SPOOL}/1000-2.failed`).error).toBe('refused')
})

test('a running turn is never handed a prompt: it waits for the turn to end', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await $.turn.start({ text: 'the task in hand', turnId: 't1' })
  w.files.set(...entry('1000-1', 'next task'))
  await clock.advance(2000)
  expect(w.submitted).toEqual([])
  expect(w.files.has(`${SPOOL}/1000-1.json`)).toBe(true)
  await $.turn.complete(complete('answer') as any)
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['next task'])
})

test('one at a time, oldest first: the second waits for the first one\'s turn', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(...entry('2000-1', 'second'))
  w.files.set(...entry('1000-1', 'first'))
  await clock.advance(1500)
  expect(w.submitted.map(e => e.text)).toEqual(['first'])
  await $.turn.start({ text: 'first', turnId: 't1' })
  await $.turn.complete(complete('answer') as any)
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['first', 'second'])
})

test('a prompt revoked before the claim is left alone', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.revoked`, JSON.stringify({ id: '1000-1', text: 'pasted instead' }))
  await clock.advance(1000)
  expect(w.submitted).toEqual([])
})

test('the reply address is armed by THIS prompt\'s turn, not by one a person started first', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {}, { ...BASE, transcript: '/t/sess-1.jsonl' })
  await start($)
  w.files.set(...entry('1000-1', 'what broke?', { sock: 'cf-toolbox', sess: 'master', dir: '/fleet' }))
  await clock.advance(500)
  await $.turn.start({ text: 'something the person typed', turnId: 't1' })
  expect(w.files.has(`${DIR}/cf-acme-api.w1.reply-to`)).toBe(false)
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  await $.turn.complete(complete('answer') as any)
  await $.turn.start({ text: 'what broke?', turnId: 't2' })
  expect(w.files.get(`${DIR}/cf-acme-api.w1.reply-to`)).toBe('cf-toolbox\x1fmaster\x1f/fleet\n')
  expect(w.files.get(`${DIR}/cf-acme-api.w1.reply-to.armed`)).toBe('17\nturn t2\n')
  expect(json(w, `${SPOOL}/1000-1.done`).turnId).toBe('t2')
})

test('an address that could close a quote is not armed', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', 'hi', { sock: 'cf-x"; rm', sess: 'master', dir: '/fleet' }))
  await clock.advance(500)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(w.files.has(`${DIR}/cf-acme-api.w1.reply-to`)).toBe(false)
  expect(json(w, `${SPOOL}/1000-1.done`).turnId).toBe('t1')
})

test('a claim a dead process left behind is delivered by the next one', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  w.files.set(`${SPOOL}/1000-1.taken`, JSON.stringify({ id: '1000-1', text: 'stranded' }))
  await start($)
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['stranded'])
})

// THE RELOAD THAT DELIVERED ITSELF. `/reload-plugins` handed over through the spool reloads this
// mod from inside its own command run: the old environment is dropped before that run settles
// (so its receipt is never written), and the new one starts on the same conversation. The run
// here never settles, as the dropped one never does, and the second session.start is the
// reload's. It used to find the claim, put it back, and run the reload again: a loop.
test('a command that reloads the mod mid-delivery runs once, and is receipted as ran by the reload', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.hang.add('reload-plugins')
  await start($)
  w.files.set(...entry('1000-1', '/reload-plugins'))
  await clock.advance(500)
  expect(w.commands.map(e => e.command)).toEqual(['reload-plugins'])
  await start($)                                   // the reload's own session.start
  await clock.advance(30_000)
  expect(w.commands.map(e => e.command)).toEqual(['reload-plugins'])
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ id: '1000-1', ran: '/reload-plugins' }))
  expect([...w.files.keys()].filter(f => /1000-1\.(json|taken|sent)$/.test(f))).toEqual([])
  // ...and the spool is free again: the next prompt goes through, once.
  w.files.set(...entry('2000-1', 'next'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['next'])
})

// A prompt the last process submitted is waited for, not submitted again: its turn.start, when
// it comes in the new process, still names it. A claim it never submitted goes out once, after.
test('after a restart a submitted prompt is never resubmitted, and a claim never submitted is', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(`${SPOOL}/1000-1.sent`, JSON.stringify({ id: '1000-1', text: 'already in' }))
  w.files.set(`${SPOOL}/1000-2.taken`, JSON.stringify({ id: '1000-2', text: 'never sent' }))
  await start($)
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  await $.turn.start({ text: 'already in', turnId: 't4' })
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ id: '1000-1', turnId: 't4' }))
  expect(w.files.has(`${SPOOL}/1000-1.sent`)).toBe(false)
  await $.turn.complete(complete('answer') as any)
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['never sent'])
})

// The sender's takeback (fleet-send renames a wake it gave up on) races the submit's own rename:
// whichever lands first owns it. Lost by the mod, nothing is submitted and nothing receipted.
test('a claim the sender takes back before its submit is never submitted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.takeBack = '1000-1'
  await start($)
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  await clock.advance(121_000)
  expect(w.files.has(`${SPOOL}/1000-1.done`)).toBe(false)
  w.files.set(...entry('2000-1', 'the next one'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['the next one'])
})

test('SessionEnd withdraws .ready, and the spool keeps what is waiting', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(...entry('1000-1', 'later'))
  await $.session.end({ reason: 'prompt_input_exit', sessionId: ID, resume: { id: ID } } as any)
  await clock.advance(2000)
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
  expect(w.files.has(`${SPOOL}/1000-1.json`)).toBe(true)
  expect(w.submitted).toEqual([])
})

// ── MESSAGES ────────────────────────────────────────────────────────────────
// fleet-send, run by this session's own agent, leaves <id>.say in this session's spool; the mod
// sends it with $.session.send as this session's message and answers in <id>.said. The sender
// is mid-turn by definition (it is waiting on the receipt from inside its Bash call), so the
// send must not wait for the turn to end the way a prompt does.
type Sent = { to: string; text: string; origin: any }
function sends(on: any, answer: (e: any) => any = () => ({ isDelivered: true })): Sent[] {
  const out: Sent[] = []
  on('session.send', (_$: any, e: any) => { out.push({ to: e.to, text: e.text, origin: e.origin }); return answer(e) })
  return out
}
const say = (id: string, to: string, text: string) =>
  [`${SPOOL}/${id}.say`, JSON.stringify({ id, to, text })] as const

test('a message left for this session is sent as its own, mid-turn, and receipted', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  const out = sends(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.says`)).toBe('4242\n')
  await $.turn.start({ text: 'the task in hand', turnId: 't1' })
  w.files.set(...say('1000-1', 'acme-api/master', 'item 4 conflicts with the spec: 1 or 2?'))
  await clock.advance(500)
  expect(out.map(m => [m.to, m.text])).toEqual([['acme-api/master', 'item 4 conflicts with the spec: 1 or 2?']])
  expect(out[0].origin).toEqual(expect.objectContaining({ kind: 'plugin' }))
  expect(json(w, `${SPOOL}/1000-1.said`)).toEqual({ id: '1000-1', isDelivered: true })
  expect(w.files.has(`${SPOOL}/1000-1.say`)).toBe(false)
  expect(w.files.has(`${SPOOL}/1000-1.saying`)).toBe(false)
  // Nothing else in the spool is touched while the turn runs: a prompt still waits for it.
  expect(w.submitted).toEqual([])
})

test('a send Claude Code refuses is receipted with its reason, for the sender to paste', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  sends(on, () => ({ isDelivered: false, reason: 'No agent named acme-api/master is reachable' }))
  await start($)
  w.files.set(...say('1000-1', 'acme-api/master', 'hello'))
  await clock.advance(500)
  expect(json(w, `${SPOOL}/1000-1.said`)).toEqual({ id: '1000-1', isDelivered: false, reason: 'No agent named acme-api/master is reachable' })
})

test('a message to a name outside the fleet\'s charset is refused, never handed to the host', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  const out = sends(on)
  await start($)
  w.files.set(...say('1000-1', 'uds:/tmp/x.sock', 'hello'))
  w.files.set(...say('1000-2', 'acme-api/master', '   '))
  await clock.advance(500)
  expect(out).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.said`).isDelivered).toBe(false)
  expect(json(w, `${SPOOL}/1000-2.said`).isDelivered).toBe(false)
})

test('a message the sender took back before the claim is left alone', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  const out = sends(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.unsaid`, JSON.stringify({ id: '1000-1', to: 'acme-api/master', text: 'pasted instead' }))
  await clock.advance(1000)
  expect(out).toEqual([])
  expect(w.files.has(`${SPOOL}/1000-1.said`)).toBe(false)
})

test('SessionEnd withdraws .says with .ready', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  expect(w.files.has(`${SPOOL}/.says`)).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: ID, resume: { id: ID } } as any)
  await clock.advance(1000)
  expect(w.files.has(`${SPOOL}/.says`)).toBe(false)
})

test('a host with no session bound advertises no .says, and refuses a message that reaches it', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  const out = sends(on)
  w.unbound = true
  await start($)
  expect(w.files.has(`${SPOOL}/.says`)).toBe(false)
  w.files.set(...say('1000-1', 'acme-api/master', 'hello'))
  await clock.advance(500)
  expect(out).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.said`).isDelivered).toBe(false)
})

// A message FOR this session whose sender's own mod could not send it (older than MESSAGES, or
// none): fleet-send leaves <id>.tell here instead of typing it into the box. It is submitted
// framed as this plugin's, never asUser, and without waiting for the turn to end.
const tell = (id: string, from: string, text: string) =>
  [`${SPOOL}/${id}.tell`, JSON.stringify({ id, from, text })] as const

test('a message its sender could not send is handed to this conversation framed, mid-turn, and receipted', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.tells`)).toBe('4242\n')
  await $.turn.start({ text: 'the task in hand', turnId: 't1' })
  w.files.set(...tell('1000-1', 'acme-api/w1', 'PASS #12: the toolbox flags are green'))
  await clock.advance(500)
  expect(w.submitted.length).toBe(1)
  const s = w.submitted[0] as any
  expect(s.asUser).toBeUndefined()
  expect(s.wait).toBe(false)
  expect(s.text).toContain('A message from acme-api/w1, another agent in this fleet, not typed by the owner')
  expect(s.text.endsWith('PASS #12: the toolbox flags are green')).toBe(true)
  expect(json(w, `${SPOOL}/1000-1.told`)).toEqual({ id: '1000-1', isDelivered: true })
  expect(w.files.has(`${SPOOL}/1000-1.tell`)).toBe(false)
  expect(w.files.has(`${SPOOL}/1000-1.telling`)).toBe(false)
})

test('a message for this session with no sender name, or a host with no session, is refused, never submitted', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(...tell('1000-1', 'uds:/tmp/x.sock', 'hello'))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.told`).isDelivered).toBe(false)
})

test('a host with no session bound advertises no .tells', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  w.unbound = true
  await start($)
  expect(w.files.has(`${SPOOL}/.tells`)).toBe(false)
  w.files.set(...tell('1000-1', 'acme-api/w1', 'hello'))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.told`).isDelivered).toBe(false)
})

// ── A HOST WITH NO SESSION ──────────────────────────────────────────────────
// Claude Code moves a session that waits out a usage limit into its background daemon, and
// the mod loads in that host with no session bound: every submit was refused, every refusal
// went into a receipt, and the fleet's wake, a lead's dispatch and the owner's Telegram
// message were each reported "not delivered" while the pane would have taken them.
test('a host with no session bound never advertises delivery, and hands back what reaches it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.unbound = true
  await start($)
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(false)
  // A sender that read a .ready from before this process still finds its prompt handed back
  // at once, whole and marked as never submitted, not left to its claim window.
  w.files.set(...entry('1000-1', 'the limit has reset, carry on'))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  const r = json(w, `${SPOOL}/1000-1.done`)
  expect(r).toEqual(expect.objectContaining({ id: '1000-1', submitted: false, head: 'the limit has reset, carry on' }))
  expect(r.error).toContain('no session to submit into')
  expect(w.files.has(`${SPOOL}/1000-1.taken`)).toBe(false)
  // ...handed back from the claim, never taken as far as a submit.
  expect(w.runs.some(a => a[0] === 'mv' && String(a[a.length - 1]).endsWith('/1000-1.sent'))).toBe(false)
})

test('a submit the host refuses for want of a session withdraws .ready and receipts it not submitted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  w.unbound = true                         // the conversation moved to a background host
  w.files.set(...entry('1000-1', 'wake up'))
  w.files.set(...entry('2000-1', '/some-skill next'))
  await clock.advance(500)
  const r = json(w, `${SPOOL}/1000-1.done`)
  expect(r.submitted).toBe(false)
  expect(r.error).toContain('prompt.submit')
  expect(r.head).toBe('wake up')
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(false)
  // The advertisement went before the receipt: a sender woken by the receipt finds no .ready.
  const rmReady = w.runs.findIndex(a => a[0] === 'rm' && a.includes(`${SPOOL}/.ready`))
  const moveDone = w.runs.findIndex(a => a[0] === 'mv' && String(a[a.length - 1]).endsWith('/1000-1.done'))
  expect(rmReady).toBeGreaterThan(-1)
  expect(moveDone).toBeGreaterThan(rmReady)
  // What was already waiting is handed back the same way, a command included: not run.
  await clock.advance(500)
  expect(json(w, `${SPOOL}/2000-1.done`)).toEqual(expect.objectContaining({ submitted: false, head: '/some-skill next' }))
  expect(w.commands).toEqual([])
  expect(w.submitted).toEqual([])
  // Bound again (a host that only lacked a session for a while): it advertises and delivers.
  w.unbound = false
  await clock.advance(10_500)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  expect(w.files.get(`${SPOOL}/.drafts`)).toBe('4242\n')
  w.files.set(...entry('3000-1', 'back again'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['back again'])
})

test('a .ready another process wrote is not this one\'s to withdraw', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.unbound = true
  w.files.set(`${SPOOL}/.ready`, '777\n')
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  expect(json(w, `${SPOOL}/1000-1.done`).submitted).toBe(false)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('777\n')
})

test('any other refusal of a submit is reported as before, and the mod goes on advertising', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  // Refused with the host's HooksError in a process that HAS a session (a held turn, a bad
  // argument): command.list answers, so this is no background host and nothing is marked.
  w.refuse = true
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  const r = json(w, `${SPOOL}/1000-1.done`)
  expect(r.error).toContain('prompt.submit')
  expect('submitted' in r).toBe(false)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  expect(w.files.get(`${SPOOL}/.drafts`)).toBe('4242\n')
  // ...and the next prompt is still taken, not handed back.
  w.refuse = false
  w.files.set(...entry('2000-1', 'again'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['again'])
})

// ── THE REPL THAT HANDED ITS CONVERSATION OFF ───────────────────────────────
// A move to the background leaves a second mod on the slot: the one in the REPL whose pane is now
// only the background host's screen. It started with a session, advertised, and delivered; then
// its screen gave the conversation away and the binding went with it, and no hook said so. Seen
// live: it took the next prompt and bounced it, as the host had. Read in the shipped 2.1.336,
// `$.command.list` passes the same gate as `$.prompt.submit` (the bound session's commands, never
// the screen's), so the REPL fails the probe too, at the moment its submit is refused.
test('the REPL that handed its conversation off withdraws at its first refused submit, asking the gate then', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  w.files.set(...entry('1000-1', 'an ordinary prompt'))
  await clock.advance(500)
  await $.turn.start({ text: 'an ordinary prompt', turnId: 't1' })
  await $.turn.complete(complete('answer') as any)
  await clock.advance(60_000)
  const asked = w.lists
  w.unbound = true                         // the hand-off: nothing tells the mod
  w.files.set(...entry('2000-1', 'from the phone'))
  await clock.advance(500)
  const r = json(w, `${SPOOL}/2000-1.done`)
  expect(r).toEqual(expect.objectContaining({ id: '2000-1', submitted: false, head: 'from the phone' }))
  // Asked at the refusal, not remembered from a start that had a session.
  expect(w.lists).toBeGreaterThan(asked)
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(false)
  expect(w.submitted.map(e => e.text)).toEqual(['an ordinary prompt'])
})

// Its hooks can start again after the hand-off (a reload in that REPL). The start finds no session
// and writes no `.ready`, but the one its first start wrote names the same pid, so a sender takes
// it for a target: every send would be claimed only to be handed back. It is taken back at start.
test('a process whose hooks start again after the hand-off takes back the .ready it left, and only its own', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  expect(w.files.get(`${SPOOL}/.drafts`)).toBe('4242\n')
  w.unbound = true
  await start($)
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(false)
  // Another process's advertisement is that process's to withdraw.
  w.files.set(`${SPOOL}/.ready`, '777\n')
  await start($)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('777\n')
  // A sender that read a .ready a moment before still has its prompt handed back at once.
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ submitted: false, head: 'wake up' }))
  expect(w.submitted).toEqual([])
})

// THE OTHER DIRECTION. A bound session whose submit is lost for another reason keeps its `.ready`
// and reports the failure as before: a hook's drop is no refusal, so the gate is not even asked,
// and a refusal the gate does not confirm within its bound (a host too busy to answer) is not
// taken for a hand-off. Withdrawn there, the slot would lose its mod to one slow answer.
test('a submit lost for another reason keeps .ready: a hook\'s drop, and a refusal the gate does not confirm', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const asked = w.lists
  w.drop = 'refused by a hook'
  w.files.set(...entry('1000-1', 'wake up'))
  await clock.advance(500)
  const d = json(w, `${SPOOL}/1000-1.done`)
  expect(d).toEqual(expect.objectContaining({ id: '1000-1', dropped: 'refused by a hook', head: 'wake up' }))
  expect('submitted' in d).toBe(false)
  expect(w.lists).toBe(asked)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  w.drop = ''
  w.refuse = true
  w.listHang = true
  w.files.set(...entry('2000-1', 'again'))
  await clock.advance(500)
  await clock.advance(2_000)
  const r = json(w, `${SPOOL}/2000-1.done`)
  expect(r.error).toContain('prompt.submit')
  expect('submitted' in r).toBe(false)
  expect(w.files.get(`${SPOOL}/.ready`)).toBe('4242\n')
  expect(w.files.get(`${SPOOL}/.drafts`)).toBe('4242\n')
  // ...and it goes on taking prompts.
  w.refuse = false
  w.listHang = false
  w.files.set(...entry('3000-1', 'third'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['third'])
})

test('the host\'s refusal is read by its shape, never by its words', () => {
  const words = 'ghostfleet: $.prompt.submit is not available in this mode: no session is bound in this process'
  expect(hostRefusal(Object.assign(new Error(words), { name: 'HooksError' }))).toBe(true)
  expect(hostRefusal(new Error(words))).toBe(false)
  expect(hostRefusal(words)).toBe(false)
  expect(hostRefusal(null)).toBe(false)
})

test('a draft asked of a host with no session is answered with why, never an empty box', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  const b = box(on, '')
  w.unbound = true
  await start($)
  w.files.set(`${SPOOL}/1000-1.draftq`, '')
  w.files.set(`${SPOOL}/2000-1.fillq`, JSON.stringify({ text: 'saved words', cursor: 3 }))
  await clock.advance(500)
  expect(json(w, `${SPOOL}/1000-1.draft`).error).toContain('no session to submit into')
  expect(json(w, `${SPOOL}/2000-1.filled`)).toEqual(expect.objectContaining({ isFilled: false }))
  expect(json(w, `${SPOOL}/2000-1.filled`).why).toContain('no session to submit into')
  expect(b.fills).toEqual([])
})

// ── THE DRAFT ───────────────────────────────────────────────────────────────
// bin/fleet-hibernate saves what is typed before a sleep and puts it back on wake, through
// lib/draft-relay.mjs and this spool. The bytes are the point: several lines, a character
// outside ASCII, a tab, and a trailing space, which are exactly what a screen capture loses.
const DRAFT = 'first line  \nsegunda línea — ñandú 🚀\n\tindented, then a trailing space '
function box(on: any, text = '') {
  const b = { text, cursor: text.length, fills: [] as any[] }
  on('prompt.read', () => ({ value: { text: b.text, cursor: b.cursor } }))
  on('prompt.fill', (_$: any, e: any) => {
    b.fills.push(e); b.text = e.text; b.cursor = e.cursor ?? e.text.length
    return { isFilled: true, text: b.text, cursor: b.cursor }
  })
  return b
}

test('a draft read is answered exactly as the box holds it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  const b = box(on, DRAFT)
  b.cursor = 5
  await start($)
  expect(w.files.get(`${SPOOL}/.drafts`)).toBe('4242\n')
  w.files.set(`${SPOOL}/1000-1.draftq`, '')
  await clock.advance(500)
  expect(json(w, `${SPOOL}/1000-1.draft`)).toEqual({ text: DRAFT, cursor: 5 })
  expect(w.files.has(`${SPOOL}/1000-1.draftq`)).toBe(false)
  // never a prompt: nothing was submitted, and the box is as it was
  expect(w.submitted).toEqual([])
  expect(b.text).toBe(DRAFT)
})

test('a saved draft goes back into an empty box byte for byte, and the answer is the box read back', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  const b = box(on)
  await start($)
  w.files.set(`${SPOOL}/2000-1.fillq`, JSON.stringify({ text: DRAFT, cursor: 7 }))
  await clock.advance(500)
  expect(b.fills.map(e => [e.text, e.mode, e.cursor])).toEqual([[DRAFT, 'replace', 7]])
  expect(b.text).toBe(DRAFT)
  expect(json(w, `${SPOOL}/2000-1.filled`)).toEqual({ isFilled: true, text: DRAFT, cursor: 7 })
  expect(w.files.has(`${SPOOL}/2000-1.fillq`)).toBe(false)
  expect(w.submitted).toEqual([])
})

test('a fill never writes over what somebody has started typing, and a repeat finds its own words', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  const b = box(on, 'typed first')
  await start($)
  w.files.set(`${SPOOL}/3000-1.fillq`, JSON.stringify({ text: DRAFT, cursor: 0 }))
  await clock.advance(500)
  expect(b.fills).toEqual([])
  expect(b.text).toBe('typed first')
  expect(json(w, `${SPOOL}/3000-1.filled`)).toEqual(expect.objectContaining({ isFilled: false, text: 'typed first', why: 'the prompt box already holds something else' }))
  b.text = DRAFT
  w.files.set(`${SPOOL}/3000-2.fillq`, JSON.stringify({ text: DRAFT, cursor: 0 }))
  await clock.advance(500)
  expect(b.fills).toEqual([])
  expect(json(w, `${SPOOL}/3000-2.filled`)).toEqual(expect.objectContaining({ isFilled: true, text: DRAFT }))
})

test('SessionEnd withdraws .drafts with .ready', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  box(on)
  await start($)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: ID, resume: { id: ID } } as any)
  await clock.advance(2000)
  expect(w.files.has(`${SPOOL}/.drafts`)).toBe(false)
  expect(w.files.has(`${SPOOL}/.ready`)).toBe(false)
})

// A PROMPT HANDED INTO JARVIS'S MASTER IS THE FLEET TALKING, and it is marked as such HERE, in
// the session that receives it, under the HOME its own event hook reads. fleet-send marked it
// in the SENDER's home, and a sender whose HOME was not Jarvis's (a test run that redirected
// it) left every one of its "ok"s to be read as the owner's yes. Marked before the submit,
// because the hook that consumes the mark runs on that submit. Not in any other session.
const JMARK = '/home/u/.config/ghostfleet/jarvis'
const delivered = (w: World) => w.order.filter(o => o.startsWith('fleet-jarvis delivered'))

test('a prompt it delivers into Jarvis\'s master is marked as the fleet\'s before it is submitted', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {}, { ...BASE, sock: 'cf-jarvis', slot: 'master' })
  w.files.set(JMARK, 'name=jarvis\nsock=cf-jarvis\n')
  await start($)
  w.files.set(...entry('1000-1', 'ok'))
  await clock.advance(500)
  expect(delivered(w)).toEqual(['fleet-jarvis delivered <ok'])
  expect(w.order.indexOf('fleet-jarvis delivered <ok')).toBeLessThan(w.order.indexOf('submit ok'))
})

// Unmarked, an agent's words go on file as the owner's: so no mark is no submit, and the sender is told
// nothing was submitted, which is what makes it paste them with a mark of its own.
test('...and one that cannot be marked is handed back, not submitted', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {}, { ...BASE, sock: 'cf-jarvis', slot: 'master' })
  w.files.set(JMARK, 'name=jarvis\nsock=cf-jarvis\n')
  w.files.set('/mark-fails', '1')
  await start($)
  w.files.set(...entry('1000-1', 'ok'))
  await clock.advance(500)
  expect(w.submitted).toEqual([])
  expect(json(w, `${SPOOL}/1000-1.done`)).toEqual(expect.objectContaining({ submitted: false, head: 'ok' }))
  // ...and it does not hold up the next one.
  w.files.delete('/mark-fails')
  w.files.set(...entry('2000-1', 'the next'))
  await clock.advance(1000)
  expect(w.submitted.map(e => e.text)).toEqual(['the next'])
})

test('...and not into a worker of Jarvis\'s own fleet', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {}, { ...BASE, sock: 'cf-jarvis', slot: 'w1' })
  w.files.set(JMARK, 'name=jarvis\nsock=cf-jarvis\n')
  await start($)
  w.files.set(...entry('1000-1', 'ok'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['ok'])
  expect(delivered(w)).toEqual([])
})

test('...a Jarvis switched off is no Jarvis', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, {}, { ...BASE, sock: 'cf-jarvis', slot: 'master' })
  w.files.set(JMARK, 'name=jarvis\nsock=cf-jarvis\n')
  w.files.set(`${JMARK}.enabled`, 'off\n')
  await start($)
  w.files.set(...entry('1000-1', 'ok'))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['ok'])
  expect(delivered(w)).toEqual([])
})
