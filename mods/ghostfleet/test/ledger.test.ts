// The LEDGER section against the engine (`claude plugin test mods/ghostfleet`): every
// request becomes an item, one judge call per answered turn closes what the final text
// addressed, and what is left gets ONE re-prompt, never a second, never after an Esc.
import { test, expect, mock } from 'claude-code/testing'
import { upgradeForYou, parseLedger, askOwner, emptyLedger, listing, answerFromView, settlePerson, requestAsks, turnQuestions, ownerAnswers } from '../hooks/ledger.js'

const DIR = '/fleet'
const ID = 'sess-1'
const FILE = `${DIR}/${ID}.json`
const LEDGER = `${DIR}/${ID}.ledger`
const SPOOL = `${DIR}/${ID}.handoff`
const BASE = { session_id: ID, sock: 'cf-acme-api', slot: 'w1', status: 'idle', ts: 1, cwd: '/w/acme-api' }

type Judge = (prompt: string, call?: any) => any
type World = {
  files: Map<string, string>; submitted: any[]; judged: string[]; judge: Judge; surfaces: string[]; registered: string[]
  // what the model received: user messages in the transcript (null: messages() unavailable)
  heard: string[] | null
  unreadable: Set<string>
  tools: any[]
  // a submit the session refuses ({ drop }); directories listed as given; real paths by fs.stat
  refuse: boolean
  lists: Record<string, any[]>
  real: Record<string, string>
  // the whole transcript, both sides, when a test needs the agent's own messages (else `heard`)
  transcript?: any[]
  // every argv the mod ran, and a fleet-send that fails (its exit code) when set
  ran: string[][]
  sendFails?: number
}

// What the judge model would answer: every item it is shown, with the status `status(id)`.
const verdict = (status: (id: string) => string, promises: string[] = []) => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: status(id), reason: 'r' })), promises }), usage: {} }
}

function world(on: any, env: Record<string, string> = {}): World {
  const w: World = { files: new Map(), submitted: [], judged: [], judge: verdict(() => 'open'), surfaces: ['terminal'], registered: [], heard: [], unreadable: new Set(), tools: [], refuse: false, lists: {}, real: {}, ran: [] }
  w.files.set(FILE, JSON.stringify(BASE))
  mock.env(on, { CLAUDE_FLEET_DIR: DIR, HOME: '/home/u', ...env })
  on('session.id', () => ({ value: ID }))
  on('session.turns', () => ({ value: 0 }))
  on('session.surfaces', () => ({ value: w.surfaces }))
  on('session.messages', () => {
    if (w.heard === null) throw new Error('no transcript')
    if (w.transcript) return { value: w.transcript }
    return { value: w.heard.map(text => ({ role: 'user', text, toolUses: [] })) }
  })
  on('fs.exists', (_$: any, e: any) => ({ value: w.files.has(e.path) }))
  on('fs.read', (_$: any, e: any) => {
    if (w.unreadable.has(e.path)) throw new Error(`EACCES ${e.path}`)
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_$: any, e: any) => { w.files.set(e.path, e.text); return { value: undefined } })
  on('fs.stat', (_$: any, e: any) => {
    if (!(e.path in w.real)) throw new Error(`ENOENT ${e.path}`)
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: w.real[e.path] } }
  })
  on('fs.list', (_$: any, e: any) => {
    if (w.lists[e.path]) return { value: w.lists[e.path] }
    const pre = `${e.path}/`
    const names = [...w.files.keys()].filter(f => f.startsWith(pre) && !f.slice(pre.length).includes('/'))
    return { value: names.map(f => ({ name: f.slice(pre.length), kind: 'file', size: 1 })) }
  })
  on('process.run', (_$: any, e: any) => {
    const argv = [...e.argv]
    w.ran.push(argv)
    let exitCode = 0
    if (String(argv[0]).endsWith('/fleet-send') && w.sendFails) exitCode = w.sendFails
    if (argv[0] === 'mv') {
      const [src, dst] = argv.slice(-2)
      if (w.files.has(src)) { w.files.set(dst, w.files.get(src) ?? ''); w.files.delete(src) } else exitCode = 1
    }
    if (argv[0] === 'rm') for (const f of argv.slice(2)) w.files.delete(f)
    const stdout = argv[0] === '/bin/sh' ? '4242\n' : argv[0] === 'tmux' ? 'w1\n' : ''
    return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('model.complete', async (_$: any, e: any) => { w.judged.push(e.prompt); return { value: await w.judge(e.prompt, e) } })
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_$: any, e: any) => { if (w.refuse) return { drop: 'refused' }; w.submitted.push(e); return { text: e.text } })
  on('command.register', (_$: any, e: any) => { w.registered.push(e.name); return { value: { command: e.name } } })
  // A session is bound here: delivery asks the host through command.list before it advertises
  // (register.js, DELIVERY), and an op with no answer reads as a background host's refusal.
  on('command.list', () => ({ value: [] }))
  on('tool.register', (_$: any, e: any) => { w.tools.push(e); return { value: { tool: `mcp__ghostfleet__${e.name}` } } })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  // The engine's own AbovePrompt, empty: the band always passes the slot on (band.test.ts).
  on('ui.render', ($: any, e: any) => { const { Box } = $.ui.resolve(e); return h(Box, {}) })
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  // The model's side of a step: what the step's response said, as the engine returns it.
  on('turn.step', async function* (_$: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: e.model, toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return w
}

const start = ($: any) => $.session.start({ cwd: '/w/acme-api', surface: null, isInteractive: true })
const book = (w: World) => JSON.parse(w.files.get(LEDGER) ?? 'null')
const rec = (w: World) => JSON.parse(w.files.get(FILE) ?? 'null')
// A message the person typed: idle (no turnId) or over a running turn.
const type = ($: any, text: string, turnId?: string) =>
  $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false, ...(turnId ? { turnId } : {}) } as any)
const done = (turnId: string, answer: string, extra: object = {}) =>
  ({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer', ...extra }) as any
// The judge runs after turn.complete resolved, unawaited: let it finish.
const settle = async (clock: any) => { for (let i = 0; i < 6; i++) await clock.advance(10) }
// One model step of a turn that wrote `text` ('' for a step that only called tools). The
// stub beneath answers with the text it is handed, carried in `model`.
const step = async ($: any, turnId: string, index: number, text: string, extra: object = {}) => {
  const s = $.turn.step({ turnId, index, model: text, messageCount: 1, ...extra } as any)
  for await (const _ of s) { /* drained */ }
  return s.result
}
// The re-prompts the gate sent: the mod's own framed submits, not the test's typing.
// ledger.js GATE_COOLDOWN_MS, and a little: two re-prompts are never closer than that.
const COOLDOWN = 5 * 60_000 + 1000
const nags = (w: World) => w.submitted.filter(e => e.origin?.kind === 'plugin' && !e.origin?.asUser)

test('a task and two messages typed mid-turn are three items, owed on the record and the band once their turn leaves them open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  await type($, 'also bump the version', 't1')
  await type($, 'and add a changelog line', 't1')
  const l = book(w)
  expect(l.items.map((i: any) => [i.id, i.state, i.source, i.turnId ?? '', Boolean(i.inTurn)])).toEqual([
    ['1', 'open', 'user', 't1', true], ['2', 'open', 'user', 't1', true], ['3', 'open', 'user', 't1', true],
  ])
  // inside their turn: nothing owed yet
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0, promises: 0 }))
  w.heard = ['fix the login redirect', 'also bump the version', 'and add a changelog line']
  await $.turn.complete(done('t1', 'Looked at something else.'))
  await settle(clock)
  expect(book(w).items.some((i: any) => i.inTurn)).toBe(false)
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 3, promises: 0 }))
  await clock.advance(10)
  const ui = await $.ui.mount({ plugin: 'ghostfleet', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: true, maxRows: 6, bodyColumns: 100, scroll: { offset: 0, bodyRows: 5 } } } as any)
  const text = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('')
  expect(text).toContain('ledger · 3 open · oldest')
  expect(text).toContain('fix the login redirect')
  await ui.unmount()
})

test('a ledger that cannot be read is left alone, never written over as empty', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  const kept = w.files.get(LEDGER)
  expect(kept).toContain('fix the login redirect')
  w.unreadable.add(LEDGER)
  await type($, 'also bump the version')
  expect(w.files.get(LEDGER)).toBe(kept)
})

test('slash commands are not requests', async ($, on) => {
  mock.clock(on)
  const w = world(on)
  await start($)
  await type($, '/fleet')
  expect(book(w)?.items ?? []).toEqual([])
})

test('the judge closes what the answer addressed; ONE re-prompt for the rest, and no second', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  await type($, 'also bump the version', 't1')
  await type($, 'and add a changelog line', 't1')
  w.heard = ['fix the login redirect', 'also bump the version', 'and add a changelog line']
  w.judge = verdict(id => (id === '3' ? 'open' : id === '2' ? 'not-done' : 'done'))
  await $.turn.complete(done('t1', 'Fixed the redirect. Did not bump the version: it is release-managed.'))
  await settle(clock)
  expect(w.judged.length).toBe(1)
  expect(book(w).items.map((i: any) => i.state)).toEqual(['done', 'not-done', 'open'])
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('3. "and add a changelog line"')
  expect(nags(w)[0].text).not.toContain('login redirect')
  // the re-prompt is not an item of its own
  expect(book(w).items.length).toBe(3)
  expect(book(w).items[2].gated).toBe(true)
  // its turn ignores the item again: judged, still open, never re-prompted
  await $.turn.start({ text: nags(w)[0].text, turnId: 't2' })
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t2', 'Looking at other things.'))
  await settle(clock)
  expect(w.judged.length).toBe(2)
  expect(nags(w).length).toBe(1)
  expect(book(w).items[2].state).toBe('open')
})

test('a queued message pulled back out of the queue (Up) is dropped, not nagged about', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'write a haiku about rain')
  await $.turn.start({ text: 'write a haiku about rain', turnId: 't1' })
  await type($, 'also list ten primes', 't1')
  w.heard = ['write a haiku about rain']          // the second never reached the model
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await $.turn.complete(done('t1', 'Soft patter on leaves...'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(book(w).items.map((i: any) => i.text)).toEqual(['write a haiku about rain'])
  // and with no way to read what the model received, a queued item is not nagged about either
  await type($, 'and a limerick', 't1')
  w.heard = null
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(done('t2', 'Done.'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(book(w).items.length).toBe(2)
})

test('an Esc mid-turn: no judge call, no re-prompt', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  await $.turn.complete({ ...done('t1', ''), reason: 'aborted', isAborted: true })
  await settle(clock)
  expect(w.judged).toEqual([])
  expect(nags(w)).toEqual([])
  expect(book(w).items[0].state).toBe('open')
})

test('a subagent finishing, and a headless session, never judge', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  await $.turn.complete(done('t1', 'subagent report', { agentId: 'agent-7' }))
  await settle(clock)
  expect(w.judged).toEqual([])
  w.surfaces = []
  await $.turn.complete(done('t1', 'done'))
  await settle(clock)
  expect(w.judged).toEqual([])
  expect(nags(w)).toEqual([])
})

test('a judge that fails fails OPEN: nothing closes, nothing is re-prompted, the failure is kept', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  w.judge = () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: {} })
  await $.turn.complete(done('t1', 'Refactored.'))
  await settle(clock)
  expect(w.judged.length).toBe(1)
  expect(book(w).items[0].state).toBe('open')
  expect(book(w).judge).toEqual(expect.objectContaining({ ok: false }))
  expect(nags(w)).toEqual([])
  // a reply that is not the JSON asked for is a failure too
  w.judge = () => ({ isAnswered: true, text: 'Sure! Item 1 looks done.', usage: {} })
  await $.turn.complete(done('t1', 'Refactored.'))
  await settle(clock)
  expect(book(w).items[0].state).toBe('open')
  expect(nags(w)).toEqual([])
})

// WHAT THE JUDGE COSTS (ledger.js countJudge). `judge` is the last judged turn only; `judged`
// sums every one, so a fleet's judge spend can be counted. Tokens only from calls that
// reported usage: a host that reports none reads as unreported, never as zero cost.
test('every judged turn adds to running totals: calls, failures, items, and the tokens the host reported', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  w.judge = (prompt: string) => ({ ...verdict(() => 'open')(prompt), usage: { input_tokens: 900, output_tokens: 40 } })
  await $.turn.complete(done('t1', 'Started on it.'))
  await settle(clock)
  expect(book(w).judged).toEqual({ since: 1_000_000, at: 1_000_000, turns: 1, calls: 1, failedCalls: 0, items: 1, reported: 1, inputTokens: 900, outputTokens: 40 })
  await clock.advance(60_000)
  w.judge = () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: { input_tokens: 0, output_tokens: 0 } })
  await $.turn.complete(done('t1', 'Still on it.'))
  await settle(clock)
  await clock.advance(60_000)
  w.judge = (prompt: string) => { const r: any = verdict(() => 'done')(prompt); delete r.usage; return r }
  await $.turn.complete(done('t1', 'Refactored: the parser is one pass now.'))
  await settle(clock)
  const j = book(w).judged
  expect([j.turns, j.calls, j.failedCalls, j.items, j.reported, j.inputTokens, j.outputTokens]).toEqual([3, 3, 1, 2, 2, 900, 40])
  expect(j.since).toBe(1_000_000)
  // the last result is still the last result
  expect(book(w).judge).toEqual(expect.objectContaining({ ok: true, items: 1, calls: 1 }))
})

// A SESSION RESUMED UNDER ANOTHER PROFILE (ledger.js adoptLedger). Its ledger in the other
// profile's fleet dir holds what it still owed; the mod brings that here once and leaves the
// old file with nothing open. A fleet dir that is THIS one through a link is never "another".
test('what a session owed under another profile is brought here and marked moved there; a link to this dir is not another profile', async ($, on) => {
  const clock = mock.clock(on, { now: 9_000_000 })
  const w = world(on, { HOME: '/home/u' })
  const OTHER = `/home/u/.claude/fleet/${ID}.ledger`
  const ALIAS = `/home/u/.claude-alias/fleet/${ID}.ledger`
  const item = (id: string, text: string, state: string, source: string, at: number, extra: object = {}) =>
    ({ id, text, at, state, source, prompt: 1, ...extra })
  // the old file: a brief it shares with this one (copied with the transcript), a closed ask,
  // and a question waiting on the person that this file never had
  w.files.set(OTHER, JSON.stringify({ v: 1, seq: 3, items: [
    item('1', 'add the acme-api export endpoint', 'open', 'fleet', 1_000),
    item('2', 'rename the flag', 'done', 'user', 2_000),
    item('3', 'which branch holds the export?', 'waiting', 'user', 3_000, { progress: { at: 3_500, reason: 'waits on the person' } }),
  ] }))
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 2, items: [
    item('1', 'add the acme-api export endpoint', 'open', 'fleet', 1_000),
    item('2', 'check the toolbox CI', 'open', 'user', 8_000_000),
  ] }))
  // the same dir reached through a link: its "file" is this one, and must be left alone
  const SELF = JSON.stringify({ v: 1, seq: 1, items: [item('1', 'look at the billing-svc logs', 'open', 'user', 5_000)] })
  w.files.set(ALIAS, SELF)
  w.real = { '/fleet': '/fleet', '/home/u/.claude/fleet': '/home/u/.claude/fleet', '/home/u/.claude-alias/fleet': '/fleet' }
  w.lists['/home/u'] = [{ name: '.claude', kind: 'dir' }, { name: '.claude-alias', kind: 'other', isLink: true }, { name: '.claude.json', kind: 'file' }, { name: 'Documents', kind: 'dir' }]
  await start($)
  await settle(clock)
  const here = book(w).items
  expect(here.map((i: any) => [i.id, i.text, i.state, i.source])).toEqual([
    ['1', 'add the acme-api export endpoint', 'open', 'fleet'],
    ['2', 'check the toolbox CI', 'open', 'user'],
    ['3', 'which branch holds the export?', 'waiting', 'user'],
  ])
  expect(here[2]).toEqual(expect.objectContaining({ at: 3_000, movedFrom: { dir: '/home/u/.claude/fleet', id: '3' }, progress: { at: 3_500, reason: 'waits on the person' } }))
  expect(here[2].prompt).toBeUndefined()
  const old = JSON.parse(w.files.get(OTHER) ?? 'null').items
  expect(old.map((i: any) => [i.id, i.state, i.movedTo?.id])).toEqual([['1', 'moved', '1'], ['2', 'done', undefined], ['3', 'moved', '3']])
  expect(old[0].movedTo.dir).toBe('/fleet')
  expect(w.files.get(ALIAS)).toBe(SELF)
  expect([...w.files.keys()].filter(f => f.includes('.moved.tmp'))).toEqual([])
})

// WHAT CAME WITH A COPIED CONVERSATION (ledger.js reviewNote): said on a tool result, since a turn
// the fleet starts has no other place for a note, once however many turns follow, and closing nothing.
test('items that came with a copied conversation are offered for review once, and none is closed', async ($, on) => {
  const clock = mock.clock(on, { now: 9_000_000 })
  const w = world(on)
  on('tool.call', () => ({ result: 'read' }) as any)
  const item = (id: string, text: string, state: string, more: object = {}) => ({ id, text, at: 8_000_000, state, source: 'user', ...more })
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 5, review: { at: 8_500_000, ids: ['2', '3', '5'] }, items: [
    item('1', 'check the toolbox CI', 'open'), item('2', 'add the acme-api export endpoint', 'open'),
    item('3', 'which branch holds the export?', 'waiting', { context: 'the acme-web release' }), item('4', 'rename the flag', 'open'),
    item('5', 'tidy the scratch folder', 'done'),
  ] }))
  await start($)
  const said = async (turnId: string) => {
    await $.turn.start({ text: 'go on', turnId })
    const a: any = await $.tool.call({ tool: 'Read', file_path: '/x' } as any)
    const b: any = await $.tool.call({ tool: 'Read', file_path: '/x' } as any)
    await $.turn.complete(done(turnId, 'Looked around.'))
    await settle(clock)
    return [a, b].map(r => (r.context ?? []).filter((c: string) => c.includes('from the earlier conversation')))
  }
  const [first, second] = await said('t1')
  expect(first.length).toBe(1)
  // the two still unfinished, by id: not the one closed since, nor what was this session's already
  expect(first[0]).toContain('2 items (2-3) came from the earlier conversation')
  expect(first[0]).toContain('fleet-ledger close <id> "<proof>"')
  expect(second).toEqual([])
  expect(await said('t2')).toEqual([[], []])
  expect(book(w).items.map((i: any) => [i.id, i.state])).toEqual([['1', 'open'], ['2', 'open'], ['3', 'waiting'], ['4', 'open'], ['5', 'done']])
  expect(book(w).review.toldAt).toBe(9_000_000)
})

test('a message queued behind the turn starts the next one first: no re-prompt over it', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  let answer: (v: any) => void = () => {}
  w.judge = () => new Promise(r => { answer = r })
  await $.turn.complete(done('t1', 'Halfway there.'))
  await clock.advance(10)
  await $.turn.start({ text: 'and the lexer', turnId: 't2' })
  answer(verdict(() => 'open')('1 [request'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(book(w).items[0].gated).toBeUndefined()
})

test('a queued turn that starts AND ends while the judge is out: no stale re-prompt, and its answer is judged next', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'list forty fruits')
  await $.turn.start({ text: 'list forty fruits', turnId: 't1' })
  await type($, 'and the capital of Australia', 't1')
  let answer: (v: any) => void = () => {}
  w.judge = () => new Promise(r => { answer = r })
  await $.turn.complete(done('t1', 'Apple, banana, cherry...'))
  await clock.advance(10)
  // the queued message runs as a turn of its own and is answered within the judge's call
  await $.turn.start({ text: 'and the capital of Australia', turnId: 't2' })
  await $.turn.complete(done('t2', 'Canberra.'))
  await clock.advance(10)
  w.judge = verdict(() => 'done')
  answer(verdict(id => (id === '1' ? 'done' : 'open'))('1 [x\n2 [x'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(w.judged.length).toBe(2)
  expect(w.judged[1]).toContain('Canberra.')
  expect(book(w).items.map((i: any) => i.state)).toEqual(['done', 'done'])
})

test('"I\'ll merge once CI is green" becomes a promise, shown and not gated by default', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await $.turn.start({ text: '', turnId: 't1' })
  w.judge = verdict(() => 'open', ['merge the PR once CI is green'])
  await $.turn.complete(done('t1', "PR is open. I'll merge it once CI is green."))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.source, i.text, i.state])).toEqual([['promise', 'merge the PR once CI is green', 'open']])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0, promises: 1 }))
  expect(nags(w)).toEqual([])
})

test('an answer with no promise wording and nothing open makes no judge call at all', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await $.turn.start({ text: '', turnId: 't1' })
  await $.turn.complete(done('t1', 'The tests pass.'))
  await settle(clock)
  expect(w.judged).toEqual([])
})

test('CLAUDE_FLEET_LEDGER_PROMISES=gate: a promise a later turn of the same prompt leaves open is re-prompted once', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { CLAUDE_FLEET_LEDGER_PROMISES: 'gate' })
  await start($)
  await type($, 'ship the release')
  await $.turn.start({ text: 'ship the release', turnId: 't1' })
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'), ['merge the PR once CI is green'])
  await $.turn.complete(done('t1', "Release cut. I'll merge it once CI is green."))
  await settle(clock)
  // not in the turn that made it: the promise is for later
  expect(nags(w)).toEqual([])
  w.judge = verdict(() => 'open')
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(done('t2', 'Updated the docs.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('(you said you would) "merge the PR once CI is green"')
})

test('CLAUDE_FLEET_LEDGER_GATE=off records and judges, never re-prompts', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { CLAUDE_FLEET_LEDGER_GATE: 'off' })
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  await $.turn.complete(done('t1', 'Something else.'))
  await settle(clock)
  expect(w.judged.length).toBe(1)
  expect(nags(w)).toEqual([])
})

test('CLAUDE_FLEET_LEDGER=off: no file, no record field, no command, no model call', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, { CLAUDE_FLEET_LEDGER: 'off' })
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  await $.turn.complete(done('t1', "I'll do it later."))
  await settle(clock)
  expect(w.files.has(LEDGER)).toBe(false)
  expect(rec(w).ledger).toBeUndefined()
  expect(w.registered).not.toContain('ledger')
  expect(w.judged).toEqual([])
})

test('a prompt fleet-send handed over is a fleet item', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'run the tests' }))
  await clock.advance(500)
  expect(w.submitted.map(e => e.text)).toEqual(['run the tests'])
  await $.turn.start({ text: 'run the tests', turnId: 't7' })
  expect(book(w).items.map((i: any) => [i.source, i.text, i.turnId])).toEqual([['fleet', 'run the tests', 't7']])
})

// The owner's own words from the phone reached a session as a lead's brief: `fleet`, open until
// proven, and a proof prompt for every question answered in prose (82 in 14 days). Marked as
// the owner's by the one sender that authenticated them, they are the person's.
test("the owner's words a sender marked as theirs are the person's: split into asks, judged closed, no proof prompt", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: THREE, kind: 'owner' }))
  await clock.advance(500)
  await $.turn.start({ text: THREE, turnId: 't1' })
  expect(book(w).items.map((i: any) => [i.source, i.turnId])).toEqual([['user', 't1'], ['user', 't1'], ['user', 't1']])
  w.heard = [THREE]
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t1', 'Shortened the intro, added the pricing table, and here is the preview link.'))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.state, i.closedBy])).toEqual([['done', 'judge'], ['done', 'judge'], ['done', 'judge']])
  expect(nags(w)).toEqual([])
  // the same words with no mark are a lead's brief, exactly as before: one item, held for proof
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: 'add the acme-api export endpoint' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'add the acme-api export endpoint', turnId: 't2' })
  await $.turn.complete(done('t2', 'Added the export endpoint; all done.'))
  await settle(clock)
  expect(book(w).items[3]).toEqual(expect.objectContaining({ source: 'fleet', state: 'open', answered: expect.objectContaining({ turnId: 't2' }) }))
  expect(nags(w).length).toBe(1)
  // and a mark that is neither is no mark at all
  w.files.set(`${SPOOL}/1000-3.json`, JSON.stringify({ id: '1000-3', text: 'run the billing-svc tests', kind: 'lead' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'run the billing-svc tests', turnId: 't3' })
  expect(book(w).items[4].source).toBe('fleet')
})

// A connected app's message reaches its session as an --owner delivery (lib/connect-turns.mjs),
// and so does the step that finishes an MCP sign-in for it, whose last line is the callback with
// its one-time code. Both carry the prefix the prompt hook arms the turn on, and that prefix,
// never the words, makes them the app's: no ask, no question the turn ends on, no judge of the
// owner's items, and no callback in the book. The owner's own words down the same path still are.
test("a connected app's turn delivered with --owner adds nothing to the owner's ledger; the owner's own words still do", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const ASK = '[app:acme-app t_00000000a0123456789abcdef] Which acme-api pages mention the export?'
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: ASK, kind: 'owner' }))
  await clock.advance(500)
  await $.turn.start({ text: ASK, turnId: 't1' })
  await $.turn.complete(done('t1', 'Two calls for you:\n\n1. Should acme-api drop the v1 routes?\n2. Should the migration run at night?'))
  await settle(clock)
  expect((book(w) || { items: [] }).items).toEqual([])
  const STEP = '[app-auth:acme-app t_00000000a0123456789abcdef] Finish the sign-in to acme_docs: call mcp__acme_docs__complete_authentication with the callback URL below, and do nothing else. Do not repeat the URL.\n\nhttp://localhost:47123/callback?code=c_fixture_once&state=st_fixture'
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: STEP, kind: 'owner' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: STEP, turnId: 't2' })
  await $.turn.complete(done('t2', 'Signed in.'))
  await settle(clock)
  expect((book(w) || { items: [] }).items).toEqual([])
  expect(w.files.get(LEDGER) ?? '').not.toContain('c_fixture_once')
  // ...typed or pasted rather than delivered, the same
  await type($, ASK)
  await $.turn.start({ text: ASK, turnId: 't3' })
  await $.turn.complete(done('t3', 'Two calls for you:\n\n1. Should acme-api drop the v1 routes?\n2. Should the migration run at night?'))
  await settle(clock)
  expect((book(w) || { items: [] }).items).toEqual([])
  // the direction that must still record: the owner's own words, delivered the same way
  w.files.set(`${SPOOL}/1000-3.json`, JSON.stringify({ id: '1000-3', text: 'fix the login redirect', kind: 'owner' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'fix the login redirect', turnId: 't4' })
  expect(book(w).items.map((i: any) => [i.source, i.text])).toEqual([['user', 'fix the login redirect']])
})

test('/ledger lists, closes by hand, and clears, without a turn', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await type($, 'also bump the version')
  // inside their turn they are in the count, and `all` lists them, marked
  const list = await $.command.run({ command: 'ledger', args: '' } as any)
  expect(list.text).toBe('Nothing waits on you. 2 the session is working on: /ledger all')
  const all = await $.command.run({ command: 'ledger', args: 'all' } as any)
  expect(all.text).toMatch(/1\. fix the login redirect +\(you asked \d+s ago, item 1; this turn\)/)
  expect((await $.command.run({ command: 'ledger', args: 'close 1' } as any)).text).toBe('ledger: closed 1 (“fix the login redirect”)')
  expect((await $.command.run({ command: 'ledger', args: 'close 1' } as any)).text).toBe('ledger: no open item 1')
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person' }))
  await $.command.run({ command: 'ledger', args: 'clear' } as any)
  await clock.advance(10)
  expect(rec(w).ledger.open).toBe(0)
})

// THE WHOLE TURN, NOT ITS LAST BLOCK. Measured live: a turn wrote a post in its first block,
// ran two commands, and ended "The draft is above. The publish went through…; I'm checking
// the registry until it does". turn.complete's `answer` is that last block alone, so the
// judge was shown "the draft is above" with nothing above it, kept the request open, and the
// gate re-prompted for a reply the person had just read. The stub judge answers "done" only
// when it can SEE the draft: these rows go red if the judge is handed `e.answer` again.
const DRAFT = 'acme-api 0.5.0 is out: faster startup, a new sync command, fewer dependencies.'
const LAST = "The draft is above. The publish went through: the registry accepted 0.5.0 and said it may take a few minutes to show up. I'm checking the registry until it does…"
const seesDraft = (prompt: string) => verdict(() => (prompt.includes(DRAFT) ? 'done' : 'open'))(prompt)

test('a draft written early in the turn closes the request the turn ends by pointing at', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'done now draft the post')
  await $.turn.start({ text: 'done now draft the post', turnId: 't1' })
  w.judge = seesDraft
  await step($, 't1', 0, DRAFT)
  await step($, 't1', 1, '')
  await step($, 't1', 2, '')
  await step($, 't1', 3, LAST)
  await $.turn.complete(done('t1', LAST))
  await settle(clock)
  expect(w.judged.length).toBe(1)
  // in order, labelled, the last block named as the end
  const p = w.judged[0]
  expect(p.indexOf('[block 1 of 2]')).toBeGreaterThan(-1)
  expect(p.indexOf(DRAFT)).toBeLessThan(p.indexOf(LAST))
  expect(p).toContain('the LAST block (2 of 2)')
  expect(book(w).items[0].state).toBe('done')
  expect(nags(w).length).toBe(0)
})

test('a turn whose steps were missed (a reload mid-turn) is judged on its final text: the old input, and it nags', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'done now draft the post')
  await $.turn.start({ text: 'done now draft the post', turnId: 't1' })
  w.judge = seesDraft
  await $.turn.complete(done('t1', LAST))
  await settle(clock)
  expect(w.judged[0]).not.toContain(DRAFT)
  expect(w.judged[0]).not.toContain('[block')
  expect(book(w).items[0].state).toBe('open')
  expect(nags(w).length).toBe(1)
})

test("a subagent's steps are not the main turn's text, and a turn's text is not the next turn's", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'done now draft the post')
  await $.turn.start({ text: 'done now draft the post', turnId: 't1' })
  w.judge = seesDraft
  await step($, 't1', 0, DRAFT, { agentId: 'agent-7' })
  await step($, 't1', 1, LAST)
  await $.turn.complete(done('t1', LAST))
  await settle(clock)
  expect(w.judged[0]).not.toContain(DRAFT)
  expect(book(w).items[0].state).toBe('open')
  // the next turn starts with nothing of t1's carried as its own blocks
  await type($, 'and one more line', undefined)
  await $.turn.start({ text: 'and one more line', turnId: 't2' })
  await step($, 't2', 0, 'Added.')
  await $.turn.complete(done('t2', 'Added.'))
  await settle(clock)
  const p = w.judged[1]
  expect(p.slice(p.indexOf('THIS TURN'))).not.toContain(LAST)
})

// THE PERSON'S WORDS, NOT THE PASTE. Measured live, the same session: "u see what it just did"
// + a pasted transcript (the previous turn's draft AND the gate's re-prompt) + "its like
// reminding literally the last response". The item kept the paste's first lines; the person's
// words fell past the excerpt; the judge read a pasted reminder as the request and the gate
// re-prompted it. The ITEM is what the judge is shown, so that is what these rows hold.
const REMINDER = [
  'The ghostfleet plugin sent a message:',
  '[ghostfleet ledger] One request is still open from this session:',
  '12. "done now draft the post"',
  'Finish each one now, or say for each that it is not done and why. (Asked once per item; it will not be asked again.)',
  '',
  "This is how Claude Code surfaces a prompt a plugin submits between turns — it starts this turn in the user's place. Address the message above.",
].join('\n')
const PASTED = `u see what it just did <pasted_content id="ab12">⏺ ${DRAFT}\n⏺ ${LAST}\n${REMINDER}</pasted_content id="ab12"> its like reminding literally the last response`
const itemsOf = (prompt: string) => prompt.slice(prompt.indexOf('ITEMS:'), prompt.indexOf('THIS TURN'))

test('a message that is mostly a paste is the person\'s own words, the paste set aside and marked', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, PASTED)
  await $.turn.start({ text: PASTED, turnId: 't1' })
  expect(book(w).items[0].text).toBe('u see what it just did its like reminding literally the last response [+ pasted text]')
  expect(book(w).items[0].turnId).toBe('t1')
  await step($, 't1', 0, 'Yes: the gate re-prompted a request the turn had answered. Sent a fix to a worker.')
  await $.turn.complete(done('t1', 'Yes: the gate re-prompted a request the turn had answered. Sent a fix to a worker.'))
  await settle(clock)
  const items = itemsOf(w.judged[0])
  expect(items).toContain('reminding literally the last response')
  expect(items).not.toContain(DRAFT)
  expect(items).not.toContain('[ghostfleet ledger]')
})

test('a ledger reminder quoted back is never a request: alone it is no item, inside a message it is dropped', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, REMINDER)
  await type($, `<pasted_content id="cd34">${REMINDER}</pasted_content id="cd34">`)
  expect(book(w)?.items ?? []).toEqual([])
  await type($, `${REMINDER}\nwhy did it ask this`)
  expect(book(w).items.map((i: any) => i.text)).toEqual(['why did it ask this'])
})

test('a pasted message queued mid-turn and delivered is found in the transcript: nagged, not dropped as withdrawn', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  await type($, PASTED, 't1')
  w.heard = ['fix the login redirect', PASTED]
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await $.turn.complete(done('t1', 'Fixed the redirect.'))
  await settle(clock)
  expect(book(w).items.length).toBe(2)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('reminding literally the last response')
  expect(nags(w)[0].text).not.toContain('One request is still open from this session:\n12.')
})

// ONE MESSAGE, TWO ITEMS. Measured live: a message sent, stopped with Esc before the turn
// wrote anything (which rewinds it out of the conversation and hands it back to the
// composer), then sent again with a few words added. Two prompt.submits, two items with the
// same excerpt, and the gate named both. The transcript holds the resend alone.
const RESENT = `<pasted_content id="ef56">acme-api 0.5.0 draft: faster startup, a sync command.</pasted_content id="ef56"> dont lead with the version, its more of a harness?? what do u think`

// Both below resend past RESEND_MS: inside it the resend IS the stopped item (the test above
// about one long lead session); past it, the transcript decides.
test('a message stopped before it was answered and sent again a minute later is ONE request: the rewound copy is dropped, not nagged', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, RESENT)
  await $.turn.start({ text: RESENT, turnId: 't1' })
  await $.turn.complete({ ...done('t1', ''), reason: 'aborted', isAborted: true })
  await settle(clock)
  expect(book(w).items[0].interrupted).toBe(true)
  // sent again with a word added at its end, as the live resend was: not the same words, so
  // not one item by repeatOf, and past RESEND_MS the transcript decides
  const AGAIN = `${RESENT} pls`
  await clock.advance(61_000)
  await type($, AGAIN)
  await $.turn.start({ text: AGAIN, turnId: 't2' })
  w.heard = [AGAIN]
  w.judge = verdict(() => 'open')
  await step($, 't2', 0, 'It reads more like an orchestration layer than a harness.')
  await $.turn.complete(done('t2', 'It reads more like an orchestration layer than a harness.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('One request is')
  expect(book(w).items.map((i: any) => i.id)).toEqual(['2'])
  expect(book(w).items[0].text).toContain('what do u think')
})

// THE SAME WORDS AGAIN (ledger.js repeatOf). Inside REPEAT_MS of an open item they are that
// item, counted; past it, a message of their own. Measured: 31 of 101 exact repeats in two
// weeks came within ten minutes of the first copy, each a second item for one ask.
test('the same words sent again a minute apart, the first still open, are ONE request: counted, re-prompted once', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'run the tests')
  await $.turn.start({ text: 'run the tests', turnId: 't1' })
  // stopped AFTER it started answering: the message stays in the conversation
  await $.turn.complete({ ...done('t1', 'Running…'), reason: 'aborted', isAborted: true })
  await clock.advance(61_000)
  await type($, 'run the tests')
  await $.turn.start({ text: 'run the tests', turnId: 't2' })
  w.heard = ['run the tests', 'run the tests']
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t2', 'Looking at something else.'))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.id, i.state, i.repeated, i.turnId, Boolean(i.interrupted)])).toEqual([['1', 'open', 1, 't2', false]])
  expect(book(w).items[0].at).toBe(1_000_000)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('One request is')
  expect(nags(w)[0].text).toContain('1. "run the tests"')
})

// One message, typed idle, answered with `answer`, judged.
const asked = async ($: any, clock: any, turnId: string, text: string, answer: string) => {
  await type($, text)
  await $.turn.start({ text, turnId })
  await $.turn.complete(done(turnId, answer))
  await settle(clock)
}

test('the same words more than ten minutes apart are two requests, and so are the same words after the first closed', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'open')
  await asked($, clock, 't1', 'run the tests', 'Not yet.')
  await clock.advance(10 * 60_000 + 1_000)
  await asked($, clock, 't2', 'run the tests', 'Not yet.')
  expect(book(w).items.map((i: any) => [i.id, i.state, i.repeated ?? 0])).toEqual([['1', 'open', 0], ['2', 'open', 0]])
  // inside the window again, against the NEWER copy: that one, not the first
  await clock.advance(60_000)
  await asked($, clock, 't3', 'Run the tests.', 'Not yet.')
  expect(book(w).items.map((i: any) => [i.id, i.repeated ?? 0])).toEqual([['1', 0], ['2', 1]])
  // closed, the same words a minute later are asking again
  w.judge = verdict(() => 'done')
  await asked($, clock, 't4', 'and the lint', 'Ran both: 41 pass.')
  await clock.advance(60_000)
  await asked($, clock, 't5', 'run the tests', 'Ran them again.')
  expect(book(w).items.filter((i: any) => i.text === 'run the tests').length).toBe(3)
})

test('a brief delivered twice inside ten minutes is one fleet item; a second delivery that never lands leaves the first', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const BRIEF = 'add the acme-api export endpoint and open a PR against staging'
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: BRIEF }))
  await clock.advance(500)
  await $.turn.start({ text: BRIEF, turnId: 't1' })
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Started on the endpoint.'))
  await settle(clock)
  await clock.advance(4 * 60_000)
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: BRIEF }))
  await clock.advance(500)
  await $.turn.start({ text: BRIEF, turnId: 't2' })
  expect(book(w).items.map((i: any) => [i.id, i.source, i.repeated, i.turnId])).toEqual([['1', 'fleet', 1, 't2']])
  await $.turn.complete(done('t2', 'Still on it.'))
  await settle(clock)
  // a third send the session refuses: undone, and the item it folded into stays
  w.refuse = true
  w.files.set(`${SPOOL}/1000-3.json`, JSON.stringify({ id: '1000-3', text: BRIEF }))
  await clock.advance(500)
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.id, i.state])).toEqual([['1', 'open']])
})

test('a long message with an inline paste keeps the words typed after it', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const inline = `${DRAFT} ${DRAFT} ${DRAFT} ${DRAFT} dont lead with the version, its more of a harness?? what do u think`
  await type($, inline)
  const t = book(w).items[0].text
  expect(t.length).toBeLessThanOrEqual(240)
  expect(t.startsWith(DRAFT.slice(0, 60))).toBe(true)
  expect(t.endsWith('what do u think')).toBe(true)
  await $.turn.start({ text: inline, turnId: 't1' })
  expect(book(w).items[0].turnId).toBe('t1')
})

// THE JUDGE NEVER RUNS OUT OF REPLY. Measured live: a session's ledger reached 46 open items,
// the one judge call asked for 46 verdicts within 700 tokens of reply, the reply was cut off
// before its closing brace, and the whole of it was dropped. Nothing closed, so the next turn
// asked about more items and failed the same way, and the band only showed a growing count.
// This judge answers like the model does: one object per item with a reason of a dozen
// words, cut at the call's own token budget at 2 characters a token, as measured on haiku's
// verdicts (934 characters took 589 tokens; 3,705 took 1,737).
const budgeted = (status: (id: string) => string) => (prompt: string, call: any) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  const reason = 'the agent reported this finished in its final block of the turn'
  const full = JSON.stringify({ items: ids.map(id => ({ id, status: status(id), reason })), promises: [] })
  return { isAnswered: true, text: full.slice(0, (call?.maxTokens ?? 700) * 2), usage: {} }
}
const band = async ($: any, cols = 160) => {
  const ui = await $.ui.mount({ plugin: 'ghostfleet', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: false, maxRows: 6, bodyColumns: cols, scroll: { offset: 0, bodyRows: 5 } } } as any)
  const text = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('')
  await ui.unmount()
  return text
}

test('46 open items: every verdict lands, none lost to a cut-off reply', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  for (let k = 1; k <= 46; k++) await type($, `request number ${k} for acme-api`)
  await $.turn.start({ text: '', turnId: 't1' })
  w.heard = null
  w.judge = budgeted(() => 'done')
  await $.turn.complete(done('t1', 'All of them are done.'))
  await settle(clock)
  expect(book(w).items.filter((i: any) => i.state === 'open').map((i: any) => i.id)).toEqual([])
  expect(book(w).judge).toEqual(expect.objectContaining({ ok: true, items: 46 }))
  // no call asked about more items than its reply can hold, and the newest were asked first
  for (const p of w.judged) expect([...p.matchAll(/^(\d+) \[/gm)].length).toBeLessThanOrEqual(10)
  expect(w.judged[0]).toContain('46 [request')
  expect(nags(w)).toEqual([])
})

test('a reply cut off mid-item still applies the items it finished; the rest stay open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await type($, 'also bump the version')
  await type($, 'and add a changelog line')
  await $.turn.start({ text: '', turnId: 't1' })
  w.heard = null
  const full = JSON.stringify({ items: ['3', '2', '1'].map(id => ({ id, status: 'done', reason: 'reported finished' })), promises: [] })
  const cut = full.slice(0, full.indexOf('"id":"1"') + 12)
  w.judge = () => ({ isAnswered: true, text: cut, usage: {} })
  await $.turn.complete(done('t1', 'Done with the version and the changelog.'))
  await settle(clock)
  expect(book(w).items.map((i: any) => i.state)).toEqual(['open', 'done', 'done'])
  expect(book(w).judge).toEqual(expect.objectContaining({ ok: false, why: 'reply cut off after 2 of 3 items' }))
  // a cut-off reply is a failing judge: it is shown, and nothing is re-prompted on it
  expect(nags(w)).toEqual([])
})

test('a failing judge is on the band and in /ledger; a working one clears it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await type($, 'and the lexer')
  await $.turn.start({ text: '', turnId: 't1' })
  w.heard = null
  w.judge = () => ({ isAnswered: true, text: 'Sure! Item 1 looks done.', usage: {} })
  await $.turn.complete(done('t1', 'Refactored.'))
  await settle(clock)
  expect(await band($)).toContain('/ledger · judge failing: reply was not the JSON asked for · 2 open')
  expect(await band($, 30)).toContain('judge failing')
  // the person's plain list is theirs alone; `all` and `history` say what is wrong with the rest
  expect((await $.command.run({ command: 'ledger', args: '' } as any)).text).not.toContain('FAILING')
  expect((await $.command.run({ command: 'ledger', args: 'all' } as any)).text.replace(/\s+/g, ' '))
    .toContain('The judge that closes items is FAILING: reply was not the JSON asked for')
  expect((await $.command.run({ command: 'ledger', args: 'history' } as any)).text)
    .toContain('last judge: FAILING, failed open: reply was not the JSON asked for')
  expect(rec(w).ledger.judge_failing).toBe('reply was not the JSON asked for')
  // the next judge call works: the band drops the failure, the listing says ok
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(done('t2', 'Refactored the parser.'))
  await settle(clock)
  const after = await band($)
  expect(after).toContain('/ledger · 1 open')
  expect(after).not.toContain('judge failing')
  expect((await $.command.run({ command: 'ledger', args: 'history' } as any)).text).toContain('last judge: ok, 2 items in 1 call')
  expect(rec(w).ledger.judge_failing).toBeUndefined()
})

test('a promise no judged turn addresses closes as stale after five; one addressed in time closes as done', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await $.turn.start({ text: '', turnId: 't0' })
  w.judge = verdict(() => 'open', ['merge the PR once CI is green'])
  await $.turn.complete(done('t0', "I'll merge it once CI is green."))
  await settle(clock)
  w.judge = verdict(() => 'open')
  for (let k = 1; k <= 4; k++) {
    await $.turn.start({ text: '', turnId: `t${k}` })
    await $.turn.complete(done(`t${k}`, 'Updated the docs.'))
    await settle(clock)
  }
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'open', keptOpen: 4 }))
  expect(await band($)).toContain('promise: merge the PR once CI is green')
  await $.turn.start({ text: '', turnId: 't5' })
  await $.turn.complete(done('t5', 'Updated the docs.'))
  await settle(clock)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'stale', closedBy: 'judge' }))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0, promises: 0 }))
  expect(nags(w)).toEqual([])
  // a request kept open as long is NOT closed: only promises go stale
  await type($, 'fix the login redirect')
  for (let k = 6; k <= 12; k++) {
    await $.turn.start({ text: '', turnId: `t${k}` })
    await $.turn.complete(done(`t${k}`, 'Looking at other things.'))
    await settle(clock)
  }
  expect(book(w).items[1].state).toBe('open')
  // and a promise judged done on its third turn closes as done, never stale
  w.judge = verdict(() => 'open', ['tag the release after the merge'])
  await $.turn.start({ text: '', turnId: 't13' })
  await $.turn.complete(done('t13', "I'll tag the release after the merge."))
  await settle(clock)
  const p = book(w).items.find((i: any) => i.text === 'tag the release after the merge')
  w.judge = verdict(id => (id === p.id ? 'done' : 'open'))
  await $.turn.start({ text: '', turnId: 't14' })
  await $.turn.complete(done('t14', 'Tagged it.'))
  await settle(clock)
  expect(book(w).items.find((i: any) => i.id === p.id).state).toBe('done')
})

// ONE COMMITMENT, ONE PROMISE. Measured live: four open promises were one follow-up in four
// phrasings, added on three consecutive turns, because the judge was never shown which
// promises were open and the only dedupe was exact text. And two "promises" were steps the
// agent asked the PERSON to take, read off a closing "Still waiting on you:" list.
const promised = (list: any[], status: (id: string) => string = () => 'open') => (prompt: string) =>
  ({ ...verdict(status)(prompt), text: JSON.stringify({ items: [...prompt.matchAll(/^(\d+) \[/gm)].map(m => ({ id: m[1], status: status(m[1]), reason: 'r' })), promises: list }) })
const openPromises = (w: World) => book(w).items.filter((i: any) => i.source === 'promise' && i.state === 'open')
const turn = async ($: any, clock: any, id: string, answer: string) => {
  await $.turn.start({ text: '', turnId: id })
  await $.turn.complete(done(id, answer))
  await settle(clock)
}

test('a promise the judge says restates an open one is that one, in its newer words; the judge is shown the open ones', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = promised(['merge the PR once CI is green'])
  await turn($, clock, 't1', "I'll merge the PR once CI is green.")
  w.judge = promised([{ text: 'land the change when the checks pass', by: 'agent', same: '1' }])
  await turn($, clock, 't2', "I'll land it when the checks pass.")
  expect(w.judged[1]).toContain('ALREADY OPEN PROMISES')
  expect(w.judged[1]).toContain('1: merge the PR once CI is green')
  expect(openPromises(w).map((i: any) => [i.id, i.text])).toEqual([['1', 'land the change when the checks pass']])
})

test('the same follow-up in four phrasings over three turns is one promise; three different ones stay three', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = promised(['read the ledgers after the next turns'])
  await turn($, clock, 't1', "I'll read the ledgers after the next turns.")
  w.judge = promised(['watch for re-prompt closure in acme-api and acme-web'])
  await turn($, clock, 't2', "I'll watch for re-prompt closure in acme-api and acme-web.")
  w.judge = promised(['check acme-api, acme-web, toolbox ledgers after next turns', 'read acme-api, acme-web, toolbox ledgers after next turns'])
  await turn($, clock, 't3', "I'll check the acme-api, acme-web, toolbox ledgers after the next turns.")
  expect(openPromises(w).map((i: any) => i.text)).toEqual(['read the ledgers after the next turns'])
  expect(book(w).items.find((i: any) => i.id === '2')).toEqual(expect.objectContaining({ state: 'stale', reason: 'same as promise 1' }))
  w.judge = promised(['merge the PR once CI is green', 'tag the release after the merge', 'add the changelog entry for acme-web 0.6'])
  await turn($, clock, 't4', "I'll merge once CI is green, then tag the release, and add the changelog entry.")
  expect(openPromises(w).length).toBe(4)
})

test("what the agent asks the PERSON to do is not its promise", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = promised([
    { text: 'Run npm login && npm publish', by: 'person', same: '' },
    { text: 'Type /reload-plugins between turns', by: 'person', same: '' },
    'wait for you to approve the release',
    { text: 'rerun the acme-api smoke test', by: 'agent', same: '' },
  ])
  await turn($, clock, 't1', "I'll rerun the acme-api smoke test.\n\nStill waiting on you:\n- Run npm login && npm publish\n- Type /reload-plugins between turns")
  expect(w.judged[0]).toContain('waiting on you')
  expect(w.judged[0]).toContain('"by":"agent|person|other"')
  expect(openPromises(w).map((i: any) => i.text)).toEqual(['rerun the acme-api smoke test'])
})

// THE CAP ASKS BEFORE IT CLOSES (ledger.js PROMISE_CAP). The sixth promise used to close the oldest
// on the spot, and nobody was told: 3 of one ledger's 14 stale items went that way, one still owed.
// The marking is register.js's half, so it is proved here: which note raised it, and which turn ends it.
const SIX = ['merge the PR', 'tag the release', 'publish to npm', 'update the docs site', 'rotate the deploy key', 'bump acme-web']
const RAISE = 'More than 5 open promises, so the oldest go stale when this turn ends: '
// judges no item, so neither the five-turn stale rule nor the cap closes one while they are made
const sixPromises = async ($: any, clock: any, w: World) => {
  for (const [k, p] of SIX.entries()) {
    w.judge = () => ({ isAnswered: true, text: JSON.stringify({ items: [], promises: [p] }), usage: {} })
    await turn($, clock, `p${k}`, `I'll ${p} next.`)
  }
}
const one = (w: World, id = '1') => book(w).items.find((i: any) => i.id === id)
const typedTurn = async ($: any, clock: any, id: string, text: string, answer: string) => {
  await type($, text)
  await clock.advance(5)
  await $.turn.start({ text, turnId: id })
  await clock.advance(5)
  await $.turn.complete(done(id, answer))
  await settle(clock)
}

test('a sixth promise closes none: the next note names the oldest, once, and the turn that says nothing of it closes it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await sixPromises($, clock, w)
  expect(openPromises(w).map((i: any) => i.text)).toEqual(SIX)
  expect(one(w).raised).toBeUndefined()
  // a turn that carried no note was not told, and closes none
  w.judge = verdict(() => 'open')
  await turn($, clock, 't1', 'Looked at the logs.')
  expect(openPromises(w).length).toBe(6)
  // typed over a running turn: that turn began before it was told, so its end closes none either
  await $.turn.start({ text: '', turnId: 't2' })
  await clock.advance(5)
  await type($, 'fix the login redirect', 't2')
  expect(notes(w).at(-1)).toContain(`${RAISE}1.`)
  expect(one(w)).toEqual(expect.objectContaining({ state: 'open', raised: { at: expect.any(Number) } }))
  await $.turn.complete(done('t2', 'Read the config.'))
  await settle(clock)
  expect(one(w).state).toBe('open')
  // the next turn had it, whatever is typed after says nothing more of it, and it goes with its reason
  await clock.advance(5)
  await $.turn.start({ text: 'fix the login redirect', turnId: 't3' })
  await type($, 'and bump the version', 't3')
  expect(notes(w).at(-1)).not.toContain('More than 5')
  await $.turn.complete(done('t3', 'Fixed the redirect.'))
  await settle(clock)
  expect(one(w)).toEqual(expect.objectContaining({ state: 'stale', closedBy: 'judge', reason: 'over the cap of 5 open promises: raised to the agent, and a turn ended without an answer' }))
  expect(openPromises(w).map((i: any) => i.text)).toEqual(SIX.slice(1))
  expect(nags(w).filter(e => String(e.text).includes('More than 5'))).toEqual([])
})

test('a raised promise the turn reports on stays, and is not raised again; one it finished closes as done', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await sixPromises($, clock, w)
  w.judge = verdict(id => (id === '1' ? 'in-progress' : 'done'))
  await typedTurn($, clock, 't1', 'where is the merge?', 'The PR waits for CI; the rest is done.')
  expect(notes(w).at(-1)).toContain(`${RAISE}1.`)
  expect([one(w).state, openPromises(w).length]).toEqual(['open', 1])
  await sixPromises($, clock, w)
  // six more, and the one already answered for is out of the count: the oldest of the new ones is named
  w.judge = verdict(() => 'open')
  await typedTurn($, clock, 't2', 'and the changelog?', 'Wrote the changelog.')
  expect(notes(w).at(-1)).not.toContain(`${RAISE}1.`)
  expect(one(w).state).toBe('open')
})

test('a prompt the session refused raised nothing; a delivered one raises on its first tool result, and its own turn ends it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await sixPromises($, clock, w)
  w.refuse = true
  await type($, 'fix the login redirect')
  expect(one(w).raised).toBeUndefined()
  w.refuse = false
  w.judge = verdict(() => 'open')
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'add the acme-api export endpoint' }))
  await clock.advance(500)
  await $.turn.start({ text: 'add the acme-api export endpoint', turnId: 't1' })
  expect(one(w).raised).toBeUndefined()
  await clock.advance(5)
  const first: any = await $.tool.call({ tool: ADD, text: 'and post the result' } as any)
  expect((first.context ?? []).join('\n')).toContain(`${RAISE}1.`)
  expect(one(w).raised).toEqual({ at: expect.any(Number), turnId: 't1' })
  await $.turn.complete(done('t1', 'Started on the endpoint.'))
  await settle(clock)
  expect(one(w).state).toBe('stale')
})

// ── THE HYBRID: the agent closes its own items with proof; the judge is the backup ─────────
const CLOSE = 'mcp__ghostfleet__ledger_close'
const DROP = 'mcp__ghostfleet__ledger_drop'
const ADD = 'mcp__ghostfleet__ledger_add'
const tool = async ($: any, name: string, args: object) => String(((await $.tool.call({ tool: name, ...args } as any)) as any).result)
const THREE = 'Shorten the intro to three lines. Can you add the pricing table under it? And send me the preview link when it is done.'
// The note each prompt carried to the model, as the engine beneath received it.
const notes = (w: World) => w.submitted.map(e => (e.context ?? []).join('\n'))

test('decision 1: the three tools are registered, and ledger_close needs proof and records who closed it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  expect(w.tools.map(t => t.name)).toEqual(['ledger_close', 'ledger_drop', 'ledger_add'])
  expect(w.tools[0].inputSchema.required).toEqual(['id', 'proof'])
  // the tool asks for what an ask is about, and never requires it
  expect([w.tools[2].inputSchema.required, Object.keys(w.tools[2].inputSchema.properties)]).toEqual([['text'], ['text', 'context']])
  expect(w.tools[2].description).toContain('Give its context too')
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  expect(await tool($, CLOSE, { id: '1', proof: '  ' })).toContain('proof is required')
  expect(book(w).items[0].state).toBe('open')
  expect(await tool($, CLOSE, { id: '9', proof: 'x' })).toBe('ledger: no item 9')
  expect(await tool($, CLOSE, { id: '1', proof: 'commit 1a2b3c on fix/login, test/run.sh green' })).toBe('ledger: 1 closed')
  expect(book(w).items[0]).toEqual(expect.objectContaining({
    state: 'done', closedBy: 'agent', proof: 'commit 1a2b3c on fix/login, test/run.sh green', closedTurn: 't1',
  }))
  expect(await tool($, CLOSE, { id: '1', proof: 'again' })).toBe('ledger: item 1 is already done')
  await clock.advance(10)
  expect(rec(w).ledger.open).toBe(0)
})

test('decision 1: ledger_drop needs a reason; ledger_add tracks a missed ask in the latest prompt', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  expect(await tool($, DROP, { id: '1', reason: '' })).toContain('a reason is required')
  expect(await tool($, ADD, { text: 'and add a regression test' })).toBe('ledger: tracking 2')
  expect(await tool($, DROP, { id: '1', reason: 'the person withdrew it' })).toBe('ledger: 1 dropped')
  const [a, b] = book(w).items
  expect(a).toEqual(expect.objectContaining({ state: 'dropped', closedBy: 'agent', reason: 'the person withdrew it' }))
  expect(b).toEqual(expect.objectContaining({ state: 'open', source: 'user', addedBy: 'agent', prompt: a.prompt, turnId: 't1' }))
  expect('plain' in b).toBe(false)
  // ...with what it is about, when the agent gives it
  expect(await tool($, ADD, { text: 'and tell support', context: 'The redirect sent people to the old login page. Support has 2 open tickets on it.' })).toBe('ledger: tracking 3')
  expect(book(w).items[2].plain.text).toBe('The redirect sent people to the old login page. Support has 2 open tickets on it.')
  expect(await tool($, DROP, { id: '3', reason: 'only here for its context' })).toBe('ledger: 3 dropped')
  // the added ask is the latest prompt's: the gate covers it
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Fixed the redirect.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('2. "and add a regression test"')
})

test('decision 2: the prompt carries a note of the open items by id, requests first, capped; none when nothing is open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  // a notification with nothing open: no note at all
  await $.prompt.submit({ text: 'background task finished', origin: { kind: 'task-notification' }, wait: false } as any)
  expect(notes(w)).toEqual([''])
  // a message is not noted in its own turn: the agent is about to carry it out
  await type($, THREE)
  expect(notes(w)[1]).toBe('')
  await $.turn.start({ text: THREE, turnId: 't1' })
  w.heard = [THREE]
  await $.turn.complete(done('t1', 'Looked at something else.'))
  await settle(clock)
  await type($, 'fix a')
  const note = notes(w)[notes(w).length - 1]
  expect(note.split('\n')[0]).toBe('[ghostfleet ledger: open items]')
  // the three asks its turn left open, newest first, by id; not the message it rides on
  expect(note).toContain('3 (asked): And send me the preview link when it is done.\n2 (asked): Can you add the pricing table under it?\n1 (asked): Shorten the intro to three lines.')
  expect(note).not.toContain('fix a')
  // the rule in one line, the Bash form only: no session had the tools to call (ledger.js CLI)
  expect(note).toContain('fleet-ledger close <id> "<proof>" (proof required')
  expect(note).not.toContain('mcp__ghostfleet__')
  // a promise sorts after every request, and past eight items the rest is a count
  const l = book(w)
  l.items.push({ id: '5', text: 'merge once CI is green', at: 1_000_000, state: 'open', source: 'promise' })
  l.seq = 5
  w.files.set(LEDGER, JSON.stringify(l))
  for (const t of ['fix b', 'fix c', 'fix d', 'fix e', 'fix f']) await type($, t)
  // nothing settled those (no turn ran them): past the ceiling they are owed anyway
  await clock.advance(30 * 60_000)
  await type($, 'fix g')
  const last = notes(w)[notes(w).length - 1]
  expect(last).not.toContain('fix g')
  const rows = last.split('\n').filter(r => /^\d+ \(/.test(r))
  expect(rows.length).toBe(8)
  expect(rows.every(r => r.includes('(asked)'))).toBe(true)
  expect(last).toContain('+2 more open (/ledger lists them)')
  // closed, the next notification carries nothing
  await $.command.run({ command: 'ledger', args: 'clear' } as any)
  await $.prompt.submit({ text: 'background task finished', origin: { kind: 'task-notification' }, wait: false } as any)
  expect(notes(w)[notes(w).length - 1]).toBe('')
  await clock.advance(10)
})

test('decision 3: the gate names only the latest prompt; an item from two prompts ago stays open and is never re-prompted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.heard = ['rename the config key', 'bump the version', 'write the changelog line']
  // prompt 1, stopped before its end: never gated
  await type($, 'rename the config key')
  await $.turn.start({ text: 'rename the config key', turnId: 't1' })
  await $.turn.complete({ ...done('t1', 'Renaming…'), reason: 'aborted', isAborted: true })
  await settle(clock)
  // prompt 2 and prompt 3, each answered with nothing done, past the gate's cooldown apart
  w.judge = verdict(() => 'open')
  for (const [k, t] of [[2, 'bump the version'], [3, 'write the changelog line']] as const) {
    await clock.advance(COOLDOWN)
    await type($, t)
    await $.turn.start({ text: t, turnId: `t${k}` })
    await $.turn.complete(done(`t${k}`, 'Looked around.'))
    await settle(clock)
  }
  expect(nags(w).map(n => n.text.split('\n')[1])).toEqual(['2. "bump the version"', '3. "write the changelog line"'])
  expect(book(w).items.map((i: any) => [i.id, i.state, Boolean(i.gated)])).toEqual([['1', 'open', false], ['2', 'open', true], ['3', 'open', true]])
  // and it is still on the band and in /ledger
  expect((await $.command.run({ command: 'ledger', args: 'all' } as any)).text).toContain('rename the config key')
})

test('decision 3: a message queued over a turn joins that prompt, and a fleet-delivered prompt is a prompt of its own', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.heard = ['fix the login redirect', 'also bump the version']
  w.judge = verdict(() => 'open')
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  await type($, 'also bump the version', 't1')
  await $.turn.complete(done('t1', 'Fixed it.'))
  await $.turn.start({ text: 'also bump the version', turnId: 't2' })
  await $.turn.complete(done('t2', 'Looked.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('2 requests are')
  // a fleet delivery: the gate names it, and not the two already gated
  await clock.advance(COOLDOWN)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'run the tests' }))
  await clock.advance(500)
  await $.turn.start({ text: 'run the tests', turnId: 't3' })
  await $.turn.complete(done('t3', 'Looked.'))
  await settle(clock)
  expect(nags(w).length).toBe(2)
  expect(nags(w)[1].text).toContain('One request is')
  expect(nags(w)[1].text).toContain('3. "run the tests"')
})

test('decision 4: a 3-ask prompt the agent closes with proof costs no judge call, promise wording or not', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, THREE)
  expect(book(w).items.map((i: any) => i.text)).toEqual([
    'Shorten the intro to three lines.', 'Can you add the pricing table under it?', 'And send me the preview link when it is done.',
  ])
  await $.turn.start({ text: THREE, turnId: 't1' })
  for (const [id, proof] of [['1', 'web/index.html:12, intro is 3 lines'], ['2', 'web/index.html:40, pricing table added'], ['3', 'http://localhost:4173/preview sent in the reply']])
    expect(await tool($, CLOSE, { id, proof })).toBe(`ledger: ${id} closed`)
  await $.turn.complete(done('t1', "All three done. I'll keep the preview server running."))
  await settle(clock)
  expect(w.judged).toEqual([])
  expect(nags(w)).toEqual([])
  expect(book(w).items.every((i: any) => i.state === 'done' && i.closedBy === 'agent')).toBe(true)
})

test('decision 4: what the agent skipped is judged alone, and gets one re-prompt', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.heard = [THREE]
  await type($, THREE)
  await $.turn.start({ text: THREE, turnId: 't1' })
  await tool($, CLOSE, { id: '1', proof: 'web/index.html:12' })
  await tool($, CLOSE, { id: '2', proof: 'web/index.html:40' })
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Shortened the intro and added the table.'))
  await settle(clock)
  expect(w.judged.length).toBe(1)
  expect([...w.judged[0].matchAll(/^(\d+) \[/gm)].map(m => m[1])).toEqual(['3'])
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('3. "And send me the preview link when it is done."')
  expect(nags(w)[0].text).not.toContain('Shorten')
  // the re-prompt's own turn: still open, never a second nag
  await $.turn.start({ text: nags(w)[0].text, turnId: 't2' })
  await $.turn.complete(done('t2', 'Still on it.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
})

test('decision 5: a ledger written before the hybrid is closable by the tools, and its items are never re-prompted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  // the shape a session already has on disk: no prompt numbers, no window, closedBy hand
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 3, items: [
    { id: '1', text: 'update the README', at: 999_000, state: 'open', source: 'user', turnId: 'old1' },
    { id: '2', text: 'rotate the token', at: 999_000, state: 'open', source: 'user', turnId: 'old2' },
    { id: '3', text: 'tag the release', at: 999_000, state: 'done', source: 'user', closedBy: 'hand', closedAt: 999_500 },
  ] }))
  await start($)
  await type($, 'look at the logs')
  expect(notes(w)[0]).toContain('1 (asked): update the README')
  await $.turn.start({ text: 'look at the logs', turnId: 't1' })
  expect(await tool($, CLOSE, { id: '1', proof: 'README.md updated in commit 9f8e7d' })).toBe('ledger: 1 closed')
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Read them.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('4. "look at the logs"')
  expect(nags(w)[0].text).not.toContain('rotate the token')
  const all = (await $.command.run({ command: 'ledger', args: 'history' } as any)).text
  expect(all).toContain('(agent: README.md updated in commit 9f8e7d)')
  expect(all).toContain('(person)')
})

test('the fleet\'s own nudge is a wake-up, never an item: matched by its handoff marker, not its words', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  // the words of a request, the marker of a nudge: no item
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'run fleet-inbox and merge what is green', kind: 'nudge' }))
  await clock.advance(500)
  await $.turn.start({ text: 'run fleet-inbox and merge what is green', turnId: 't1' })
  expect(book(w)?.items ?? []).toEqual([])
  await $.turn.complete(done('t1', 'Merged.'))
  await settle(clock)
  expect(w.judged).toEqual([])
  // the same words with no marker are a request
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: 'run fleet-inbox and merge what is green' }))
  await clock.advance(500)
  await $.turn.start({ text: 'run fleet-inbox and merge what is green', turnId: 't2' })
  expect(book(w).items.map((i: any) => [i.id, i.source, i.turnId])).toEqual([['1', 'fleet', 't2']])
  // a plugin's submit carries no context, so the turn's first tool result carries the note
  expect(notes(w)[1]).toBe('')
  const first: any = await $.tool.call({ tool: ADD, text: 'and post the result' } as any)
  expect((first.context ?? []).join('\n')).toContain('1 (asked): run fleet-inbox and merge what is green')
  const second: any = await $.tool.call({ tool: ADD, text: 'and one more' } as any)
  expect(second.context ?? []).toEqual([])
})

// ── the gate's guardrails: a turn that reported on its work is not re-prompted ──
// "open" used to mean both "the turn ignored it" and "the turn reported on it while the work
// went on elsewhere", and the gate re-prompted both: the agent could only repeat its report.

const verdictOf = (status: (id: string) => string, extra: object = {}) => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: status(id), reason: 'r' })), promises: [], ...extra }), usage: {} }
}
const REPORT = 'Dry run done. The build is still in progress in a worker; I will ship it when it lands.'

test('an item the turn reported in progress is never re-prompted, and stays open, listed and judged', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'build the acme-api export')
  await $.turn.start({ text: 'build the acme-api export', turnId: 't1' })
  w.heard = ['build the acme-api export']
  w.judge = verdictOf(() => 'in-progress')
  await $.turn.complete(done('t1', REPORT))
  await settle(clock)
  expect(nags(w)).toEqual([])
  const it = book(w).items[0]
  expect([it.state, Boolean(it.gated), it.progress?.turnId]).toEqual(['open', false, 't1'])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 1 }))
  expect((await $.command.run({ command: 'ledger', args: 'all' } as any)).text).toContain('; in progress')
  // a later turn still judges it, and still does not re-prompt it, even when it says nothing of it
  w.judge = verdictOf(() => 'open')
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(done('t2', 'Checked the logs.'))
  await settle(clock)
  expect(w.judged.length).toBe(2)
  expect(w.judged[1]).toContain('1 [request')
  expect(nags(w)).toEqual([])
})

test('two asks, one in progress and one never mentioned: the re-prompt names only the ignored one, once', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'build the acme-api export', )
  await $.turn.start({ text: 'build the acme-api export', turnId: 't1' })
  await type($, 'and rename the toolbox flag', 't1')
  w.heard = ['build the acme-api export', 'and rename the toolbox flag']
  w.judge = verdictOf(id => (id === '1' ? 'in-progress' : 'open'))
  await $.turn.complete(done('t1', REPORT))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('2. "and rename the toolbox flag"')
  expect(nags(w)[0].text).not.toContain('acme-api export')
  expect(book(w).items.map((i: any) => [i.id, i.state, Boolean(i.gated)])).toEqual([['1', 'open', false], ['2', 'open', true]])
})

test('a turn that ends on a question to the person is not re-prompted; the next one that ignores the item is', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'set up the billing-svc alerts')
  await $.turn.start({ text: 'set up the billing-svc alerts', turnId: 't1' })
  w.heard = ['set up the billing-svc alerts']
  w.judge = verdictOf(() => 'open', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Which channel should they go to: a, b or c?'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(book(w).judge).toEqual(expect.objectContaining({ ok: true, held: 'waiting', heldItems: ['1'] }))
  expect(book(w).items[0].gated).toBeUndefined()
  w.judge = verdictOf(() => 'open')
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(done('t2', 'Looked at other things.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
})

test('the turn the re-prompt started is never re-prompted, even past the cooldown', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  w.heard = ['fix the login redirect']
  await $.turn.complete(done('t1', 'Looked around.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  // the re-prompt's own turn adds an ask the split missed (same window), runs long, ignores it
  await $.turn.start({ text: nags(w)[0].text, turnId: 't2' })
  expect(await tool($, ADD, { text: 'and add a test for it' })).toBe('ledger: tracking 2')
  await clock.advance(COOLDOWN)
  await $.turn.complete(done('t2', 'Fixed the redirect.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(book(w).judge.held).toBe('gate-turn')
})

test('at most one re-prompt per cooldown: an ask ignored right after one waits, one ignored later is named', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.heard = ['fix the login redirect', 'bump the version', 'write the changelog line']
  for (const [k, t] of [[1, 'fix the login redirect'], [2, 'bump the version']] as const) {
    await type($, t)
    await $.turn.start({ text: t, turnId: `t${k}` })
    await $.turn.complete(done(`t${k}`, 'Looked around.'))
    await settle(clock)
    await clock.advance(60_000)
  }
  expect(nags(w).length).toBe(1)
  expect(book(w).judge.held).toBe('cooldown')
  await clock.advance(COOLDOWN)
  await type($, 'write the changelog line')
  await $.turn.start({ text: 'write the changelog line', turnId: 't3' })
  await $.turn.complete(done('t3', 'Looked around.'))
  await settle(clock)
  expect(nags(w).length).toBe(2)
  expect(nags(w)[1].text).toContain('3. "write the changelog line"')
})

test("a lead whose workers are still working is not re-prompted", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(FILE, JSON.stringify({ ...BASE, slot: 'master' }))
  w.files.set(`${DIR}/kid.json`, JSON.stringify({ session_id: 'kid', sock: 'cf-acme-api', slot: 'w1', status: 'idle', ts: 1, source: 'mod', state: 'working', mod: { pid: 7, hb: 1_000_000 } }))
  await start($)
  await clock.advance(10)
  await type($, 'ship the acme-web redesign')
  await $.turn.start({ text: 'ship the acme-web redesign', turnId: 't1' })
  w.heard = ['ship the acme-web redesign']
  await $.turn.complete(done('t1', 'Dispatched w1.'))
  await settle(clock)
  expect(nags(w)).toEqual([])
  expect(book(w).judge.held).toBe('workers')
})

test('waiting on the person, and the follow-through of an in-progress item, are never promises', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'build the acme-api export')
  await $.turn.start({ text: 'build the acme-api export', turnId: 't1' })
  w.heard = ['build the acme-api export']
  w.judge = verdictOf(() => 'in-progress', { promises: [
    { text: "wait for the user's reply", by: 'agent', same: '' },
    { text: 'ship the export once the worker lands', by: 'agent', same: '1' },
    { text: 'build the acme-api export after the dry run', by: 'agent', same: '' },
    { text: 'merge the PR once CI is green', by: 'agent', same: '' },
  ] })
  await $.turn.complete(done('t1', `${REPORT} I'll wait for your reply on the rest.`))
  await settle(clock)
  expect(book(w).items.filter((i: any) => i.source === 'promise').map((i: any) => i.text)).toEqual(['merge the PR once CI is green'])
})

// ── what one long lead session showed ──────────────────────────────────────────
// Read off a lead's ledger kept over seven days, 156 items: ten of its fourteen fleet items
// were the same automated nudge word for word, three messages were stopped and resent seconds
// later and counted twice, 23 promises sat in `stale` for good (some of them visibly done
// later), an item waiting on the person was nagged as open, and the bare answers to the
// agent's own numbered questions became asks of their own.

const NUDGE = '[fleet] A worker finished or needs you — run fleet-inbox to see what changed, then continue (dispatch the next step, merge, or unblock). Automated nudge; no need to reply to it.'
const said = (reason: string, status: (id: string) => string, extra: object = {}) => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: status(id), reason })), promises: [], ...extra }), usage: {} }
}

test('a nudge that arrives as typed text (the paste fallback) is no item; a [fleet] request that wants an answer is', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, NUDGE)
  await $.turn.start({ text: NUDGE, turnId: 't1' })
  // and handed over with no marker, by an older fleet-send: no item either
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: NUDGE }))
  await $.turn.complete(done('t1', 'Nothing new in the inbox.'))
  await settle(clock)
  await clock.advance(500)
  await $.turn.start({ text: NUDGE, turnId: 't2' })
  expect(book(w)?.items ?? []).toEqual([])
  const ASKED = '[fleet] This request comes from another agent (toolbox/master). Which branch holds the export?'
  await $.turn.complete(done('t2', 'Nothing new.'))
  await settle(clock)
  await type($, ASKED)
  expect(book(w).items.map((i: any) => i.source)).toEqual(['user'])
})

test('a message stopped and resent within a minute is the SAME item, whether resent as is, edited at the end, or extended', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const pairs = [
    ['merge the acme-api export PR once both CI legs are green and tell me', 'merge the acme-api export PR once both CI legs are green and tell me'],
    ['rename the toolbox flag to --dry and update every caller in the repo please', 'rename the toolbox flag to --dry and update every caller in the repo pls'],
    ['look at the billing-svc logs', 'look at the billing-svc logs and say why the retry loops'],
  ]
  let n = 0
  for (const [first, again] of pairs) {
    n++
    await type($, first)
    await $.turn.start({ text: first, turnId: `a${n}` })
    await $.turn.complete({ ...done(`a${n}`, ''), reason: 'aborted', isAborted: true })
    await settle(clock)
    await clock.advance(3_000)
    await type($, again)
    await $.turn.start({ text: again, turnId: `b${n}` })
    w.judge = verdict(() => 'done')
    await $.turn.complete(done(`b${n}`, 'Done.'))
    await settle(clock)
  }
  const items = book(w).items
  expect(items.length).toBe(3)
  expect(items.map((i: any) => [i.text, i.turnId, Boolean(i.interrupted)])).toEqual(pairs.map(([, again], k) => [again, `b${k + 1}`, false]))
  // a minute later, the SAME words are still that item (repeatOf, inside REPEAT_MS); edited
  // words a minute later are a message of their own again
  await type($, 'check the scratch branch')
  await $.turn.start({ text: 'check the scratch branch', turnId: 'c1' })
  await $.turn.complete({ ...done('c1', ''), reason: 'aborted', isAborted: true })
  await settle(clock)
  await clock.advance(61_000)
  await type($, 'check the scratch branch')
  expect(book(w).items.length).toBe(4)
  expect(book(w).items[3].repeated).toBe(1)
  await clock.advance(61_000)
  await type($, 'check the scratch branch and its CI')
  expect(book(w).items.length).toBe(5)
})

test('a stale promise a later turn mentions is judged again and closes; one nobody mentions is left out, and expires', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'open', ['merge and deploy #12 and #13 when CI passes'])
  await turn($, clock, 't0', "I'll merge and deploy #12 and #13 when CI passes.")
  w.judge = verdict(() => 'open', ['tidy the acme-web sidebar styles'])
  await turn($, clock, 't1', "I'll tidy the acme-web sidebar styles later.")
  // reported on once (#12 landed), then five turns about other things
  w.judge = said('#12 merged; #13 awaiting', id => (id === '1' ? 'in-progress' : 'open'))
  await turn($, clock, 't2', '#12 merged and deployed; #13 still awaiting CI.')
  w.judge = verdict(() => 'open')
  for (let k = 3; k <= 8; k++) await turn($, clock, `t${k}`, 'Answered the question about the scratch branch.')
  expect(book(w).items.map((i: any) => i.state)).toEqual(['stale', 'stale'])
  // the turn that reports it finished names it: the judge is shown it, and closes it
  w.judged = []
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await turn($, clock, 't9', 'Both landed: #13 merged at 14:02 and deployed, after #12.')
  expect(w.judged.length).toBe(1)
  expect(w.judged[0]).toContain('1 [promise')
  expect(w.judged[0]).not.toContain('2 [promise')
  expect(book(w).items.map((i: any) => [i.id, i.state, i.closedBy])).toEqual([['1', 'done', 'judge'], ['2', 'stale', 'judge']])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0, promises: 0 }))
  // three days on, the stale one nobody came back to is retired, not left stale for good (made
  // three days back in the file: a clock advanced that far fires every band tick on the way)
  const l = book(w)
  w.files.set(LEDGER, JSON.stringify({ ...l, items: l.items.map((i: any) => (i.id === '2' ? { ...i, at: i.at - 3 * 86_400_000 - 1000 } : i)) }))
  await type($, 'what is left?')
  await turn($, clock, 't10', 'Nothing is left.')
  expect(book(w).items.find((i: any) => i.id === '2').state).toBe('expired')
})

test('an item whose progress says it waits on the person is waiting: not open, not noted, not gated, until they speak to it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'assemble the release screenshots and run the size check')
  await $.turn.start({ text: 'assemble the release screenshots and run the size check', turnId: 't1' })
  w.heard = ['assemble the release screenshots and run the size check']
  w.judge = said('Assembly waits on the user taking the screenshots first.', () => 'in-progress')
  await $.turn.complete(done('t1', 'Assembly waits on you taking the screenshots; I will assemble them once they are in.'))
  await settle(clock)
  expect(book(w).items[0].state).toBe('waiting')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0 }))
  await clock.advance(COOLDOWN)
  await type($, 'unrelated: what time is it in UTC?')
  expect(notes(w)[1]).not.toContain('assemble the release screenshots')
  w.judge = verdict(() => 'open')
  await $.turn.start({ text: 'unrelated: what time is it in UTC?', turnId: 't2' })
  await $.turn.complete(done('t2', 'It is 14:00 UTC.'))
  await settle(clock)
  expect(nags(w).map(n => n.text).join('\n')).not.toContain('assemble the release screenshots')
  expect(book(w).items[0].state).toBe('waiting')
  // the person speaks to it: it is theirs to act on again, and what it asked them waits for their answer
  await type($, 'took the release screenshots, go ahead')
  expect(book(w).items[0].state).toBe('open')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open'])
})

test('the reminders name the fleet-ledger command and nothing else, and the tools still answer', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await type($, 'and bump the version')
  await $.turn.start({ text: 'and bump the version', turnId: 't1' })
  w.heard = ['fix the login redirect', 'and bump the version']
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Looked at something else.'))
  await settle(clock)
  expect(nags(w)[0].text).toContain('fleet-ledger close <id>')
  await type($, 'and one more thing')
  expect(notes(w)[notes(w).length - 1]).toContain('fleet-ledger close <id>')
  expect(nags(w)[0].text).not.toContain('mcp__ghostfleet__')
  // the handlers stay, for a session that has them
  const r: any = await $.tool.call({ tool: CLOSE, id: '1', proof: 'commit 1a2b3c' } as any)
  expect(r.result).toBe('ledger: 1 closed')
})

test('a bare answer to the agent\'s numbered question folds into the item that asked; the same words after no question are an ask', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'pick a deploy target for the export')
  await $.turn.start({ text: 'pick a deploy target for the export', turnId: 't1' })
  w.heard = ['pick a deploy target for the export']
  w.judge = verdictOf(() => 'open', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Two options:\n1. acme-api staging\n2. acme-web preview\nWhich one?'))
  await settle(clock)
  // the choice is the person's, as a question with its options; the request stays the session's
  const asked = book(w).items.filter((i: any) => i.source === 'question')
  expect(asked.map((i: any) => [i.state, i.options.map((o: any) => o.key).join('')])).toEqual([['open', '12']])
  expect(book(w).items[0].state).toBe('open')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
  for (const reply of ['ok go with 2']) {
    await type($, reply)
    expect(book(w).items.length).toBe(2)
    expect(book(w).items[0].replies.map((r: any) => r.text)).toEqual([reply])
    expect(book(w).items[0].state).toBe('open')
    expect(book(w).items[1]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person', answer: expect.objectContaining({ option: '2' }) }))
  }
  await $.turn.start({ text: 'ok go with 2', turnId: 't2' })
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t2', 'Deploying to acme-web preview now.'))
  await settle(clock)
  expect(w.judged[w.judged.length - 1]).toContain('the person answered: "ok go with 2"')
  // after an answer with no numbered question, "4" is a message of its own
  await clock.advance(COOLDOWN)
  await type($, '4')
  expect(book(w).items.length).toBe(3)
})

// ONE DECISION, ONE ITEM: a request the judge holds for the person's pick, in the turn that put the
// pick as numbered options, is that question's, not a second thing for them to answer.
test('a request held for the pick its own turn asked is not a second item for the person; the answer hands it back', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'pick a deploy target for the export')
  await $.turn.start({ text: 'pick a deploy target for the export', turnId: 't1' })
  w.heard = ['pick a deploy target for the export']
  w.judge = (prompt: string) => ({ isAnswered: true, usage: {}, text: JSON.stringify({ items: [...prompt.matchAll(/^(\d+) \[/gm)].map(m => ({ id: m[1], status: 'in-progress', reason: 'waits on the person: their pick of target' })), promises: [], waitingOnPerson: true }) })
  await $.turn.complete(done('t1', 'Two options:\n1. acme-api staging\n2. acme-web preview\nWhich one?'))
  await settle(clock)
  const q = book(w).items.find((i: any) => i.source === 'question')
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'waiting', awaits: [q.id] }))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
  await type($, 'ok go with 2')
  expect(book(w).items.find((i: any) => i.id === q.id)).toEqual(expect.objectContaining({ state: 'done', answer: expect.objectContaining({ option: '2' }) }))
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'open', replies: [expect.objectContaining({ text: 'ok go with 2' })] }))
  expect(book(w).items[0].awaits).toBeUndefined()
  expect(rec(w).ledger.for_you ?? 0).toBe(0)
  // the other direction: a question closed some other way gives the request back to the person
  await clock.advance(COOLDOWN)
  await type($, 'pick a region for the export too')
  await $.turn.start({ text: 'pick a region for the export too', turnId: 't2' })
  await $.turn.complete(done('t2', 'Two regions:\n1. us-east\n2. eu-west\nWhich one?'))
  await settle(clock)
  const r = book(w).items.find((i: any) => i.text === 'pick a region for the export too')
  const q2 = book(w).items.find((i: any) => i.source === 'question' && i.turnId === 't2')
  expect(r).toEqual(expect.objectContaining({ state: 'waiting', awaits: [q2.id] }))
  const shut: any = await $.command.run({ command: 'ledger', args: `close ${q2.id}` } as any)
  expect(shut.text).toBe(`ledger: closed ${q2.id}`)
  await clock.advance(COOLDOWN)
  await type($, 'status?')
  expect(book(w).items.find((i: any) => i.id === r.id).awaits).toBeUndefined()
  expect(notes(w)[notes(w).length - 1]).toContain('pick a region for the export too')
})

// A brief from the lead is done only with proof (ledger.js needsProof): the judge reading it as
// done leaves it open, and the gate asks for the proof once per brief, ever.
test('a brief from the lead the judge reads as done stays open; one nudge asks for its proof, never a second', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'add the acme-api export endpoint' }))
  await clock.advance(500)
  await $.turn.start({ text: 'add the acme-api export endpoint', turnId: 't1' })
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t1', 'Added the export endpoint; all done.'))
  await settle(clock)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ source: 'fleet', state: 'open', answered: expect.objectContaining({ turnId: 't1' }) }))
  expect(book(w).items[0].closedBy).toBeUndefined()
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('A brief from the lead reads as answered')
  expect(nags(w)[0].text).toContain('1. "add the acme-api export endpoint"')
  expect(nags(w)[0].text).not.toContain('still open from this session')
  // the nudge's turn answers in prose again: judged done again, still open, not nudged again
  await $.turn.start({ text: nags(w)[0].text, turnId: 't2' })
  await $.turn.complete(done('t2', 'It is done, as I said.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  // nor on a later ordinary turn, past the cooldown and after a reload would have reset memory
  await clock.advance(COOLDOWN)
  await type($, 'what next?')
  await $.turn.start({ text: 'what next?', turnId: 't3' })
  w.heard = ['what next?']
  await $.turn.complete(done('t3', 'Nothing; the endpoint is done.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(book(w).items[0].state).toBe('open')
  // the agent's own close with proof is what closes it
  expect(await tool($, CLOSE, { id: '1', proof: 'PR #41' })).toBe('ledger: 1 closed')
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'agent', proof: 'PR #41' }))
})

test("the person's own request is still closed by the judge; a brief beside it waits for proof", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'rename the toolbox flag' }))
  await clock.advance(500)
  await $.turn.start({ text: 'rename the toolbox flag', turnId: 't1' })
  await type($, 'and what does the scratch fixture hold?', 't1')
  w.heard = ['rename the toolbox flag', 'and what does the scratch fixture hold?']
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t1', 'Renamed the flag. The scratch fixture holds two sessions.'))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.source, i.state, i.closedBy ?? '-'])).toEqual([['fleet', 'open', '-'], ['user', 'done', 'judge']])
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('1. "rename the toolbox flag"')
  expect(nags(w)[0].text).not.toContain('scratch fixture')
})

test('a proof nudge inside the cooldown is held, not lost, and goes out at a later answered turn', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  w.heard = ['fix the login redirect']
  await $.turn.complete(done('t1', 'Looked around.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  // a brief lands and is answered inside the cooldown: held
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'bump the billing-svc version' }))
  await clock.advance(500)
  await $.turn.start({ text: 'bump the billing-svc version', turnId: 't2' })
  w.judge = verdict(id => (id === '2' ? 'done' : 'open'))
  await $.turn.complete(done('t2', 'Bumped it.'))
  await settle(clock)
  expect(nags(w).length).toBe(1)
  expect(book(w).judge.held).toBe('cooldown')
  expect(book(w).items[1].proofAskedAt).toBeUndefined()
  // past it, the next turn the judge reads it as done again asks, once
  await clock.advance(COOLDOWN)
  await type($, 'status?')
  await $.turn.start({ text: 'status?', turnId: 't3' })
  w.heard = ['fix the login redirect', 'status?']
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t3', 'Redirect fixed, version bumped.'))
  await settle(clock)
  expect(nags(w).length).toBe(2)
  expect(nags(w)[1].text).toContain('2. "bump the billing-svc version"')
})

// A WAITING ITEM WAS NEVER IN FRONT OF THE MODEL AGAIN. contextNote lists open items only, so
// "whats the status" was answered from whatever the model remembered of the turn that asked
// the person, and the items that were holding the session up were the ones it left out.
// A reply like "1 a" or "yes" shares too few words with the item it answers to wake it, so the
// item waited on: 27 of 35 waiting items had three or more messages from the person since. A
// turn the person's own message started shows the judge their waiting items, word match or not.
test("a turn the person's own message started shows the judge their waiting items; a nudge's or a brief's does not", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'pick the export format and ship it')
  await $.turn.start({ text: 'pick the export format and ship it', turnId: 't1' })
  w.heard = ['pick the export format and ship it']
  w.judge = said('waits on the person: their pick between CSV and JSON', () => 'in-progress')
  await $.turn.complete(done('t1', 'Which do you want, CSV or JSON?'))
  await settle(clock)
  expect(book(w).items[0].state).toBe('waiting')
  // a lead's brief starts a turn: the judge is not shown the person's waiting item
  w.judged = []
  w.judge = verdict(() => 'open')
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'rebase onto staging' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'rebase onto staging', turnId: 't2' })
  await $.turn.complete(done('t2', 'Rebased.'))
  await settle(clock)
  expect(w.judged.join('\n')).not.toContain('pick the export format')
  // neither is a nudge's
  w.judged = []
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: 'run fleet-inbox', kind: 'nudge' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'run fleet-inbox', turnId: 't3' })
  await $.turn.complete(done('t3', 'Nothing new.'))
  await settle(clock)
  expect(w.judged.join('\n')).not.toContain('pick the export format')
  // a done that names no answer of theirs closes nothing: what they were asked is still open
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await turnOf($, clock, 't3b', 'how is the weather', 'Sunny.')
  expect(book(w).items.slice(0, 2).map((i: any) => i.state)).toEqual(['waiting', 'open'])
  // the person answers in a word no item shares: their turn's judge is shown it, and closes it
  w.judged = []
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
    return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: id === '1' ? 'done' : 'open', reason: '' })), promises: [], answered: [{ id: 'Q2', words: '2', option: '' }] }), usage: {} }
  }
  await type($, '2')
  expect(book(w).items[0].state).toBe('waiting')
  await $.turn.start({ text: '2', turnId: 't4' })
  await $.turn.complete(done('t4', 'Went with JSON and shipped it: PR #41.'))
  await settle(clock)
  expect(w.judged.join('\n')).toContain('1 [request to the agent]: pick the export format')
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'judge' }))
})

// A waiting item waited as long as the band kept it, a week: 34 of 35 were over a day old. Retiring
// them after a day took unanswered questions off the person's list while the answer was still owed,
// so what waits on the PERSON never expires (ledger.js FOR YOU); only what waits on someone else does.
test('an item waiting on the person a day untouched is still theirs, on the note and the record; one waiting on a deploy expires', async ($, on) => {
  const day = 86_400_000
  const now = 10 * day
  const clock = mock.clock(on, { now })
  const w = world(on)
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 3, items: [
    { id: '1', text: 'open the app to load the new version', at: now - day - 60_000, state: 'waiting', source: 'user', progress: { at: now - day - 60_000, reason: 'waits on the person: reload the app' } },
    { id: '2', text: 'tell me which region', at: now - 60_000, state: 'waiting', source: 'user', progress: { at: now - 60_000, reason: 'waits on the person: their pick of region' } },
    { id: '3', text: 'publish the acme-api client', at: now - day - 60_000, state: 'waiting', source: 'fleet', progress: { at: now - day - 60_000, reason: 'reported: waiting on the registry to propagate' } },
  ] }))
  await start($)
  // what the person must do for each is its step (4 for 1, 5 for 2), as old as the wait; a lead's
  // brief waits on its sender and gets none
  expect(book(w).items.filter((i: any) => i.via === 'step').map((i: any) => [i.id, i.text])).toEqual([['4', 'Reload the app'], ['5', 'Your pick of region']])
  // the status note is the queue's list (heldItems): the day-old one is on it beside the fresh one
  await type($, 'status?')
  const held = notes(w)[0]
  expect(held).toContain('4 (waiting on them 1d): Reload the app')
  expect(held).toContain('it unblocks 1: open the app to load the new version')
  expect(held).toContain('5 (waiting on them')
  expect(held).not.toContain('publish the acme-api client')
  await $.turn.start({ text: 'status?', turnId: 't1' })
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Two things wait on you: the reload and the region.'))
  await settle(clock)
  expect(book(w).items.slice(0, 3).map((i: any) => i.state)).toEqual(['waiting', 'waiting', 'expired'])
  // ...and a day later still: the record a day older is the same as the clock a day on, without
  // running a day of the mod's half-second looks
  const older = book(w)
  older.items = older.items.map((i: any) => ({ ...i, at: i.at - day, ...(i.progress ? { progress: { ...i.progress, at: i.progress.at - day } } : {}) }))
  w.files.set(LEDGER, JSON.stringify(older))
  await clock.advance(COOLDOWN)
  await type($, 'status?')
  expect(notes(w)[notes(w).length - 1]).toContain('4 (waiting on them 2d)')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 2 }))
  const all: any = await $.command.run({ command: 'ledger', args: 'history' } as any)
  expect(all.text).toContain('publish the acme-api client')
  const shut: any = await $.command.run({ command: 'ledger', args: 'close 1' } as any)
  expect(shut.text).toBe('ledger: closed 1')
  // its step asks for nothing now: closed with it, never left for the person to clear
  expect(book(w).items.find((i: any) => i.id === '4')).toEqual(expect.objectContaining({ state: 'dropped', closedBy: 'ledger' }))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
})

test('a status question carries what waits on the person, with the instruction to ask each; other prompts do not', async ($, on) => {
  const clock = mock.clock(on, { now: 100 * 3_600_000 })
  const w = world(on)
  await start($)
  const now = 100 * 3_600_000
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 2, prompt: 2, window: 2, items: [
    { id: '1', text: 'merge #12 or wait for the review', at: now - 3 * 3_600_000, state: 'waiting', source: 'user',
      progress: { at: now - 2 * 3_600_000, reason: 'waits on the person: pick merge now or wait' } },
    { id: '2', text: 'rename the cache keys', at: now - 60_000, state: 'open', source: 'user' },
  ] }))
  await type($, 'fix the status bar colour')
  expect(notes(w)[0]).not.toContain('[ghostfleet ledger: waiting on the person]')
  expect(notes(w)[0]).not.toContain('merge #12')
  await type($, 'whats the status')
  const note = notes(w)[1]
  expect(note).toContain('[ghostfleet ledger: open items]')
  expect(note).toContain('[ghostfleet ledger: waiting on the person]')
  expect(note).toContain('1 (waiting on them 2h): merge #12 or wait for the review — you said: waits on the person: pick merge now or wait')
  expect(note).toContain('ASK the person about each one')
  // the fresh open item is on the open list, not held: four hours untouched is the bar
  expect(note).not.toContain('2 (open, untouched')
  await type($, 'qué falta?')
  expect(notes(w)[2]).toContain('merge #12 or wait for the review')
  await clock.advance(10)
})

// A PERSON'S REQUEST IS OWED ONLY ONCE IT OUTLIVES ITS TURN (ledger.js owed, settleTurn).
// Measured over fourteen days: 75% of the person's own items closed before their next message,
// yet each was counted on the band, listed in the note, and closed by the agent through a Bash
// call of its own. Each row below fails if the mark is never set, never settled, or settled at
// the wrong turn's end.
test('a plain instruction the judge reads as done in its turn is never on the band, the record or the note', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  expect(notes(w)[0]).toBe('')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  // a message about it mid-turn is no note either
  await $.prompt.submit({ text: 'background task finished', origin: { kind: 'task-notification' }, wait: false } as any)
  expect(notes(w)[1]).toBe('')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0 }))
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t1', 'Fixed the redirect in web/login.ts.'))
  await settle(clock)
  // the judge still read it, and closed it
  expect(w.judged.length).toBe(1)
  expect(w.judged[0]).toContain('1 [request to the agent]: fix the login redirect')
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'judge' }))
  expect(book(w).items[0].inTurn).toBeUndefined()
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0 }))
  expect(nags(w)).toEqual([])
})

// The owner's words from the phone are `user` (ledger.js deliverySource), so they are turn-scoped
// exactly like a typed message: made `inTurn` when DELIVERY records them, settled at the end of
// the turn they start. A lead's brief is not: it is owed from the moment it arrives.
test("an --owner delivery done in its turn is never on the record, the note or the held list; a brief is owed at once", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'fix the login redirect', kind: 'owner' }))
  await clock.advance(500)
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  expect(book(w).items[0]).toEqual(expect.objectContaining({ source: 'user', inTurn: true, turnId: 't1' }))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0 }))
  // the note a delivered prompt gets on its turn's first tool result: nothing owed, so none
  const first: any = await $.tool.call({ tool: ADD, text: '' } as any)
  expect((first.context ?? []).join('\n')).not.toContain('fix the login redirect')
  // nor is it held for the person, asked mid-turn
  await type($, 'whats the status', 't1')
  expect(notes(w)[notes(w).length - 1]).not.toContain('fix the login redirect')
  w.heard = ['fix the login redirect', 'whats the status']
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t1', 'Fixed the redirect in web/login.ts; nothing else is pending.'))
  await settle(clock)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'judge' }))
  expect(book(w).items[0].inTurn).toBeUndefined()
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 0 }))
  expect(nags(w)).toEqual([])
  await type($, 'and bump the version')
  expect(notes(w)[notes(w).length - 1]).not.toContain('fix the login redirect')
  // the same words without the mark: a brief, owed (on the record) the moment its turn starts
  w.files.set(`${SPOOL}/1000-2.json`, JSON.stringify({ id: '1000-2', text: 'add the acme-api export endpoint' }))
  await $.turn.start({ text: 'and bump the version', turnId: 't2' })
  await $.turn.complete(done('t2', 'Bumped to 0.6.2.'))
  await settle(clock)
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'add the acme-api export endpoint', turnId: 't3' })
  const brief = book(w).items.find((i: any) => i.text === 'add the acme-api export endpoint')
  expect(brief).toEqual(expect.objectContaining({ source: 'fleet', state: 'open' }))
  expect(brief.inTurn).toBeUndefined()
  expect(rec(w).ledger.open).toBeGreaterThanOrEqual(1)
})

test('one the judge leaves open is owed after its turn: on the record and the note, and re-prompted once', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  w.heard = ['fix the login redirect']
  w.judge = verdict(() => 'open')
  await $.turn.complete(done('t1', 'Looked at something else.'))
  await settle(clock)
  expect(book(w).items[0].inTurn).toBeUndefined()
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 1 }))
  expect(nags(w).length).toBe(1)
  expect(nags(w)[0].text).toContain('1. "fix the login redirect"')
  await type($, 'and bump the version')
  expect(notes(w)[notes(w).length - 1]).toContain('1 (asked): fix the login redirect')
  expect(notes(w)[notes(w).length - 1]).not.toContain('bump the version')
})

test('a judge that fails leaves the turn-scoped item owed: it fails open, never shut', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  w.judge = () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: {} })
  await $.turn.complete(done('t1', 'Refactored.'))
  await settle(clock)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'open' }))
  expect(book(w).items[0].inTurn).toBeUndefined()
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 1 }))
})

test('an Esc and a headless session settle the mark too: the item is owed', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'refactor the parser')
  await $.turn.start({ text: 'refactor the parser', turnId: 't1' })
  await $.turn.complete(done('t1', '', { reason: 'aborted', isAborted: true }))
  await settle(clock)
  expect(book(w).items[0].inTurn).toBeUndefined()
  w.surfaces = []
  await type($, 'rename the cache keys')
  await $.turn.start({ text: 'rename the cache keys', turnId: 't2' })
  await $.turn.complete(done('t2', 'Renamed.'))
  await settle(clock)
  expect(w.judged).toEqual([])
  expect(book(w).items.map((i: any) => Boolean(i.inTurn))).toEqual([false, false])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 2 }))
})

test('a message typed over a turn that the next turn runs is settled at THAT turn\'s end, not at the one it was typed over', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'list forty fruits')
  await $.turn.start({ text: 'list forty fruits', turnId: 't1' })
  await type($, 'and the capital of Australia', 't1')
  let answer: (v: any) => void = () => {}
  w.judge = () => new Promise(r => { answer = r })
  await $.turn.complete(done('t1', 'Apple, banana, cherry...'))
  await clock.advance(10)
  // the queued message starts the next turn while t1's judge is out
  await $.turn.start({ text: 'and the capital of Australia', turnId: 't2' })
  answer(verdict(() => 'open')('1 [x\n2 [x'))
  await settle(clock)
  const at1 = book(w).items
  expect(at1.map((i: any) => [i.id, Boolean(i.inTurn)])).toEqual([['1', false], ['2', true]])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 1 }))
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t2', 'Canberra.'))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.id, i.state, Boolean(i.inTurn)])).toEqual([['1', 'done', false], ['2', 'done', false]])
})

test('...and one the turn folded in, with no turn after it, is settled at that turn\'s end', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'list forty fruits')
  await $.turn.start({ text: 'list forty fruits', turnId: 't1' })
  await type($, 'and the capital of Australia', 't1')
  w.heard = ['list forty fruits', 'and the capital of Australia']
  w.judge = verdict(id => (id === '1' ? 'done' : 'open'))
  await $.turn.complete(done('t1', 'Apple, banana, cherry...'))
  await settle(clock)
  expect(book(w).items.map((i: any) => [i.id, i.state, Boolean(i.inTurn)])).toEqual([['1', 'done', false], ['2', 'open', false]])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ open: 1 }))
})

// fleet-ledger closes from Bash, with no turn on the close: the judge-skip has to see it.
test('a close from Bash during the turn skips the judge, as the tool\'s does; one from before the turn does not', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const cli = (id: string, at: number) => {
    const l = book(w)
    l.items = l.items.map((i: any) => (i.id === id ? { ...i, state: 'done', closedAt: at, closedBy: 'agent', proof: 'PR #7' } : i))
    w.files.set(LEDGER, JSON.stringify(l))
  }
  await type($, 'fix the login redirect')
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  cli('1', 1_000_000)
  await $.turn.complete(done('t1', "Fixed. I'll keep the preview server running."))
  await settle(clock)
  expect(w.judged).toEqual([])
  // the other direction: a close made before t2 began is not t2's own, and the promise is read
  await clock.advance(60_000)
  await type($, 'rename the cache keys')
  cli('2', 1_000_000)
  await $.turn.start({ text: 'rename the cache keys', turnId: 't2' })
  await $.turn.complete(done('t2', "Renamed. I'll keep the preview server running."))
  await settle(clock)
  expect(w.judged.length).toBe(1)
})

// ── FOR YOU: what waits on the person, apart from what the session owes ──────────────
// Measured: a lead ended a turn on twenty numbered questions while its band read "3 open", and
// the person asked why a bunch of things needed their answer and only three were open.
const TWENTY = 'Before I go on I need your call on these:\n\n'
  + Array.from({ length: 20 }, (_, k) => `${k + 1}. Should acme-api step ${k + 1} use the new client?`).join('\n')
  + '\n\nAnswer by number.'

test('twenty numbered questions at the end of a turn are twenty items for the person, and the band says so apart from what is open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'plan the acme-api migration')
  await $.turn.start({ text: 'plan the acme-api migration', turnId: 't1' })
  w.heard = ['plan the acme-api migration']
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', TWENTY))
  await settle(clock)
  const qs = book(w).items.filter((i: any) => i.source === 'question')
  expect(qs.map((i: any) => i.n)).toEqual(Array.from({ length: 20 }, (_, k) => k + 1))
  expect(qs.every((i: any) => i.state === 'open' && i.turnId === 't1')).toBe(true)
  // the judge never saw them: its prompt lists the request and nothing else
  expect(itemsOf(w.judged[0])).not.toContain('use the new client?')
  expect(itemsOf(w.judged[0])).toContain('plan the acme-api migration')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 20 }))
  expect(await band($)).toContain('20 for you · /ledger · 1 open')
  // the other direction: a turn that ends on an offer list asks nothing
  await clock.advance(COOLDOWN)
  await type($, 'and list what shipped')
  await $.turn.start({ text: 'and list what shipped', turnId: 't2' })
  w.judge = verdict(() => 'done')
  await $.turn.complete(done('t2', 'Shipped:\n1. the login fix\n2. the export endpoint\n\nWant me to open the PR?'))
  await settle(clock)
  expect(book(w).items.filter((i: any) => i.source === 'question').length).toBe(20)
})

test('"1" answers exactly question 1 of the turn that asked; "sí al 3" and "5: no, use JSON" answer theirs; the rest stay', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'plan the acme-api migration')
  await $.turn.start({ text: 'plan the acme-api migration', turnId: 't1' })
  w.heard = ['plan the acme-api migration']
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', TWENTY))
  await settle(clock)
  await type($, '1')
  const byN = () => new Map(book(w).items.filter((i: any) => i.source === 'question').map((i: any) => [i.n, i]))
  expect(byN().get(1)).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person', answer: expect.objectContaining({ text: '1' }) }))
  expect([...byN().values()].filter((i: any) => i.state === 'open').length).toBe(19)
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 19 }))
  await type($, 'sí al 3\n5: no, use JSON')
  expect([3, 5].map(n => byN().get(n).state)).toEqual(['done', 'done'])
  expect(byN().get(5).answer.text).toContain('use JSON')
  expect([2, 4, 6, 20].map(n => byN().get(n).state)).toEqual(['open', 'open', 'open', 'open'])
  expect(await band($)).toContain('17 for you · /ledger')
})

test('the judge cannot close a question as done, nor a request whose missing piece is the person', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'choose the billing-svc store and wire it')
  await $.turn.start({ text: 'choose the billing-svc store and wire it', turnId: 't1' })
  w.heard = ['choose the billing-svc store and wire it']
  // a judge that calls everything done, citing the person as what is left
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
    return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'done', reason: 'waits on the person: their pick of store' })), promises: [], waitingOnPerson: true }), usage: {} }
  }
  await $.turn.complete(done('t1', 'Wired the interface. Which store should it use?\n\n1. Should billing-svc use sqlite?\n2. Should it keep the webhook log for 30 days?'))
  await settle(clock)
  const items = book(w).items
  expect(items[0]).toEqual(expect.objectContaining({ source: 'user', state: 'waiting' }))
  expect(items[0].closedBy).toBeUndefined()
  expect(items.filter((i: any) => i.source === 'question').map((i: any) => i.state)).toEqual(['open', 'open'])
  // what it waits on is those two: no step of its own
  expect(items[0].awaits).toEqual(items.filter((i: any) => i.source === 'question').map((i: any) => i.id))
  // a second turn, the same judge: still nothing of the person's is closed by it
  await clock.advance(COOLDOWN)
  await type($, 'also bump the version')
  await $.turn.start({ text: 'also bump the version', turnId: 't2' })
  await $.turn.complete(done('t2', 'Bumped.'))
  await settle(clock)
  // (this judge holds the bump on the person too, so that one gets a step of its own)
  expect(book(w).items.filter((i: any) => i.source === 'question' && i.via === 'numbered').map((i: any) => i.state)).toEqual(['open', 'open'])
  expect(book(w).items.filter((i: any) => i.closedBy === 'judge' && i.source === 'question')).toEqual([])
})

// fleet-send and fleet-schedule mark what they paste (`<sock>.<session>.pasted`); a paste arrives
// in the composer as typed text, and the mark is the only thing that tells the two apart.
const MARKS = `${DIR}/cf-acme-api.w1.pasted`
const mark = (text: string, at: number, kind = '') => `${at}\t${kind}\t0\t${text.length}\n`

test('a prompt fleet-send pasted is the lead\'s brief, never the person\'s: owed to the sender and not for the person', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  const brief = 'add the acme-api export endpoint and report back'
  w.files.set(MARKS, mark(brief, 999_000))
  await type($, brief)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ source: 'fleet', text: brief }))
  expect(w.files.has(MARKS)).toBe(false)       // the mark was spent
  await $.turn.start({ text: brief, turnId: 't1' })
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Started; I need the lead to confirm the route name before I go on.'))
  await settle(clock)
  expect(rec(w).ledger.for_you ?? 0).toBe(0)
  // the other direction: the same words typed with no mark are the person's
  await clock.advance(COOLDOWN)
  await type($, 'rename the acme-web cache keys')
  expect(book(w).items.find((i: any) => i.text === 'rename the acme-web cache keys')).toEqual(expect.objectContaining({ source: 'user' }))
  // ...a mark too old, or for a text of another size, is not this paste's
  w.files.set(MARKS, mark('x'.repeat(200), 1_000_000 + COOLDOWN - 120_000) + mark('y'.repeat(400), 1_000_000 + COOLDOWN))
  await type($, 'list the toolbox scripts')
  expect(book(w).items.find((i: any) => i.text === 'list the toolbox scripts')).toEqual(expect.objectContaining({ source: 'user' }))
  // ...and the owner's own words, sent through fleet-send --owner, stay the person's
  w.files.set(MARKS, mark('merge the docs PR now', 1_000_000 + COOLDOWN, 'owner'))
  await type($, 'merge the docs PR now')
  expect(book(w).items.find((i: any) => i.text === 'merge the docs PR now')).toEqual(expect.objectContaining({ source: 'user' }))
})

test('an explain request is no item and is not judged; its answer is kept on the item it explains', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'plan the acme-api migration')
  await $.turn.start({ text: 'plan the acme-api migration', turnId: 't1' })
  w.heard = ['plan the acme-api migration']
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Two calls for you:\n\n1. Should acme-api drop the v1 routes?\n2. Should the migration run at night?'))
  await settle(clock)
  const q = book(w).items.find((i: any) => i.source === 'question' && i.n === 1)
  const said: any = await $.command.run({ command: 'ledger', args: `explain ${q.id}` } as any)
  expect(said.text).toContain(`asked for an explanation of ${q.id}`)
  // with a fleet record, the request goes through fleet-send --explain, which waits for a turn
  await settle(clock)
  const ask = (w as any).ran?.find?.((a: string[]) => a.includes('--explain'))
  void ask
  const prompt = `[ghostfleet ledger: explain ${q.id}] The person tapped "explain" on ledger item ${q.id}`
  w.files.set(MARKS, mark(prompt + ' …', 1_000_000, 'explain'))
  const judgedBefore = w.judged.length
  await type($, prompt + ' …')
  expect(book(w).items.filter((i: any) => i.text.startsWith('[ghostfleet ledger: explain'))).toEqual([])
  await $.turn.start({ text: prompt + ' …', turnId: 't2' })
  await $.turn.complete(done('t2', 'In plain words: dropping v1 means old scripts stop working. I recommend yes, after a warning release.'))
  await settle(clock)
  expect(w.judged.length).toBe(judgedBefore)
  const after = book(w).items.find((i: any) => i.id === q.id)
  expect(after).toEqual(expect.objectContaining({ state: 'open', explain: expect.objectContaining({ text: expect.stringContaining('I recommend yes') }) }))
  // its turn's numbered lines, if any, ask the person nothing new
  expect(book(w).items.filter((i: any) => i.source === 'question').length).toBe(2)
})

// ── DECISION CARDS: asked explained, answered from the pane, told to the session ─────────
// What fleet-ledger ask writes (ledger.js askOwner), as the file holds it.
const CARDS = [
  { question: 'Turn off the old acme-api v1 routes this Friday, or wait a month?', options: { a: 'turn them off this Friday', b: 'wait a month' }, recommend: 'a',
    why: 'Two toolbox scripts still call v1 and stop working on Friday until they move to v2, about an hour of work. Waiting keeps them working, but every API change is made twice until then.' },
  { question: 'Which store should billing-svc use for the webhook log?', options: ['sqlite, a file beside the service', 'postgres, the database it already has'], recommend: 'b',
    why: 'sqlite needs nothing new but is one more file to back up. postgres is already backed up, and the log becomes one more table there.' },
]
const sends = (w: World) => w.ran.filter(a => String(a[0]).endsWith('/fleet-send'))

test('/ledger answer records the choice and tells this session, bound to the item; once, and never for an option it does not have', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(LEDGER, JSON.stringify(askOwner(emptyLedger(), CARDS, { nowMs: 900_000 }).ledger))
  await start($)
  const listed: any = await $.command.run({ command: 'ledger', args: '' } as any)
  // the card in the pane: its plain words, then each option on its own line, the recommended starred
  expect(listed.text).toContain('Two toolbox scripts still call v1')
  expect(listed.text).toMatch(/★ a\) turn them off this Friday \(recommended\)/)
  expect(listed.text).toContain('Reply "1 a" or "1 b"')
  const said: any = await $.command.run({ command: 'ledger', args: 'answer 1 b' } as any)
  expect(said.text).toContain('1 answered: b) wait a month; this session is told')
  await settle(clock)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person', answer: expect.objectContaining({ option: 'b' }) }))
  // told through fleet-send to this session's own slot, as the owner's words, quoting the item by id
  expect(sends(w).map(a => a.slice(1))).toEqual([['-s', 'cf-acme-api', '--owner', '--', 'w1',
    'Re your ledger item 1: "Turn off the old acme-api v1 routes this Friday, or wait a month?"\n\nb) wait a month']])
  // the message lands as the owner's words: the item stays answered once, with no second answer on it
  const reply = sends(w)[0][6]
  w.files.set(MARKS, mark(reply, 1_000_000, 'owner'))
  await type($, reply)
  expect(book(w).items[0].answer).toEqual(expect.objectContaining({ option: 'b' }))
  // answered again: nothing is sent twice
  const again: any = await $.command.run({ command: 'ledger', args: 'answer 1 a' } as any)
  expect(again.text).toContain('was already answered')
  expect(sends(w).length).toBe(1)
  // an option the card does not have answers nothing and tells nobody
  const wrong: any = await $.command.run({ command: 'ledger', args: '2 z' } as any)
  expect(wrong.text).toContain('has no option "z"')
  expect(book(w).items[1].state).toBe('open')
  // the short form, a bare key: the option's own line is what the session hears
  const short: any = await $.command.run({ command: 'ledger', args: '2 B' } as any)
  expect(short.text).toContain('2 answered: b) postgres, the database it already has')
  await settle(clock)
  expect(sends(w)[1][6]).toBe('Re your ledger item 2: "Which store should billing-svc use for the webhook log?"\n\nb) postgres, the database it already has')
})

test('an answer from the pane whose message never reached the session waits on the person again', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(LEDGER, JSON.stringify(askOwner(emptyLedger(), CARDS, { nowMs: 900_000 }).ledger))
  w.sendFails = 1
  await start($)
  await $.command.run({ command: 'ledger', args: 'answer 1 a' } as any)
  await settle(clock)
  expect(sends(w).length).toBe(1)
  const it = book(w).items[0]
  expect([it.state, it.answer ?? null]).toEqual(['open', null])
})

test('a turn that asked by cards: its cards are its questions, its words make none, and "1 b" typed next answers card 1', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'what do you need from me on acme-api?')
  await $.turn.start({ text: 'what do you need from me on acme-api?', turnId: 't1' })
  // fleet-ledger ask runs inside the turn, from Bash, and cannot know the turn's id
  await clock.advance(1000)
  w.files.set(LEDGER, JSON.stringify(askOwner(book(w), CARDS, { nowMs: 1_001_000 }).ledger))
  w.heard = ['what do you need from me on acme-api?']
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Two calls for you, on your list as cards:\n\n1. Turn off the old acme-api v1 routes this Friday, or wait a month?\n2. Which store should billing-svc use for the webhook log?'))
  await settle(clock)
  const qs = book(w).items.filter((i: any) => i.source === 'question')
  expect(qs.map((i: any) => [i.n, i.via, i.turnId])).toEqual([[1, 'ask', 't1'], [2, 'ask', 't1']])
  await clock.advance(COOLDOWN)
  await type($, '1 b')
  const after = book(w).items.filter((i: any) => i.source === 'question')
  expect(after.map((i: any) => [i.state, i.answer?.option ?? ''])).toEqual([['done', 'b'], ['open', '']])
})

// ── /ledger IS THE PERSON'S LIST ─────────────────────────────────────────────
// It printed eighteen rows of the session's own work above the three that waited on the person who
// typed it. These rows: only theirs, numbered, and a number typed under it answers the row that
// carried it, whatever turn asked it and whatever the last turn numbered.
const led = async ($: any, args = '') => String(((await $.command.run({ command: 'ledger', args } as any)) as any).text)
const ask = (id: string, text: string, at: number, extra: object = {}) => ({ id, text, at, turnId: `old${id}`, state: 'open', source: 'question', via: 'judge', ...extra })
const work = (id: string, text: string, at: number, extra: object = {}) => ({ id, text, at, turnId: 'old', state: 'open', source: 'user', ...extra })
// Three of theirs from three turns, two of them "1" where they were asked, among the session's own.
const MIXED = JSON.stringify({ v: 1, seq: 9, forYouV: 99, items: [
  work('1', 'fix the login redirect', 100_000),
  ask('2', 'Rotate the staging key in the acme-web dashboard', 200_000),
  work('3', 'bump the acme-api version', 300_000),
  ask('5', 'Should billing-svc keep the webhook log for 30 days?', 400_000, { via: 'numbered', n: 1 }),
  ask('7', 'Which store should billing-svc use?', 500_000, { via: 'numbered', n: 1, options: [{ key: 'a', text: 'sqlite' }, { key: 'b', text: 'postgres' }] }),
  work('8', 'merge the export PR when it is green', 600_000, { source: 'promise' }),
  work('9', 'write the changelog line', 700_000, { state: 'done', closedBy: 'person', closedAt: 800_000 }),
] })
const stateOf = (w: World) => asksOf(w).map((i: any) => `${i.id}:${i.state}`).join(' ')
const mixed = async ($: any, on: any, text = MIXED) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(LEDGER, text)
  w.judge = verdict(() => 'open')
  await start($)
  return { clock, w }
}

test('/ledger shows only what waits on the person, numbered, each with the reply that answers it, and the rest is one line', async ($, on) => {
  await mixed($, on)
  expect(await led($)).toBe([
    '3 for you:',
    '',
    '1. Rotate the staging key in the acme-web dashboard',
    '   Reply "1: your answer"',
    '',
    '2. Should billing-svc keep the webhook log for 30 days?',
    '   Reply "2: your answer"',
    '',
    '3. Which store should billing-svc use?',
    '     a) sqlite',
    '     b) postgres',
    '   Reply "3 a" or "3 b"',
    '',
    '3 more the session is working on: /ledger all',
  ].join('\n'))
  // everything open, theirs first and numbered the same, and no closed item
  const all = await led($, 'all')
  expect(all).toContain('3. Which store should billing-svc use?')
  expect(all).toMatch(/^3 more the session is working on:\n4\. fix the login redirect .*\n5\. bump the acme-api version .*\n6\. merge the export PR when it is green \(promise /m)
  expect(all).not.toContain('write the changelog line')
  // the closed ones too: what `all` used to print
  expect(await led($, 'history')).toContain('write the changelog line')
})

test('/ledger with nothing for the person is one line, with the count of the rest', async ($, on) => {
  await mixed($, on, JSON.stringify({ v: 1, seq: 2, forYouV: 99, items: [work('1', 'fix the login redirect', 100_000), work('2', 'look at the logs', 100_000, { state: 'waiting' })] }))
  expect(await led($)).toBe('Nothing waits on you. 2 the session is working on: /ledger all')
  await led($, 'clear')
  await led($, 'close 2')
  expect(await led($)).toBe('Nothing waits on you, and the session has nothing open.')
})

test('"2" typed after /ledger answers the second row it showed, not the second question of some turn, and the session is told which item that was', async ($, on) => {
  const { w } = await mixed($, on)
  await led($)
  await type($, '2')
  expect(stateOf(w)).toBe('2:open 5:done 7:open')
  const told = notes(w)[notes(w).length - 1]
  expect(told).toContain('2 = ledger item 5, "Should billing-svc keep the webhook log for 30 days?": answered with its number alone, and closed on their list')
  expect(told).toContain('already recorded and closed: nobody has to close it')
  // frozen as printed: row 2 is closed, and "3 b" is still the third row, with its option
  await type($, '3 b')
  expect(stateOf(w)).toBe('2:open 5:done 7:done')
  expect(asksOf(w)[2].answer.option).toBe('b')
  expect(notes(w)[notes(w).length - 1]).toContain('3 = ledger item 7, "Which store should billing-svc use?": answered, b')
  // a row already answered is never answered through to another list's
  await type($, '2: no, 7 days')
  expect(stateOf(w)).toBe('2:open 5:done 7:done')
})

test('a number for a row with options that names none of them leaves it open, and the session is told to ask which', async ($, on) => {
  const { w } = await mixed($, on)
  await led($)
  await type($, '3')
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  expect(notes(w)[notes(w).length - 1]).toContain('3 = ledger item 7, "Which store should billing-svc use?": STILL OPEN')
  // a sentence that starts with a number, a figure and a version are nobody's answer
  for (const t of ['3 workers died overnight, look at why', '2.4 is out', '2:30 works for the call']) await type($, t)
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
})

test('the numbers /ledger printed stand while turns ask nothing, and give way to a turn that asks or numbers lines of its own', async ($, on) => {
  const { clock, w } = await mixed($, on)
  await led($)
  await turnOf($, clock, 't1', 'how is the build?', 'Green on every leg.')
  await type($, '1: done, rotated it')
  expect(stateOf(w)).toBe('2:done 5:open 7:open')
  // a turn that numbers lines and asks nothing: "2" is its second line
  await led($)
  await turnOf($, clock, 't2', 'what shipped?', 'Shipped:\n1. the login fix\n2. the export endpoint')
  await type($, '2: tell me more')
  expect(stateOf(w)).toBe('2:done 5:open 7:open')
  // a turn that asks: "1" is its own first question, and not the list's first row
  await led($)
  await turnOf($, clock, 't3', 'and the toolbox?', 'Two calls for you:\n\n1. Should toolbox drop node 18?\n2. Should toolbox publish weekly?')
  const own = openAsks(w).find((i: any) => i.text.includes('drop node 18'))
  await type($, '1: yes, drop it')
  expect(asksOf(w).find((i: any) => i.id === own.id).state).toBe('done')
  expect(stateOf(w)).toContain('2:done 5:open 7:open')
})

test('"yes", a letter and "yes to all" speak to the list only while nothing has come between', () => {
  const l = parseLedger(MIXED)
  const got = (text: string, view: object) => { const r = answerFromView(l, text, { at: 1_000_000, view: { yours: 3, ids: ['2', '5', '7'], chat: 'front', ...view } }); return r && r.ids.join(',') }
  const one = { ids: ['7'], yours: 1 }
  // front: the one row takes its letter; a list of several takes "yes to all", but no row with options
  expect([got('b', one), got('yes', { ids: ['5'], yours: 1 }), got('yes to all', {})]).toEqual(['7', '5', '2,5'])
  expect([got('b', {}), got('yes', {})]).toEqual([null, null])
  // later: a number, and nothing else
  expect([got('b', { ...one, chat: 'later' }), got('yes', { ids: ['5'], yours: 1, chat: 'later' }), got('yes to all', { chat: 'later' })]).toEqual([null, null, null])
  expect([got('1 b', { ...one, chat: 'later' }), got('2: 30 days', { chat: 'later' })]).toEqual(['7', '5'])
  // given way: nothing at all; and never a number the list did not print, or one of the session's rows
  expect([got('2', { chat: '' }), got('4', {}), got('3 b', { ids: ['2', '5', '1'], yours: 2 })]).toEqual([null, null, null])
})

// A numbered list typed after /ledger is as often new work as answers. "1. fix the login page" and
// "2. add a dark mode" closed rows 1 and 2, recorded as what the person had decided about them.
const VIEW = { ids: ['2', '5', '7'], yours: 3 }
const closes = (text: string, view: object = VIEW, ledger = MIXED) => ['front', 'later'].map(chat => {
  const r = settlePerson(parseLedger(ledger), text, { at: 1_000_000, choiceTurn: '', view: { ...view, chat } })
  return r ? r.ids.map((id: string) => id + (r.ledger.items.find((i: any) => i.id === id).answer.option || '')).join(',') : ''
}).join('/')
const only = (options: object[]) => JSON.stringify({ v: 1, seq: 9, forYouV: 99, items: [ask('7', 'What happens to the v1 routes?', 500_000, { options })] })
const ONE = { ids: ['7'], yours: 1 }

test('numbered lines that are requests of their own close nothing on the list, right after it or later', () => {
  for (const t of [
    '1. fix the login page\n2. add a dark mode', 'please do these:\n1. fix the login page\n2. add a dark mode', '1. fix the login page',
    '1) fix the login page\n2) add a dark mode', '1- fix the login page\n2- add a dark mode', '1.- arregla el login\n2.- modo oscuro', '1a. fix the login page',
    // each opens with a word an answer opens with, or is, and goes on as a request
    '1. use a dark theme\n2. drop the old login page', '1. merge #12 once green', '1. OK button is cut off', '2. all pages need a footer',
    '1. si el login falla muestra el error', '2. no dark mode when printing', '3. a dark mode', '3. add postgres to the acme-web docs',
    'row 3 is misaligned in the table', 'question 2 in the survey has a typo', 'ok for 2 days',
  ]) expect([t, closes(t)]).toEqual([t, '/'])
  // the only row, its options numbers: a new list's "1." is no option 1
  const numbered = only([{ key: '1', text: 'keep them a month' }, { key: '2', text: 'turn them off' }])
  for (const t of ['1. fix the login page\n2. add a dark mode', '2. add a dark mode', '1. 2 new pages']) expect([t, closes(t, ONE, numbered)]).toEqual([t, '/'])
  expect(closes('1. no dark mode when printing', ONE, only([{ key: 'yes', text: 'Yes, turn them off' }, { key: 'no', text: 'No, hold them' }]))).toBe('/')
})

test('...and lines that answer still do: the row alone, its option, an answer word, or words after a colon', () => {
  for (const [t, ids] of [
    ['1', '2'], ['1.', '2'], ['1. yes', '2'], ['1. sí', '2'], ['1. done', '2'], ['1. done, rotated it', '2'], ['1. yes do it', '2'], ['1. ok go ahead', '2'],
    ['2. no, 7 days', '5'], ['2. drop it', '5'], ['no to 2', '5'], ['2: next week', '5'], ['2: fix it next week', '5'], ['question 2: 30 days', '5'],
    ['3. b', '7b'], ['3b', '7b'], ['3 b but only on staging', '7b'], ['3 a please', '7a'], ['3. postgres', '7b'], ['3. use postgres', '7b'], ['3. the second one', '7b'],
    ['1. yes\n2. no\n3. b', '2,5,7b'], ['1. fix the login page\n2. yes', '5'],
  ]) expect([t, closes(t)]).toEqual([t, `${ids}/${ids}`])
  const numbered = only([{ key: '1', text: 'keep them a month' }, { key: '2', text: 'turn them off' }])
  for (const [t, ids] of [['2', '72'], ['2. turn them off', '72'], ['2, but later', '72'], ['1. keep them', '71']]) expect([t, closes(t, ONE, numbered)]).toEqual([t, `${ids}/${ids}`])
})

test('a list of new work typed after /ledger is recorded as that work, and the session is not told it answers anything', async ($, on) => {
  const { clock, w } = await mixed($, on)
  const requests = () => book(w).items.filter((i: any) => i.source === 'user' && Number(i.id) > 9).map((i: any) => `${i.text}:${i.state}${i.about ? ':about' : ''}`)
  await led($)
  const work = 'please do these:\n1. fix the login page\n2. add a dark mode'
  await type($, work)
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  // an item each, exactly as the same message is recorded with no list printed
  expect(requests()).toEqual(requestAsks(work).map((t: string) => `${t}:open`))
  expect(requests().slice(-2)).toEqual(['fix the login page:open', 'add a dark mode:open'])
  const told = notes(w)[notes(w).length - 1]
  expect(told).toContain('Nothing in the message was taken as an answer to that list')
  expect(told).toContain('1 = ledger item 2, "Rotate the staging key in the acme-web dashboard": STILL OPEN. What they wrote as 1 does not read as an answer to it: it is a request of its own')
  expect(told).toContain('Do what the message asks.')
  expect(told).not.toContain("The person's message answers the list")
  expect(told).not.toContain('already recorded and closed')
  // a turn later the list still stands, and a list of work still closes none of it
  await turnOf($, clock, 't1', 'how is the build?', 'Green on every leg.')
  await type($, '1. use a dark theme\n2. drop the old footer')
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  // one of each: the answer is closed, the rest is still asked for, and the note tells them apart
  await led($)
  await type($, '1. done\n2. speed up the acme-web build')
  expect(stateOf(w)).toBe('2:done 5:open 7:open')
  expect(requests().pop()).toBe('1. done 2. speed up the acme-web build:open:about')
  const both = notes(w)[notes(w).length - 1]
  expect(both).toContain('1 = ledger item 2, "Rotate the staging key in the acme-web dashboard": answered, done')
  expect(both).toContain('2 = ledger item 5, "Should billing-svc keep the webhook log for 30 days?": STILL OPEN. What they wrote as 2')
  expect(both).toContain('Read the other numbers in their message by that list.')
  // row 1 is closed now: a new "1." says nothing about it
  await type($, '1. rename the toolbox scripts')
  expect(notes(w)[notes(w).length - 1]).not.toContain('answered from /ledger')
})

test('the commands take the numbers the list shows; "#7" is the item\'s own id, and so is a number after history', async ($, on) => {
  const { clock, w } = await mixed($, on)
  await led($)
  expect(await led($, 'answer 3 b')).toContain('3 answered: b) postgres')
  await settle(clock)
  expect(stateOf(w)).toBe('2:open 5:open 7:done')
  expect(sends(w)[0][6]).toContain('Re your ledger item 7: ')
  expect(await led($, 'close #5')).toContain('closed 5')
  expect(stateOf(w)).toBe('2:open 5:done 7:done')
  await led($, 'history')
  expect(await led($, 'close 2')).toBe('ledger: closed 2')
  expect(stateOf(w)).toBe('2:done 5:done 7:done')
})

test('after /ledger, "2 not yet" answers row 2, and "también" says the yes of the line before; new work and a lone "también" answer nothing', async ($, on) => {
  const { w } = await mixed($, on)
  await led($)
  await type($, '2 también')
  await type($, '2 add a dark mode')
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  await type($, '1 sí, 2 también')
  expect(stateOf(w)).toBe('2:done 5:done 7:open')
  expect(book(w).items.find((i: any) => i.id === '5').answer.text).toBe('también (sí)')
})

test('the owner\'s "2" from their phone answers the same row of the list', async ($, on) => {
  const { clock, w } = await mixed($, on)
  await led($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: '2: 30 days is right', kind: 'owner' }))
  await clock.advance(5_000)
  expect(w.submitted.map(e => e.text)).toEqual(['2: 30 days is right'])
  expect(stateOf(w)).toBe('2:open 5:done 7:open')
})

test('...but not of a list printed after they sent it, when it waited in the queue', async ($, on) => {
  const { clock, w } = await mixed($, on)
  await led($)
  const send = async (n: number, sentAt: number) => {
    w.files.set(`${SPOOL}/1000-${n}.json`, JSON.stringify({ id: `1000-${n}`, text: '2: 30 days is right', kind: 'owner', sentAt }))
    await clock.advance(5_000)
    await $.turn.start({ text: '2: 30 days is right', turnId: `t${n}` })
    await $.turn.complete(done(`t${n}`, 'Noted.'))
    await settle(clock)
  }
  await send(1, 1_000)
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  await send(2, 1_000_000_000)
  expect(stateOf(w)).toBe('2:open 5:done 7:open')
})

test('...and their list of new work from the phone closes no row, and is an item each', async ($, on) => {
  const { clock, w } = await mixed($, on)
  await led($)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: '1. fix the login page\n2. add a dark mode', kind: 'owner' }))
  await clock.advance(5_000)
  expect(stateOf(w)).toBe('2:open 5:open 7:open')
  expect(book(w).items.filter((i: any) => Number(i.id) > 9).map((i: any) => `${i.text}:${i.source}:${i.state}`)).toEqual(['fix the login page:user:open', 'add a dark mode:user:open'])
})

test('the band leads with what waits on the person and names /ledger, at every width it fits, on one row', async ($, on) => {
  await mixed($, on)
  expect(await band($)).toContain('3 for you · /ledger · 2 open · oldest')
  for (const cols of [60, 40, 26]) expect(await band($, cols)).toMatch(/^3 for you · \/ledger/)
  expect(await band($, 8)).toMatch(/^3\?/)
})

test('a task for a third person and a bare name out of a list are not questions to the person; what asks them still is', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = promised([
    { text: 'Sam to call Lee today about the renewal', by: 'other', same: '' },
    { text: 'Ask the reviewer to confirm the export format', by: 'other', same: '' },
    { text: '`suite-hang`', by: 'person', same: '' },
    { text: 'Ask Sam for the signed form', by: 'person', same: '' },
    { text: 'Owner to confirm the export format', by: 'person', same: '' },
    { text: 'rerun the acme-api smoke test', by: 'agent', same: '' },
  ])
  await turn($, clock, 't1', 'Sam to call Lee today about the renewal. Please ask Sam for the signed form, and confirm the export format. I will rerun the acme-api smoke test.')
  expect(asksOf(w).map((i: any) => i.text)).toEqual(['Ask Sam for the signed form', 'Owner to confirm the export format'])
  expect(openPromises(w).map((i: any) => i.text)).toEqual(['rerun the acme-api smoke test'])
  // and the judge is told there is a third answer, with the doubt on the person's side
  expect(w.judged[0]).toContain('Mark those "by":"other"')
  expect(w.judged[0]).toContain('When you cannot tell who has to act, it is "by":"person"')
})

test('numbered questions in a message the agent wrote to someone else are theirs; the person\'s own, however led in, are kept', () => {
  const asks = (lead: string) => turnQuestions(`Done.\n\n${lead}\n1. Can you confirm the export format?\n2. Which port does the preview use?`).length
  for (const lead of ['Message to Sam:', 'I sent the worker this brief:', 'I asked Lee:', '**Mensaje a Sam:**']) expect([lead, asks(lead)]).toEqual([lead, 0])
  for (const lead of ['Two calls for you:', 'Message to send:', 'Ask Sam:', 'Reply to me with:', 'Questions on the email to customers:', 'Before I message Sam:', '']) expect([lead, asks(lead)]).toEqual([lead, 2])
})

// A file from before the split: an open request whose last report said it waits on the person
// was never `waiting`, so it was counted as the session's and the person was never shown it. It
// is the session's still; what the person must do for it is a step of its own, made on the first
// read of the file, and only that step is the person's.
test('an old open item whose report waits on the person stays the session\'s, and its step is theirs; one waiting on CI, and a lead\'s, get none; nothing is deleted', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 3, items: [
    { id: '1', text: 'tell me which region for acme-api', at: 900_000, state: 'open', source: 'user', progress: { at: 950_000, reason: 'waits on the person: their pick of region' } },
    { id: '2', text: 'ship the acme-web build', at: 900_000, state: 'open', source: 'user', progress: { at: 950_000, reason: 'CI is running on the PR' } },
    { id: '3', text: 'add the toolbox export', at: 900_000, state: 'open', source: 'fleet', progress: { at: 950_000, reason: 'waits on the person: their pick of format' } },
  ] }))
  await start($)
  await type($, 'status?')
  expect(await band($)).toContain('1 for you · /ledger')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
  const after = book(w).items
  expect(after.slice(0, 3).map((i: any) => [i.id, i.state])).toEqual([['1', 'waiting'], ['2', 'open'], ['3', 'open']])
  const step = after.find((i: any) => i.via === 'step')
  expect(step).toEqual(expect.objectContaining({ source: 'question', state: 'open', text: 'Your pick of region' }))
  expect(after[0].awaits).toEqual([step.id])
  expect(after.filter((i: any) => i.via === 'step').length).toBe(1)
  // the person's part of the status note is the step, saying what it unblocks
  const all = notes(w)[notes(w).length - 1]
  const note = all.slice(all.indexOf('[ghostfleet ledger: waiting on the person]'))
  expect(note).toContain('Your pick of region')
  expect(note).toContain('tell me which region for acme-api')
  expect(note).not.toContain('ship the acme-web build')
  expect(note).not.toContain('add the toolbox export')
  void clock
})

// ── ONCE: every waiting-on-you list, closing choice and judge line, one item each ─────────
// Measured: a lead's status turn with a "Waiting on you" heading over four bullets, mid-turn,
// read as no item at all; so did a Spanish "Pendiente tuyo" list closing on an inline choice.
const STATUS = `Here is where things stand.

**Waiting on you**
- Review and merge #212 (the acme-api rate-limit fix); CI is green.
- Pick the billing-svc webhook store: sqlite or postgres.
- Rotate the staging API key in the acme-web dashboard; I can't reach it.
- Say whether the toolbox release goes out Friday or waits for the docs.

**Possibly stalled**
- The acme-web preview deploy has not reported back in 40 minutes.

Everything else is moving. The scratch worker is idle and can take the next task.`
const REWORDED = `Status update.

Waiting on you:
1. #212: the acme-api rate-limit fix is ready for your review and merge.
2. The billing-svc webhook store still needs your pick (sqlite vs postgres).
3. The staging API key in the acme-web dashboard needs rotating by you.
4. Toolbox release: Friday, or after the docs?

Possibly stalled: the acme-web preview deploy.`
const THIRD = `Status update.

## Waiting on you
- #212, the acme-api rate-limit fix, still needs your review and merge.
- Pick the billing-svc webhook store (sqlite or postgres).
- Decide on the toolbox release: Friday, or after the docs.

The rest is moving.`
const ES = `Listo, el fix de caché ya está en #171.

**Pendiente tuyo**
- Revisar y mergear #171 cuando puedas.
- Decidir si #172 y #173 salen juntos.

¿Sigo con 1 (#171), 2 (#172 y #173) o 3 (retomar los cuatro workers)?`
const asksOf = (w: World) => book(w).items.filter((i: any) => i.source === 'question')
const openAsks = (w: World) => asksOf(w).filter((i: any) => i.state === 'open')
const turnOf = async ($: any, clock: any, turnId: string, prompt: string, answer: string) => {
  await clock.advance(COOLDOWN)
  await type($, prompt)
  await $.turn.start({ text: prompt, turnId })
  await $.turn.complete(done(turnId, answer))
  await settle(clock)
}

test('a waiting-on-you section mid-turn is one item per line, listed again in other words the same items, and a line a later list leaves out stays open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'check on the workers', STATUS)
  const first = openAsks(w)
  expect(first.map((i: any) => [i.n, i.via])).toEqual([[1, 'section'], [2, 'section'], [3, 'section'], [4, 'section']])
  expect(first.map((i: any) => i.text)).toEqual([
    'Review and merge #212 (the acme-api rate-limit fix); CI is green.', 'Pick the billing-svc webhook store: sqlite or postgres.',
    'Rotate the staging API key in the acme-web dashboard; I can\'t reach it.', 'Say whether the toolbox release goes out Friday or waits for the docs.',
  ])
  // the section after it is not the person's
  expect(asksOf(w).some((i: any) => /preview deploy/.test(i.text))).toBe(false)
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 4 }))
  expect(await band($)).toContain('4 for you · /ledger')
  // the same four, worded otherwise and numbered: four, not eight, by the same ids, newest words
  await turnOf($, clock, 't2', 'and now?', REWORDED)
  expect(asksOf(w).length).toBe(4)
  expect(openAsks(w).map((i: any) => i.id)).toEqual(first.map((i: any) => i.id))
  expect(openAsks(w)[0].text).toContain('ready for your review and merge')
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 4 }))
  // a third list without the key rotation: nobody answered it, so it still waits
  await turnOf($, clock, 't3', 'and now?', THIRD)
  expect(openAsks(w).map((i: any) => i.id)).toEqual(first.map((i: any) => i.id))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 4 }))
  // a turn with no list leaves them alone
  await turnOf($, clock, 't4', 'merge the docs PR', 'Merged the docs PR.')
  expect(openAsks(w).length).toBe(4)
  expect(asksOf(w).length).toBe(4)
})

test('a relisted line the words cannot pair is put to the judge: paired, it keeps its id; unpaired, both are open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  let pair = true
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
    const k = prompt.indexOf('Still open from its earlier lists:')
    const old = k < 0 ? [] : [...prompt.slice(k).matchAll(/^(\d+): /gm)].map(m => m[1])
    const relisted = pair && old.length ? [{ new: 'N1', old: old[0] }] : []
    return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'done', reason: 'r' })), promises: [], relisted }), usage: {} }
  }
  await turnOf($, clock, 't1', 'check on the workers', 'Waiting on you:\n- Approve the acme-api deploy window.')
  const [one] = openAsks(w)
  await turnOf($, clock, 't2', 'and now?', 'Waiting on you:\n- Say yes or no to Tuesday night for shipping.')
  expect(w.judged[w.judged.length - 1]).toContain('THE AGENT LISTED AGAIN WHAT WAITS ON THE PERSON')
  expect(openAsks(w).map((i: any) => [i.id, i.text])).toEqual([[one.id, 'Say yes or no to Tuesday night for shipping.']])
  expect(asksOf(w).length).toBe(1)
  // the other direction: the judge pairs nothing, so they are two things, and neither was answered
  pair = false
  await turnOf($, clock, 't3', 'and now?', 'Waiting on you:\n- Send me the billing-svc vendor contract.')
  expect(openAsks(w).map((i: any) => i.text)).toEqual(['Say yes or no to Tuesday night for shipping.', 'Send me the billing-svc vendor contract.'])
  expect(book(w).relist).toBeUndefined()
})

// ── ONE ASK, ONE ITEM: the same thing asked again, wherever it is asked ──────────────────────
// Measured on a real lead: one pending thing open two or three times, once from its numbered
// question, once from a line of a later list, once more from the judge's reading of a third turn.
const STORE = 'Two calls before I go on:\n\n1. Should billing-svc use sqlite or postgres for the webhook log?\n2. Can I turn off the acme-api v1 routes on Friday?'
// a judge that pairs line N<k> with the earlier item whose text holds `old`, and adds what `extra` says
const pairing = (pairs: [string, string][], extra: (prompt: string) => object = () => ({})) => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  const lines = [...prompt.matchAll(/^(N\d+): (.*)$/gm)], k = prompt.indexOf('Still open from its earlier lists:')
  const olds = k < 0 ? [] : [...prompt.slice(k).matchAll(/^(\d+): (.*)$/gm)]
  const relisted = pairs.map(([line, old]) => ({ new: (lines.find(m => m[2].includes(line)) || [])[1], old: (olds.find(m => m[2].includes(old)) || [])[1] })).filter(p => p.new && p.old)
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'done', reason: 'r' })), promises: [], relisted, ...extra(prompt) }), usage: {} }
}

test('a numbered question said again in a list is that one item: its id, its question and its answers kept, asked again, and one call to the judge', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'wire the webhook log', STORE)
  const [store, routes] = openAsks(w)
  w.judge = pairing([['store', 'sqlite or postgres'], ['retire', 'v1 routes']])
  const calls = w.judged.length
  await turnOf($, clock, 't2', 'and now?', 'Status.\n\n**Waiting on you**\n- The webhook events store.\n- Your go-ahead to retire v1.')
  expect(w.judged.length).toBe(calls + 1)
  // the new line is shown once, as the line to pair: listed as open too, a real judge paired it with itself
  expect(w.judged[calls].split('\n').filter(l => l.includes('The webhook events store.') && /^(N?\d+): /.test(l))).toEqual(['N1: The webhook events store.'])
  expect(openAsks(w).map((i: any) => [i.id, i.text])).toEqual([[store.id, store.text], [routes.id, routes.text]])
  expect(openAsks(w).every((i: any) => i.askedAgain > i.at)).toBe(true)
  // nothing is deleted: the copy says which item it is
  const copies = asksOf(w).filter((i: any) => i.state !== 'open')
  expect(copies.map((i: any) => [i.state, i.reason])).toEqual([['dropped', `the same as ${store.id}`], ['dropped', `the same as ${routes.id}`]])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 2 }))
  // the number in front of them now is the list's, and its words still answer the question
  await type($, '1. postgres')
  expect(asksOf(w)[0]).toEqual(expect.objectContaining({ state: 'done', answer: expect.objectContaining({ text: '1. postgres' }) }))
  expect(openAsks(w).map((i: any) => i.id)).toEqual([routes.id])
})

test('two different asks stay two: whatever the judge pairs, staging is not production, and with no judge both are kept', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'ship acme-web', 'Waiting on you:\n- Approve the staging deploy of acme-web.\n- Rotate the acme-web key.')
  w.judge = pairing([['production', 'staging'], ['acme-api', 'acme-web key']])
  await turnOf($, clock, 't2', 'and now?', 'Waiting on you:\n- Approve the production deploy of acme-web.\n- Rotate the acme-api key.')
  expect(w.judged[w.judged.length - 1]).toContain('N1: Approve the production deploy of acme-web.')
  expect(openAsks(w).map((i: any) => i.text)).toEqual(['Approve the staging deploy of acme-web.', 'Rotate the acme-web key.', 'Approve the production deploy of acme-web.', 'Rotate the acme-api key.'])
  // the same target in other words is one, with no judge at all
  w.judge = () => ({ isAnswered: false, reason: 'timeout', usage: {} })
  await turnOf($, clock, 't3', 'and now?', 'Waiting on you:\n- Your approval for the production deploy of acme-web.\n- Pick a colour for the export button.')
  expect(openAsks(w).length).toBe(5)
  expect(openAsks(w)[2]).toEqual(expect.objectContaining({ text: 'Your approval for the production deploy of acme-web.', askedAgain: expect.any(Number) }))
})

test('asked again in prose, the item says so; a report the judge calls theirs is no item; a request held on an open question gets no second one', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'wire the webhook log', STORE)
  const [store] = openAsks(w)
  // the judge is shown what is open, names it, and files a report beside it
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
    return { isAnswered: true, usage: {}, text: JSON.stringify({
      items: ids.map(id => ({ id, status: 'in-progress', reason: 'waits on the person: where webhook events live', same: store.id })), waitingOnPerson: true,
      promises: [{ text: 'Choose where webhook events live', by: 'person', same: store.id }, { text: 'Leans toward not building the export; waits on the docs review', by: 'person' }, { text: 'Header fix', by: 'person' }],
    }) }
  }
  await turnOf($, clock, 't2', 'ship the webhook log', 'I still need your pick of where webhook events live.\n\n1. Header fix — running in a worker')
  expect(openAsks(w).map((i: any) => i.id)).toEqual([store.id, openAsks(w)[1].id])
  expect(asksOf(w).length).toBe(2)
  expect(openAsks(w)[0]).toEqual(expect.objectContaining({ text: store.text, n: 1, askedAgain: expect.any(Number) }))
  expect(book(w).items.find((i: any) => i.text === 'ship the webhook log')).toEqual(expect.objectContaining({ state: 'waiting', awaits: [store.id] }))
})

test('a new question beside open ones makes no call of its own', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'wire the webhook log', STORE)
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: '', turnId: 't2' })
  const calls = w.judged.length
  await $.turn.complete(done('t2', 'One more:\n\n1. Which colour for the export button?'))
  await settle(clock)
  expect(w.judged.length).toBe(calls)
  expect(openAsks(w).length).toBe(3)
  expect(book(w).relist).toBeUndefined()
})

test('ledger_add of the request itself is that request; of one part of it, or of anything else, an item of its own', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'fix the login redirect on acme-web')
  await $.turn.start({ text: 'fix the login redirect on acme-web', turnId: 't1' })
  expect(await tool($, ADD, { text: 'Fix acme-web login redirect', context: 'The redirect sends people to the old login page.' })).toBe('ledger: already tracking it as 1')
  expect(book(w).items.map((i: any) => [i.text, i.askedAgain > 0, i.plain && i.plain.text])).toEqual([['fix the login redirect on acme-web', true, 'The redirect sends people to the old login page.']])
  expect(await tool($, ADD, { text: 'Fix the login redirect on acme-api' })).toBe('ledger: tracking 2')
})

test('a Spanish "Pendiente tuyo" list is two items and its closing inline choice is one, which "2" answers alone', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'cómo vamos con la caché', ES)
  const items = openAsks(w)
  expect(items.map((i: any) => i.via)).toEqual(['section', 'section', 'choice'])
  expect(items.slice(0, 2).map((i: any) => i.text)).toEqual(['Revisar y mergear #171 cuando puedas.', 'Decidir si #172 y #173 salen juntos.'])
  expect(items.slice(0, 2).every((i: any) => !i.n)).toBe(true)
  const choice = items[2]
  expect(choice.options).toEqual([{ key: '1', text: '#171' }, { key: '2', text: '#172 y #173' }, { key: '3', text: 'retomar los cuatro workers' }])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 3 }))
  await type($, '2')
  expect(asksOf(w).find((i: any) => i.id === choice.id)).toEqual(expect.objectContaining({ state: 'done', answer: expect.objectContaining({ option: '2' }) }))
  expect(openAsks(w).map((i: any) => i.id)).toEqual([items[0].id, items[1].id])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 2 }))
})

test('what the judge reads as asked of the person is one item; the same thing in a later section is still that one', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdictOf(() => 'in-progress', { promises: [{ text: 'Review the billing-svc PR #300', by: 'person' }, { text: 'Open the follow-up issue', by: 'agent' }] })
  await turnOf($, clock, 't1', 'get the billing-svc webhooks in', 'Pushed. Te toca revisar el PR #300 de billing-svc antes de que lo mergee; abro el issue de seguimiento después.')
  expect(openAsks(w).map((i: any) => [i.text, i.via])).toEqual([['Review the billing-svc PR #300', 'judge']])
  // the agent's own promise stays the agent's
  expect(book(w).items.filter((i: any) => i.source === 'promise').map((i: any) => i.text)).toEqual(['Open the follow-up issue'])
  const [ask] = openAsks(w)
  w.judge = verdictOf(() => 'in-progress', { promises: [{ text: 'Review billing-svc PR #300', by: 'person', same: '' }] })
  await turnOf($, clock, 't2', 'and now?', 'Still waiting.\n\n**Waiting on you**\n- Review billing-svc PR #300 before I merge it.')
  expect(asksOf(w).length).toBe(1)
  expect(openAsks(w).map((i: any) => [i.id, i.text])).toEqual([[ask.id, 'Review billing-svc PR #300 before I merge it.']])
  // and named by id, a judge line in other words adds nothing either
  w.judge = verdictOf(() => 'in-progress', { promises: [{ text: 'Give the go-ahead on the webhook change', by: 'person', same: ask.id }] })
  await turnOf($, clock, 't3', 'and now?', 'Waiting on your review of #300.')
  expect(asksOf(w).length).toBe(1)
})

test('a request held on the person stays the agent\'s and off the person\'s count; its step is theirs, and answering the step wakes it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
    return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'in-progress', reason: 'waits on the person: their pick of region for billing-svc' })), promises: [], waitingOnPerson: true }), usage: {} }
  }
  await turnOf($, clock, 't1', 'choose the billing-svc region and deploy it', 'Deployed to staging. Before production I need your pick of region.')
  const owed = book(w).items.find((i: any) => i.source === 'user')
  expect(owed.state).toBe('waiting')
  const steps = asksOf(w)
  expect(steps.map((i: any) => [i.via, i.text])).toEqual([['step', 'Your pick of region for billing-svc']])
  expect(owed.awaits).toEqual([steps[0].id])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
  expect(await band($)).toContain('1 for you · /ledger')
  // the agent's own list still has it, as waiting on the step
  const listed = { text: listing(book(w), 1_000_000 + COOLDOWN) }
  expect(listed.text).toMatch(new RegExp(`^\\s*${owed.id}\\s+waiting\\s+user .*\\[waits on you: ${steps[0].id}\\]`, 'm'))
  expect(listed.text).toContain(`for you (1)`)
  // a new request is no answer to it
  await type($, 'also tag the release')
  expect(asksOf(w)[0].state).toBe('open')
  // "ok" answers the one thing asked, and the held request is the agent's move again
  await type($, 'ok')
  expect(asksOf(w)[0]).toEqual(expect.objectContaining({ state: 'done' }))
  const woke = book(w).items.find((i: any) => i.id === owed.id)
  expect(woke.state).toBe('open')
  expect(rec(w).ledger.for_you ?? 0).toBe(0)
})

test('a plain done report asks the person nothing, a sentence that starts "for you" is no heading, and nothing a lead\'s brief turn lists is theirs', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'ship the rate-limit fix', 'Done. Merged #212 and deployed acme-api.\n\nFor you to know, the docs are live too.\n\n1. the rate-limit fix\n2. the docs page\n\nWant me to open the follow-up PR?')
  expect(asksOf(w)).toEqual([])
  expect(rec(w).ledger.for_you ?? 0).toBe(0)
  // the other direction, a lead's brief: its status list answers the lead
  const brief = 'report the acme-api status back to me'
  w.files.set(MARKS, mark(brief, 1_000_000 + COOLDOWN * 2 - 1000))
  await clock.advance(COOLDOWN)
  await type($, brief)
  await $.turn.start({ text: brief, turnId: 't2' })
  await $.turn.complete(done('t2', STATUS))
  await settle(clock)
  expect(asksOf(w)).toEqual([])
})

// WHAT IS PENDING NOW SHOWS ON DEPLOY: a ledger written before this code, and the session's last
// turn in its transcript, read once at the first start.
const UPGRADE_LEDGER = JSON.stringify({ v: 1, seq: 1, items: [
  { id: '1', text: 'check on the workers', at: 900_000, state: 'done', source: 'user', closedBy: 'judge', closedAt: 950_000 },
] })
test('on the first start after the upgrade, a master\'s last turn shows what it listed, once; a worker\'s, or one the person has answered since, shows nothing', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(FILE, JSON.stringify({ ...BASE, slot: 'master' }))
  w.files.set(LEDGER, UPGRADE_LEDGER)
  w.transcript = [{ role: 'user', text: 'check on the workers', toolUses: [] }, { role: 'assistant', text: STATUS, toolUses: [] }]
  await start($)
  await settle(clock)
  expect(openAsks(w).map((i: any) => i.text)).toEqual([
    'Review and merge #212 (the acme-api rate-limit fix); CI is green.', 'Pick the billing-svc webhook store: sqlite or postgres.',
    'Rotate the staging API key in the acme-web dashboard; I can\'t reach it.', 'Say whether the toolbox release goes out Friday or waits for the docs.',
  ])
  expect(book(w).forYouV).toBe(2)
  expect(book(w).items[0]).toEqual(expect.objectContaining({ id: '1', state: 'done' }))
  expect(await band($)).toContain('4 for you · /ledger')
  // a second read, and a second start: nothing more
  await clock.advance(COOLDOWN)
  await band($)
  await start($)
  await settle(clock)
  expect(asksOf(w).length).toBe(4)
  // ...and what stops a later process is the stamp on the file, not this one's memory of it
  expect(upgradeForYou(parseLedger(w.files.get(LEDGER) ?? ''), STATUS, { at: 2_000_000 })).toBeNull()
  const fresh = upgradeForYou(parseLedger(UPGRADE_LEDGER), STATUS, { at: 2_000_000 })
  expect(fresh && fresh.items.filter((i: any) => i.source === 'question').length).toBe(4)
})

test('the upgrade reads no worker\'s turn and no turn the person has answered, and stamps the file either way', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(LEDGER, UPGRADE_LEDGER)
  w.transcript = [{ role: 'user', text: 'check on the workers', toolUses: [] }, { role: 'assistant', text: STATUS, toolUses: [] }]
  await start($)
  await settle(clock)
  expect(asksOf(w)).toEqual([])
  expect(book(w).forYouV).toBe(2)
})

test('the upgrade of a master whose person wrote after its last turn lists nothing from that turn', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  w.files.set(FILE, JSON.stringify({ ...BASE, slot: 'master' }))
  w.files.set(LEDGER, UPGRADE_LEDGER)
  w.transcript = [{ role: 'user', text: 'check on the workers', toolUses: [] }, { role: 'assistant', text: STATUS, toolUses: [] }, { role: 'user', text: 'merged 212', toolUses: [] }]
  await start($)
  await settle(clock)
  expect(asksOf(w)).toEqual([])
  expect(book(w).forYouV).toBe(2)
})

// ── ANSWERED IN THE PERSON'S OWN WORDS ─────────────────────────────────────────────────────
// What the person answered in a sentence closed nothing: only a number, the queue's buttons or
// `fleet-ledger answer` did, and the item sat in their queue beside the conversation that had
// settled it. Their own turn's judge is now shown their message and what is open for them, and
// says which it answers. Only an answer closes one: these rows run both directions.
// A judge that reads the person section as a model would, from a table: [what the item asks,
// the words in the message that answer it, the option those words pick]. Everything else open.
const reads = (table: [RegExp, string, string?][], status: (id: string) => string = () => 'open', extra: object = {}) => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  const k = prompt.indexOf("THE PERSON'S OWN MESSAGE")
  const msg = k < 0 ? '' : prompt.slice(k).split('<<<\n')[1].split('\n>>>')[0]
  const answered = k < 0 ? [] : [...prompt.slice(k).matchAll(/^Q(\d+)[^:]*: (.*)$/gm)].flatMap(m =>
    table.filter(([re, words]) => re.test(m[2]) && msg.includes(words)).slice(0, 1).map(([, words, option]) => ({ id: `Q${m[1]}`, words, option: option ?? '' })))
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: status(id), reason: 'r' })), promises: [], answered, ...extra }), usage: {} }
}
// A judge that reads an answer into anything: every item it is shown, answered with `words`.
const claims = (words: string, option = '') => (prompt: string) => {
  const ids = [...prompt.matchAll(/^(\d+) \[/gm)].map(m => m[1])
  const qs = [...prompt.matchAll(/^Q(\d+)[^:]*: /gm)].map(m => ({ id: `Q${m[1]}`, words, option }))
  return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'open', reason: 'r' })), promises: [], answered: qs }), usage: {} }
}
const PICKS = 'Wired the interface. Two calls before I go on:\n\n1. Should billing-svc use sqlite or postgres for the webhook log?\n2. Should billing-svc keep the webhook log for 30 days?'
const personPart = (prompt: string) => { const k = prompt.indexOf("THE PERSON'S OWN MESSAGE"); return k < 0 ? '' : prompt.slice(k) }

test('a question answered in free words closes as the person\'s, in their words; the request held on it is handed back once both are', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = said('waits on the person: their pick of store', () => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'choose the billing-svc store and wire it', PICKS)
  const [q1, q2] = asksOf(w)
  const owed = book(w).items.find((i: any) => i.source === 'user')
  expect(owed.awaits).toEqual([q1.id, q2.id])
  // no number in it: nothing settles as it is typed
  w.judged = []
  w.judge = reads([[/sqlite or postgres/, 'use postgres for the webhook log']])
  await turnOf($, clock, 't2', 'use postgres for the webhook log, it is already backed up', 'Switched the store to postgres.')
  // the judge was shown both, the message, and what it replied to
  const shown = personPart(w.judged.join('\n'))
  expect(shown).toContain('use postgres for the webhook log, it is already backed up')
  expect(shown).toContain(`Q${q1.id}: Should billing-svc use sqlite or postgres`)
  expect(shown).toContain(`Q${q2.id}: Should billing-svc keep the webhook log`)
  expect(shown).toContain('Two calls before I go on')
  const one = asksOf(w).find((i: any) => i.id === q1.id)
  expect(one).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person', answer: expect.objectContaining({ text: 'use postgres for the webhook log', via: 'chat' }) }))
  expect(asksOf(w).find((i: any) => i.id === q2.id).state).toBe('open')
  expect(book(w).items.find((i: any) => i.id === owed.id)).toEqual(expect.objectContaining({ state: 'waiting', awaits: [q2.id] }))
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 1 }))
  // the second, in Spanish: the request is the session's move again, with their words
  w.judge = reads([[/30 days/, 'déjalo 30 días']])
  await turnOf($, clock, 't3', 'sí, déjalo 30 días', 'Set the retention to 30 days.')
  expect(asksOf(w).find((i: any) => i.id === q2.id)).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person' }))
  const woke = book(w).items.find((i: any) => i.id === owed.id)
  expect(woke.state).toBe('open')
  expect(woke.replies.map((r: any) => r.text)).toContain('sí, déjalo 30 días')
  expect(rec(w).ledger.for_you ?? 0).toBe(0)
})

test('"ya está" closes the step it covers and hands its request back; the other step, and its request, stay', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = said('waits on the person: rotate the staging API key in the acme-web dashboard', () => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'deploy acme-web to staging', 'Built it. The deploy needs the staging key rotated first, in the dashboard.')
  w.judge = (prompt: string) => {
    const ids = [...prompt.matchAll(/^(\d+) \[request[^:]*: (.*)$/gm)].filter(m => /toolbox/.test(m[2])).map(m => m[1])
    return { isAnswered: true, text: JSON.stringify({ items: ids.map(id => ({ id, status: 'in-progress', reason: 'waits on the person: their pick of the release day' })), promises: [], waitingOnPerson: true }), usage: {} }
  }
  await turnOf($, clock, 't2', 'publish the toolbox release', 'Ready to publish. Which day should it go out?')
  const steps = asksOf(w).filter((i: any) => i.via === 'step')
  expect(steps.map((i: any) => i.text)).toEqual(['Rotate the staging API key in the acme-web dashboard', 'Your pick of the release day'])
  const [deploy, release] = book(w).items.filter((i: any) => i.source === 'user' && i.awaits)
  w.judge = reads([[/Rotate the staging/, 'ya está']])
  await turnOf($, clock, 't3', 'ya está, la rotamos', 'Deploying now.')
  expect(asksOf(w).map((i: any) => [i.text, i.state])).toEqual([
    ['Rotate the staging API key in the acme-web dashboard', 'done'], ['Your pick of the release day', 'open'],
  ])
  expect(steps[0].id && asksOf(w)[0].answer).toEqual(expect.objectContaining({ text: 'ya está', via: 'chat' }))
  expect(book(w).items.find((i: any) => i.id === deploy.id).state).toBe('open')
  expect(book(w).items.find((i: any) => i.id === release.id).state).toBe('waiting')
})

test('a message about something else leaves every item open: the judge answers none, and one that reads an answer into it is held to the message', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = said('waits on the person: their pick of store', () => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'choose the billing-svc store and wire it', PICKS)
  // an honest judge: shown both, answers neither
  w.judged = []
  w.judge = reads([[/sqlite or postgres/, 'use postgres']])
  await turnOf($, clock, 't2', 'also tag the acme-api release', 'Tagged v2.3.0.')
  expect(personPart(w.judged.join('\n'))).toContain('also tag the acme-api release')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open'])
  // one that claims both, quoting words the message does not hold
  w.judge = claims('use postgres')
  await turnOf($, clock, 't3', 'and bump the toolbox version', 'Bumped it to 1.4.0.')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open'])
  expect(rec(w).ledger).toEqual(expect.objectContaining({ for_you: 2 }))
})

test('"la 2" still closes the closing choice by its number as it is typed; the judge is shown only what is left', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'cómo vamos?', ES)
  const choice = asksOf(w).find((i: any) => i.via === 'choice')
  await clock.advance(COOLDOWN)
  await type($, 'la 2')
  expect(asksOf(w).find((i: any) => i.id === choice.id)).toEqual(expect.objectContaining({ state: 'done', answer: expect.objectContaining({ option: '2' }) }))
  expect(asksOf(w).find((i: any) => i.id === choice.id).answer.via).toBeUndefined()
  w.judged = []
  w.judge = reads([])
  await $.turn.start({ text: 'la 2', turnId: 't2' })
  await $.turn.complete(done('t2', 'Saco #172 y #173 juntos.'))
  await settle(clock)
  const shown = personPart(w.judged.join('\n'))
  expect(shown).toMatch(/^Q\d+: Revisar y mergear #171/m)
  expect(shown).toMatch(/^Q\d+: Decidir si #172 y #173/m)
  expect(shown).not.toContain(`Q${choice.id}:`)
  expect(asksOf(w).filter((i: any) => i.via === 'section').map((i: any) => i.state)).toEqual(['open', 'open'])
})

test('an unrelated "ok" leaves the decision cards open: not by number, never shown to the judge, never closed by one that says so', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  await type($, 'what do you need from me on acme-api?')
  await $.turn.start({ text: 'what do you need from me on acme-api?', turnId: 't1' })
  await clock.advance(1000)
  w.files.set(LEDGER, JSON.stringify(askOwner(book(w), CARDS, { nowMs: 1_001_000 }).ledger))
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await $.turn.complete(done('t1', 'Two calls for you, on your list as cards.'))
  await settle(clock)
  await turnOf($, clock, 't2', 'deploy acme-web', 'Deployed acme-web.')
  w.judged = []
  w.judge = claims('ok', 'a')
  await turnOf($, clock, 't3', 'ok', 'Anything else?')
  expect(w.judged.join('\n')).not.toContain("THE PERSON'S OWN MESSAGE")
  expect(asksOf(w).filter((i: any) => i.via === 'ask').map((i: any) => i.state)).toEqual(['open', 'open'])
  // the same judge on words that DO answer the second card: closed, with the option the words name
  w.judge = reads([[/Which store/, 'postgres, it is already backed up', 'a']])
  await turnOf($, clock, 't4', 'postgres, it is already backed up', 'Noted.')
  const store = asksOf(w).find((i: any) => /Which store/.test(i.text))
  expect(store).toEqual(expect.objectContaining({ state: 'done', closedBy: 'person', answer: expect.objectContaining({ option: 'b' }) }))
  expect(asksOf(w).find((i: any) => /v1 routes/.test(i.text)).state).toBe('open')
})

test("a lead's brief turn is never read for the person's answers, though its words would answer one; the person's own next words are", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdictOf(() => 'done', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'what is left on billing-svc?', PICKS)
  expect(book(w).items.filter((i: any) => i.state === 'open' && i.source !== 'question')).toEqual([])
  // a brief: no person section, nothing of theirs closes
  w.judged = []
  w.judge = claims('use postgres')
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'use postgres and rebase onto staging' }))
  await clock.advance(COOLDOWN)
  await $.turn.start({ text: 'use postgres and rebase onto staging', turnId: 't2' })
  await $.turn.complete(done('t2', 'Rebased.'))
  await settle(clock)
  expect(w.judged.join('\n')).not.toContain("THE PERSON'S OWN MESSAGE")
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open'])
  // the person's own words on the next turn are read, and close the one they answer
  w.judge = reads([[/sqlite or postgres/, 'go with postgres']])
  await turnOf($, clock, 't3', 'go with postgres', 'On it.')
  expect(asksOf(w).map((i: any) => [i.state, i.answer?.text ?? ''])).toEqual([['done', 'go with postgres'], ['open', '']])
})

// WHAT AN ITEM IS ABOUT, through the engine (the paths and the words are test/run.sh's). The first
// is stored as the turn ends, with no model; the judge's own comes in the call that turn makes
// anyway, which is given the room for it, and a judge that fails takes nothing away.
const HOLD = 'The hold stops a charge once a card has failed twice.\n\n1. Can I put it on acme-web and toolbox?\n2. Should it email the customer?'
const aboutOf = (w: World) => asksOf(w).map((i: any) => [i.plain?.by, i.plain?.text])
const FALLBACK = 'The hold stops a charge once a card has failed twice.\nYou asked: "stop charging a card that failed twice"'

test('each question says what it is about as the turn ends; the judge says it better in the one call it makes, and no other turn is asked', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  const calls: any[] = []
  await start($)
  w.judge = (prompt, call) => {
    calls.push({ context: prompt.includes('"contexts"'), max: call.maxTokens, before: aboutOf(w) })
    return { isAnswered: true, usage: {}, text: JSON.stringify({ items: [{ id: '1', status: 'done' }], promises: [], waitingOnPerson: true,
      contexts: [{ id: 'C2', text: 'A yes puts the hold on both services.' }, { id: 'C3', text: 'It would tell 4500 customers.' }] }) }
  }
  await turnOf($, clock, 't1', 'stop charging a card that failed twice', HOLD)
  // stored before the judge answered, so nobody reading the queue in between sees a bare line
  expect(calls[0].before).toEqual([['turn', FALLBACK], ['turn', FALLBACK]])
  // the judge's on the one it could ground; the figure the turn never wrote is not believed
  expect(aboutOf(w)).toEqual([['judge', 'A yes puts the hold on both services.'], ['turn', FALLBACK]])
  await turnOf($, clock, 't2', 'rename the toolbox flag', 'Renamed.')
  expect(calls.map(c => c.context)).toEqual([true, false])
  expect(calls[0].max).toBeGreaterThan(calls[1].max)
})

test('a judge that fails leaves each question with what the turn itself says', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = () => ({ isAnswered: false, reason: 'error' })
  await turnOf($, clock, 't1', 'stop charging a card that failed twice', HOLD)
  expect(book(w).judge.ok).toBe(false)
  expect(aboutOf(w)).toEqual([['turn', FALLBACK], ['turn', FALLBACK]])
})

// ── A NUMBER SAYS WHICH QUESTION, NEVER THAT IT WAS ANSWERED ─────────────────────────────
// The readings, message by message in both languages, are test/run.sh's. These are the two that were
// reported, through the engine: a list of new work typed after a turn that asked, and "si" to it.
const THREE_ASKS = 'Three calls:\n\n1. Should acme-api keep the v1 export?\n2. Should billing-svc keep the webhook log for 30 days?\n3. Should toolbox drop node 18?'
const NEW_WORK = '1. make the header smaller 2. add a dark theme'
const asksTyped = (w: World) => book(w).items.filter((i: any) => i.source === 'user').map((i: any) => i.text)

test('a list of new work typed after three questions closes none of them, is a request each, and is no answer on record', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'plan the acme-web release', THREE_ASKS)
  // a judge that pairs each line with the question of its number: held to the same test
  w.judge = (prompt: string) => {
    const words = ['make the header smaller', 'add a dark theme']
    const qs = [...prompt.matchAll(/^Q(\d+)[^:]*: /gm)].map(m => m[1]).sort((a, b) => Number(a) - Number(b)).slice(0, 2)
    return { isAnswered: true, text: JSON.stringify({ items: [], promises: [], answered: qs.map((id, k) => ({ id: `Q${id}`, words: words[k], option: '' })) }), usage: {} }
  }
  w.judged = []
  await turnOf($, clock, 't2', NEW_WORK, 'Both are in.')
  expect(personPart(w.judged.join('\n'))).toContain('STILL OPEN FOR THE PERSON')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open', 'open'])
  expect(asksTyped(w)).toEqual(['plan the acme-web release', 'make the header smaller', 'add a dark theme'])
  expect(ownerAnswers(book(w))).toEqual([])
  // the other direction: lines that answer close theirs, each once on record as that question's
  await clock.advance(COOLDOWN)
  await type($, '1. yes\n2. no, 7 days')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['done', 'done', 'open'])
  expect(ownerAnswers(book(w)).map((a: any) => [a.how, a.answer])).toEqual([['question', '1. yes'], ['question', '2. no, 7 days']])
})

test('"si" right after three yes-or-no questions answers all three and is no item of its own', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'plan the acme-web release', THREE_ASKS)
  await clock.advance(79_000)
  await type($, 'si')
  expect(asksOf(w).map((i: any) => [i.state, i.answer?.text])).toEqual([['done', 'si'], ['done', 'si'], ['done', 'si']])
  expect(asksTyped(w)).toEqual(['plan the acme-web release'])
  expect(ownerAnswers(book(w)).map((a: any) => a.how)).toEqual(['question', 'question', 'question'])
})

test('a yes is to the last thing asked: a later turn that ends on a question of its own takes it, one that asks nothing does not', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'open')
  await turnOf($, clock, 't1', 'plan the acme-web release', THREE_ASKS)
  await turnOf($, clock, 't2', 'push the toolbox branch', 'Pushed. Shall I tag it too?')
  await type($, 'yes')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open', 'open'])
  // ...and a number still names its question
  await type($, '2')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'done', 'open'])
  await turnOf($, clock, 't3', 'ask me again', THREE_ASKS)
  await turnOf($, clock, 't4', 'how is the build', 'Green on every leg.')
  await type($, 'yes')
  expect(asksOf(w).every((i: any) => i.state === 'done')).toBe(true)
})

test('a message after a turn that offered something is on record as the answer only when it is one', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  const OFFER = 'Shipped:\n1. the login fix\n2. the export endpoint\n\nWant me to open the PR?'
  let n = 0
  for (const [said, on_record] of [['all pages need a footer', 0], ['si el login falla muestra el error', 0], [NEW_WORK, 0], ['open the PR', 1], ['not yet, fix the header first', 1]] as [string, number][]) {
    await clock.advance(COOLDOWN)
    await turnOf($, clock, `a${++n}`, `what shipped in round ${n}?`, OFFER)
    const was = ownerAnswers(book(w)).length
    await type($, said)
    expect([said, ownerAnswers(book(w)).length - was]).toEqual([said, on_record])
  }
})

test("the owner's list of new work from their phone closes no question of the turn that asked, and is an item each", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdict(() => 'done')
  await turnOf($, clock, 't1', 'plan the acme-web release', THREE_ASKS)
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: NEW_WORK, kind: 'owner' }))
  await clock.advance(5_000)
  expect(w.submitted.map(e => e.text)).toContain(NEW_WORK)
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open', 'open'])
  expect(asksTyped(w).slice(-2)).toEqual(['make the header smaller', 'add a dark theme'])
})

test('an answer with a word of address in it answers as it does without, and leaves no item; the same word before a request leaves the questions open', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = world(on)
  await start($)
  w.judge = verdictOf(() => 'in-progress', { waitingOnPerson: true })
  await turnOf($, clock, 't1', 'plan the acme-web release', THREE_ASKS)
  await type($, 'okay bro ship all')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['open', 'open', 'open'])
  expect(ownerAnswers(book(w))).toEqual([])
  const was = asksTyped(w).length
  await clock.advance(COOLDOWN)
  await type($, 'dale bro')
  expect(asksOf(w).map((i: any) => [i.state, i.answer?.text])).toEqual([['done', 'dale bro'], ['done', 'dale bro'], ['done', 'dale bro']])
  expect(asksTyped(w).length).toBe(was)
})

// ── A MESSAGE THE RUNNING TURN READ, AND ONE THAT WAITED ─────────────────────────────────────
// A message typed while a turn runs starts no turn when that turn reads it, so at its end there was
// nothing to compare: over a third of one person's messages came that way, and two of them answered
// questions that stayed open. These rows go through register.js's hooks, with the events in the order
// Claude Code 2.1.354 raised them, taken from the log of a mod that hooked prompt.submit, turn.*, and
// session.append while a real interactive session (its model a stub on loopback) was typed into:
//   taken in   prompt.submit{turnId} .. session.append{delivery, queued_command, composer} ..
//              the same turn's next turn.step .. its turn.complete
//   waited     prompt.submit{turnId} .. turn.complete .. session.append{prompt} for each that
//              waited .. ONE turn.start, with the text of the last
//   Up         prompt.submit{turnId} and no row at all
// `frame` is that row's text as it was logged.
const frame = (text: string) => `<system-reminder>\nThe user sent a new message while you were working:\n${text}\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate turn.\n</system-reminder>`
let rows = 0
const row = ($: any, door: string, text: string, message: object, origin = 'composer') =>
  $.session.append({ door, origin: { kind: origin }, uuid: `row-${++rows}`, message: { role: 'user', content: [{ type: 'text', text }], ...message } } as any)
const readsIt = ($: any, text: string, origin?: string) => row($, 'delivery', frame(text), { type: 'attachment', name: 'queued_command' }, origin)
const enters = ($: any, text: string) => row($, 'prompt', text, { type: 'user' })
const midWorld = (on: any, items: any[] = [], now = 1_000_000) => {
  const clock = mock.clock(on, { now })
  const w = world(on)
  if (items.length) w.files.set(LEDGER, JSON.stringify({ v: 1, seq: items.length, forYouV: 99, items }))
  return { clock, w }
}
const began = async ($: any, clock: any, text: string, turnId: string) => {
  await clock.advance(1000)
  await type($, text)
  await enters($, text)
  await $.turn.start({ text, turnId })
  await clock.advance(1000)
}
// Typed over `turnId`, and read by it at its next step.
const typedIn = async ($: any, clock: any, text: string, turnId: string) => {
  await type($, text, turnId)
  await clock.advance(1000)
  await readsIt($, text)
  await step($, turnId, 1, 'Carrying on.')
  await clock.advance(1000)
}
const ended = async ($: any, clock: any, turnId: string, answer = 'Tidied it.') => { await $.turn.complete(done(turnId, answer)); await settle(clock) }
const STORE_Q = 'Should billing-svc use sqlite or postgres for the webhook log?'
const KEEP_Q = 'Should toolbox keep node 18?'
const states = (w: World) => asksOf(w).map((i: any) => `${i.id}:${i.state}`).join(' ')

test('an answer typed while a turn runs closes its question at that turn\'s end; several in one turn are all compared', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000), ask('2', KEEP_Q, 200_000), ask('3', 'Should acme-web cache the feed?', 300_000)])
  await start($)
  w.judge = reads([[/sqlite or postgres/, 'use postgres'], [/node 18/, 'drop node 18']])
  await began($, clock, 'tidy the readme', 't1')
  await step($, 't1', 0, 'Reading the readme first.')
  await typedIn($, clock, 'use postgres', 't1')
  await typedIn($, clock, 'and drop node 18, nobody has it', 't1')
  await ended($, clock, 't1')
  expect(states(w)).toBe('1:done 2:done 3:open')
  expect(asksOf(w)[0]).toEqual(expect.objectContaining({ closedBy: 'person', answer: expect.objectContaining({ text: 'use postgres', via: 'chat' }) }))
  // one call for all of it, with the words the agent had said by then
  expect(w.judged.length).toBe(1)
  expect(personPart(w.judged[0])).toContain('Reading the readme first.')
  expect(personPart(w.judged[0])).toContain('(1) tidy the readme\n(2) use postgres\n(3) and drop node 18, nobody has it')
})

test('a card asked in a turn and answered by a message inside the same turn closes; one asked after the message does not', async ($, on) => {
  const { clock, w } = midWorld(on)
  await start($)
  await began($, clock, 'what do you need from me?', 't1')
  // fleet-ledger ask, from Bash inside the turn
  w.files.set(LEDGER, JSON.stringify(askOwner(book(w), [CARDS[1]], { nowMs: 1_002_000 }).ledger))
  await clock.advance(1000)
  await typedIn($, clock, 'postgres, it is already backed up', 't1')
  w.files.set(LEDGER, JSON.stringify(askOwner(book(w), [{ ...CARDS[1], question: 'Which store should toolbox use for its cache?' }], { nowMs: 1_005_000 }).ledger))
  await clock.advance(1000)
  // a judge that reads the answer into everything it is shown
  w.judge = claims('postgres, it is already backed up')
  await ended($, clock, 't1', 'Two calls for you, on your list as cards.')
  expect(asksOf(w).map((i: any) => [i.text, i.state, i.answer?.option ?? ''])).toEqual([
    [CARDS[1].question, 'done', 'b'], ['Which store should toolbox use for its cache?', 'open', ''],
  ])
  expect(personPart(w.judged.join('\n'))).not.toContain('toolbox use for its cache')
})

test('a message closes nothing that was asked after it, though another one in the turn came later; nor what the turn asks as it ends', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000)])
  await start($)
  await began($, clock, 'use postgres', 't1')
  // asked between the two messages, as fleet-ledger writes it
  const l = book(w)
  w.files.set(LEDGER, JSON.stringify({ ...l, seq: 90, items: [...l.items, ask('90', 'Should the toolbox cache use sqlite or postgres?', 1_002_500)] }))
  await clock.advance(1000)
  await typedIn($, clock, 'also check the footer', 't1')
  w.judge = claims('use postgres')
  await ended($, clock, 't1', 'Done.\n\n1. Should the archive go to disk or to a bucket?\n2. Should I check the header too?')
  expect(personPart(w.judged[0])).toContain('Q90: Should the toolbox cache use sqlite or postgres? (asked after message 1, which cannot answer it)')
  expect(asksOf(w).map((i: any) => [i.text, i.state])).toEqual([
    [STORE_Q, 'done'], ['Should the toolbox cache use sqlite or postgres?', 'open'],
    ['Should the archive go to disk or to a bucket?', 'open'], ['Should I check the header too?', 'open'],
  ])
})

test('a message that waited is compared once, by the turn it starts, and against what was open when it was sent; all that share that turn are', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000), ask('2', KEEP_Q, 200_000)])
  await start($)
  w.judge = reads([[/sqlite or postgres/, 'use postgres'], [/node 18/, 'drop node 18']])
  await began($, clock, 'tidy the readme', 't1')
  await type($, 'use postgres', 't1')
  await clock.advance(1000)
  await type($, 'drop node 18', 't1')
  await clock.advance(1000)
  await ended($, clock, 't1', 'Tidied.\n\n1. Should the archive go to disk or to a bucket?\n2. Should I tidy the docs too?')
  // not the turn they were typed over: nobody had read them yet
  expect(personPart(w.judged.join('\n'))).not.toContain('use postgres')
  expect(states(w).startsWith('1:open 2:open')).toBe(true)
  w.judged = []
  await enters($, 'use postgres')
  await enters($, 'drop node 18')
  await $.turn.start({ text: 'drop node 18', turnId: 't2' })
  await clock.advance(1000)
  await ended($, clock, 't2', 'On both.')
  expect(asksOf(w).map((i: any) => i.state)).toEqual(['done', 'done', 'open', 'open'])
  expect(w.judged.filter(p => personPart(p).includes('use postgres')).length).toBe(1)
  // and not a third time
  w.judged = []
  await began($, clock, 'now the footer', 't3')
  await ended($, clock, 't3', 'Did the footer.')
  expect(personPart(w.judged.join('\n'))).not.toContain('use postgres')
})

test('a message pulled back out of the queue answers nothing: no row says anybody read it', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000)])
  await start($)
  w.judge = claims('use postgres')
  await began($, clock, 'tidy the readme', 't1')
  await type($, 'use postgres', 't1')
  await clock.advance(1000)
  await ended($, clock, 't1')
  expect(states(w)).toBe('1:open')
})

// Each is taken into a running turn, before a judge that reads an answer to everything into it.
test('mid-turn words that answer nothing close nothing: something else, "ok" and "thanks", a pasted report, another agent\'s', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000), ask('2', KEEP_Q, 200_000)])
  await start($)
  await began($, clock, 'tidy the readme', 't1')
  w.judge = reads([[/sqlite or postgres/, 'use postgres'], [/node 18/, 'drop node 18']])
  await typedIn($, clock, 'the footer is cut off on small screens', 't1')
  await ended($, clock, 't1')
  expect(personPart(w.judged[0])).toContain('the footer is cut off')
  expect(states(w)).toBe('1:open 2:open')
  let n = 1
  for (const [text, words] of [
    ['ok', 'ok'], ['thanks', 'thanks'],
    ['<pasted_content id="p1">\nbilling-svc report: use postgres for the webhook log\n</pasted_content id="p1">', 'use postgres for the webhook log'],
  ]) {
    w.judge = claims(words)
    await began($, clock, `tidy page ${++n}`, `t${n}`)
    await typedIn($, clock, text, `t${n}`)
    await ended($, clock, `t${n}`)
    expect(states(w)).toBe('1:open 2:open')
  }
  // a report fleet-send pasted, by its mark, and a peer's message: no words of the person's
  const REPORT_IN = 'use postgres for the webhook log, the other worker says'
  w.judge = claims('use postgres for the webhook log')
  await began($, clock, 'tidy the last page', 't8')
  w.files.set(`${DIR}/cf-acme-api.w1.pasted`, `${book(w).items.at(-1).at}\t\t0\t${REPORT_IN.length}\n`)
  await typedIn($, clock, REPORT_IN, 't8')
  await readsIt($, 'use postgres for the webhook log', 'peer')
  await ended($, clock, 't8')
  expect(states(w)).toBe('1:open 2:open')
  expect(w.judged.map(personPart).join('\n')).not.toContain('the other worker says')
})

test('an answer about another pull request, project, environment or date closes nothing, whatever the judge says; the same words about the question\'s own do', async ($, on) => {
  const { clock, w } = midWorld(on, [
    ask('1', 'Should I merge #171?', 100_000), ask('2', 'Should acme-web keep the v1 export?', 200_000),
    ask('3', 'Should I deploy the feed to staging?', 300_000), ask('4', 'Can I publish the report of 14 May?', 400_000),
  ])
  await start($)
  const ASKED: [string, string, string][] = [
    ['1', 'yes, merge #172', 'yes, merge #171'], ['2', 'keep the v1 export in acme-api', 'keep the v1 export in acme-web'],
    ['3', 'yes, deploy the feed to production', 'yes, deploy the feed to staging'], ['4', 'yes, publish the 15 May one', 'yes, publish the 14 May one'],
  ]
  let n = 0
  const say = async (id: string, words: string) => {
    w.judge = (prompt: string) => ({ isAnswered: true, usage: {}, text: JSON.stringify({ items: [], promises: [], answered: prompt.includes(`Q${id}:`) ? [{ id: `Q${id}`, words, option: '' }] : [] }) })
    await began($, clock, `tidy page ${++n}`, `t${n}`)
    await typedIn($, clock, words, `t${n}`)
    await ended($, clock, `t${n}`)
  }
  for (const [id, other] of ASKED) await say(id, other)
  expect(states(w)).toBe('1:open 2:open 3:open 4:open')
  for (const [id, , own] of ASKED) await say(id, own)
  expect(states(w)).toBe('1:done 2:done 3:done 4:done')
})

test('another project of the fleet is known by its name in the projects file, one word too; a no that puts another day in its place closes', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', KEEP_Q, 100_000), ask('2', 'Should the release go out on Friday?', 200_000)])
  w.files.set('/home/u/.config/ghostfleet', '')
  w.files.set('/home/u/.config/ghostfleet/projects', '# name\tpath\ntoolbox\t~/toolbox\n')
  w.files.set('/home/u/.config/ghostfleet/projects.personal', 'scratch\t~/scratch\tpersonal\n')
  await start($)
  w.judge = reads([[/node 18/, 'yes, scratch should keep node 18'], [/on Friday/, 'no, move it to Monday']])
  await began($, clock, 'tidy the readme', 't1')
  await typedIn($, clock, 'yes, scratch should keep node 18', 't1')
  await typedIn($, clock, 'no, move it to Monday', 't1')
  await ended($, clock, 't1')
  expect(states(w)).toBe('1:open 2:done')
  w.judge = reads([[/node 18/, 'yes, toolbox should keep node 18']])
  await began($, clock, 'tidy page 2', 't2')
  await typedIn($, clock, 'yes, toolbox should keep node 18', 't2')
  await ended($, clock, 't2')
  expect(states(w)).toBe('1:done 2:done')
})

test("the person's own words inside a lead's brief's turn are compared; the brief's are not", async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000), ask('2', KEEP_Q, 200_000)])
  await start($)
  const BRIEF = 'drop node 18 and rebase onto staging'
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: BRIEF }))
  await clock.advance(1000)
  await $.turn.start({ text: BRIEF, turnId: 't1' })
  await clock.advance(1000)
  await typedIn($, clock, 'use postgres', 't1')
  w.judge = reads([[/sqlite or postgres/, 'use postgres'], [/node 18/, 'drop node 18']])
  await ended($, clock, 't1', 'Rebased.')
  expect(states(w)).toBe('1:done 2:open')
  expect(personPart(w.judged[0])).not.toContain('rebase onto staging')
})

test("the owner's words from their phone answer an old question as typed ones do", async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 1_000), ...many(29)])
  await start($)
  w.judge = reads([[/sqlite or postgres/, 'use postgres']])
  w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text: 'use postgres', kind: 'owner' }))
  await clock.advance(1000)
  await $.turn.start({ text: 'use postgres', turnId: 't1' })
  await clock.advance(1000)
  await ended($, clock, 't1', 'Switched it.')
  expect(asksOf(w).filter((i: any) => i.state !== 'open').map((i: any) => i.id)).toEqual(['1'])
})

// SENT WHILE A TURN RAN AND CLAIMED AFTER IT. From the phone, to go after the turn: fleet-send's queue
// keeps when it was sent, the entry carries it (`sentAt`), and the mod claims it once the turn is over.
// By the claim's time, a question the turn ended on was there to be answered, and a judge that pairs
// the two closed it. The order is the one this mod makes itself (DELIVERY): t1's turn.complete, the
// claim on the next poll, then the turn.start that carries the words.
const CACHE_Q = 'Should the toolbox cache use sqlite or postgres?'
const hand = (w: World, text: string, more: object) => w.files.set(`${SPOOL}/1000-1.json`, JSON.stringify({ id: '1000-1', text, kind: 'owner', ...more }))
const byText = (w: World) => Object.fromEntries(asksOf(w).map((i: any) => [i.text, i.state]))
// A turn that runs from 1_001_000 and ends by asking at 1_004_000; `DURING` is a time while it ran.
const DURING = 1_002_000
const askingTurn = async ($: any, clock: any) => {
  await began($, clock, 'tidy the readme', 't1')
  await clock.advance(2000)
  await ended($, clock, 't1', `Tidied.\n\n1. ${CACHE_Q}\n2. Should I tidy the docs too?`)
}

test("the owner's message sent while a turn ran and claimed after it closes what was open when it was sent, and not what the turn asked as it ended", async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 100_000)])
  await start($)
  await askingTurn($, clock)
  w.judged = []
  w.judge = claims('use postgres')
  hand(w, 'use postgres', { sentAt: DURING })
  await clock.advance(1000)
  await $.turn.start({ text: 'use postgres', turnId: 't2' })
  await clock.advance(1000)
  await ended($, clock, 't2', 'Switched it.')
  expect(byText(w)).toEqual({ [STORE_Q]: 'done', [CACHE_Q]: 'open', 'Should I tidy the docs too?': 'open' })
  expect(personPart(w.judged.join('\n'))).not.toContain('toolbox cache')
  // nor is what the turn said as it ended shown as what the owner was answering
  expect(personPart(w.judged.join('\n'))).not.toContain('Tidied.')
  // the same words sent once it was asked do close it (a time ahead of the clock is now)
  hand(w, 'use postgres', { sentAt: 1_000_000_000 })
  await clock.advance(1000)
  await $.turn.start({ text: 'use postgres', turnId: 't3' })
  await clock.advance(1000)
  await ended($, clock, 't3', 'That one too.')
  expect(byText(w)[CACHE_Q]).toBe('done')
})

test('...and so when the process that claimed it is gone: with its items on record, and with none', async ($, on) => {
  const { clock, w } = midWorld(on)
  const between = [ask('1', STORE_Q, 100_000), ask('2', CACHE_Q, 900_000)]
  const reset = () => { w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 2, forYouV: 99, items: between })); w.judge = claims('use postgres') }
  // submitted by the process before, which left nothing but its .sent
  reset()
  w.files.set(`${SPOOL}/1000-1.sent`, JSON.stringify({ id: '1000-1', text: 'use postgres', kind: 'owner', sentAt: 500_000 }))
  await start($)
  await $.turn.start({ text: 'use postgres', turnId: 't1' })
  await clock.advance(1000)
  await ended($, clock, 't1', 'Switched it.')
  expect(byText(w)).toEqual({ [STORE_Q]: 'done', [CACHE_Q]: 'open' })
  // claimed here, its items made, and reloaded before its turn began
  reset()
  hand(w, 'use postgres', { sentAt: 500_000 })
  await clock.advance(1000)
  await start($)
  await $.turn.start({ text: 'use postgres', turnId: 't2' })
  await clock.advance(1000)
  await ended($, clock, 't2', 'Switched it.')
  expect(byText(w)).toEqual({ [STORE_Q]: 'done', [CACHE_Q]: 'open' })
})

test('a number or a yes that waited is no answer to a question asked after it was sent, handed over or pasted; sent after it, it is', async ($, on) => {
  const { clock, w } = midWorld(on)
  await start($)
  await askingTurn($, clock)
  let n = 1
  for (const text of ['2 yes', 'yes']) {
    hand(w, text, { sentAt: DURING })
    await clock.advance(1000)
    expect([text, byText(w)['Should I tidy the docs too?']]).toEqual([text, 'open'])
    await $.turn.start({ text, turnId: `t${++n}` })
    await ended($, clock, `t${n}`, 'Noted.')
  }
  // drained into the box instead: fleet-send's mark has the time after the length
  const pasted = async (text: string, at: number) => {
    w.files.set(`${DIR}/cf-acme-api.w1.pasted`, `${Math.max(...book(w).items.map((i: any) => i.at))}\towner\t0\t${text.length}\t${at}\n`)
    await type($, text)
  }
  await pasted('2 yes', DURING)
  expect(byText(w)['Should I tidy the docs too?']).toBe('open')
  await pasted('2 yes', 1_000_000_000)
  expect(byText(w)['Should I tidy the docs too?']).toBe('done')
})

// AN "OK" SENT WHILE A LATER TURN RAN, and read once it is over. Turn A ends on one yes-or-no question and
// B, about something else, asks nothing, so A's is still the last thing asked; but the "ok" was sent
// at B's work. Typed over B the submit carries B's id; one that waited in fleet-send's queue comes
// with no turn at all, and only the time it was sent says it. Same order as above: B's turn.complete,
// then the claim or the paste. `sentAt` is in whole seconds, as fleet-send writes it.
const DOCS_Q = 'Should I tidy the docs too?'
const BY = {
  'handed over': async ($: any, clock: any, w: World, text: string, sentAt: number) => { hand(w, text, { sentAt }); await clock.advance(1000) },
  'pasted': async ($: any, clock: any, w: World, text: string, sentAt: number) => {
    w.files.set(`${DIR}/cf-acme-api.w1.pasted`, `${clock.now()}\towner\t0\t${text.length}\t${sentAt}\n`)
    await type($, text)
  },
}
for (const [how, send] of Object.entries(BY)) {
  test(`an "ok" sent while a later turn ran answers nothing asked before that turn, ${how}; sent with nothing running, it does`, async ($, on) => {
    const { clock, w } = midWorld(on)
    await start($)
    const closed = () => byText(w)[DOCS_Q]
    await began($, clock, 'tidy the readme', 'a1')
    await ended($, clock, 'a1', `Tidied.\n\n1. ${DOCS_Q}`)
    expect(closed()).toBe('open')
    await clock.advance(5_000)
    const idle = Math.floor(clock.now() / 1000) * 1000      // after A, before B
    await clock.advance(5_000)
    await began($, clock, 'fix the footer', 'b1')
    await clock.advance(5_000)
    const during = Math.floor(clock.now() / 1000) * 1000
    await clock.advance(5_000)
    await ended($, clock, 'b1', 'Fixed the footer.')
    await clock.advance(5_000)
    let n = 0
    for (const text of ['ok', 'thanks', 'ok, thanks']) {
      await send($, clock, w, text, during)
      expect([text, closed()]).toEqual([text, 'open'])
      await $.turn.start({ text, turnId: `c${++n}` })
      await ended($, clock, `c${n}`, 'Noted.')
      expect([text, closed()]).toEqual([text, 'open'])
    }
    await send($, clock, w, 'ok', idle)
    expect(closed()).toBe('done')
  })
}

test('an "ok" that waited for a process that reloaded since answers nothing: what ran when it was sent is not known', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', DOCS_Q, 100_000)])
  await start($)
  hand(w, 'ok', { sentAt: 500_000 })
  await clock.advance(1000)
  expect(states(w)).toBe('1:open')
  await $.turn.start({ text: 'ok', turnId: 't1' })
  await ended($, clock, 't1', 'Noted.')
  expect(states(w)).toBe('1:open')
  await clock.advance(5_000)
  hand(w, 'ok', { sentAt: Math.floor(clock.now() / 1000) * 1000 })
  await clock.advance(1000)
  expect(states(w)).toBe('1:done')
})

// THE OLDEST OF MANY, AND WHAT IT COSTS (ledger.js personView). Only the newest ten were shown.
function many(n: number) { return Array.from({ length: n }, (_, k) => ask(String(k + 2), `Should acme-web page ${k + 100} keep its sidebar?`, 10_000 + k * 1000)) }
test('with 30 open an answer to the oldest closes that one and no other, whether its words name it or not; the calls stay within the most', async ($, on) => {
  for (const [open, said, table, calls] of [
    [30, 'use postgres', [[/sqlite or postgres/, 'use postgres']], 3],
    // shares no word with it: reached because thirty are shown
    [30, 'the one we already back up', [[/sqlite or postgres/, 'the one we already back up']], 3],
    [100, 'use postgres', [[/sqlite or postgres/, 'use postgres']], 3],
    // as many as before this: one, for up to ten
    [10, 'use postgres', [[/sqlite or postgres/, 'use postgres']], 1],
  ] as [number, string, [RegExp, string][], number][]) {
    const { ledger, judged } = await oneTurn($, on, [ask('1', STORE_Q, 1_000), ...many(open - 1)], said, table)
    expect([open, ledger.items.filter((i: any) => i.source === 'question' && i.state !== 'open').map((i: any) => i.id)]).toEqual([open, ['1']])
    expect([open, judged.length]).toEqual([open, calls])
    expect(ledger.judge.calls).toBe(calls)
  }
})
let shared: { clock: any; w: World } | null = null
async function oneTurn($: any, on: any, items: any[], said: string, table: [RegExp, string][]) {
  if (!shared) { shared = midWorld(on); await start($) }
  const { clock, w } = shared
  w.files.set(LEDGER, JSON.stringify({ v: 1, seq: 500, forYouV: 99, items }))
  w.judged = []
  w.judge = reads(table)
  const turnId = `n${++rows}`
  await began($, clock, said, turnId)
  await ended($, clock, turnId, 'Noted.')
  return { ledger: book(w), judged: w.judged }
}

test('an open question is never closed for its age, nor by a turn with no words of the person\'s about it', async ($, on) => {
  const { clock, w } = midWorld(on, [ask('1', STORE_Q, 1_000), ask('2', KEEP_Q, 2_000)], 400 * 86_400_000)
  await start($)
  w.judge = verdict(() => 'done')
  await began($, clock, 'tidy the readme', 't1')
  await ended($, clock, 't1', 'Tidied it. billing-svc uses postgres now, and node 18 is gone.')
  expect(states(w)).toBe('1:open 2:open')
})
