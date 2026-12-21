// What the lead's band says, as plain functions: no `$`, no I/O. test/run.sh imports this
// with node and renders it at every width it claims to fit.

// The grid's colours (bin/fleet-grid.mjs C: 203 red, 80 cyan, 114 green), so a state reads
// the same on the band as on the card.
export const COLOR = { need: '#ff5f5f', working: '#5fd7d7', green: '#87d787', red: '#ff5f5f' }

// A record's state for the band: the mod's while it is still being written (the same
// heartbeat rule as lib/mod-status.mjs, without the pid probe the mod cannot make), else the
// shell hook's `status`.
export const MOD_STALE_MS = 150_000
export function recordState(rec, nowMs) {
  if (!rec) return ''
  if (rec.source === 'mod' && rec.state && rec.mod && nowMs - (Number(rec.mod.hb) || 0) <= MOD_STALE_MS) return rec.state
  return String(rec.status || '')
}

// Who is on this lead's team, from the sessions alive on its socket:
//   master    every session but itself and the terminal tabs (`_term-…`, never a worker)
//   sub-lead  its children: the sessions whose <sock>.<child>.parent names it
// Anything else is not a lead and gets no band.
export function teamOf(me, alive, children) {
  if (me === 'master') return alive.filter(s => s !== 'master' && !s.startsWith('_'))
  if (children.length) return alive.filter(s => children.includes(s))
  return null
}

// The newest record per session name on this socket.
export function latestBySlot(records, sock) {
  const by = new Map()
  for (const r of records) {
    if (!r || r.sock !== sock || !r.slot) continue
    const prev = by.get(r.slot)
    if (!prev || (Number(r.ts) || 0) >= (Number(prev.ts) || 0)) by.set(r.slot, r)
  }
  return by
}

export function summarize(team, bySlot, nowMs) {
  let working = 0, need = 0
  for (const s of team) {
    const st = recordState(bySlot.get(s), nowMs)
    if (st === 'working') working++
    else if (st === 'need-you') need++
  }
  return { workers: team.length, working, need }
}

// `gh pr list --json headRefName,baseRefName,statusCheckRollup` reduced to what the band
// says. A PR is green when every check finished and none failed, red when any failed,
// pending otherwise (and when it has no checks at all: nothing has said it is green).
const FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ERROR', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
export function checkState(rollup) {
  const checks = Array.isArray(rollup) ? rollup : []
  if (!checks.length) return 'pending'
  let done = true
  for (const c of checks) {
    const v = String(c.conclusion || c.state || '').toUpperCase()
    if (FAILED.has(v)) return 'red'
    if (!PASSED.has(v)) done = false
  }
  return done ? 'green' : 'pending'
}

// Which PRs are this lead's: a sub-lead's are the ones INTO its branch (its children's);
// master's are the ones FROM a branch its fleet spawned (the manifest), whatever became of
// the session since — a finished worker's green PR is exactly what master is waiting on.
export function prSummary(prs, { me, branch, fleetBranches }) {
  const mine = (prs || []).filter(p => me === 'master'
    ? fleetBranches.includes(p.headRefName)
    : Boolean(branch) && p.baseRefName === branch)
  const out = { green: 0, red: 0, pending: 0 }
  for (const p of mine) out[checkState(p.statusCheckRollup)]++
  return out
}

// The band as text runs, the longest form that fits `columns`. The order is the brief's
// ("3 workers · 1 working · 1 need you · 2 PRs green") while there is room; as it narrows,
// words shorten, and below that `need you` moves first, since it is the one thing a lead
// must not miss and the right end is what a narrow pane cuts.
//   prs: undefined = not read yet (say nothing), null = could not read (`PRs ?`).
// A run is { text, color?, dim?, bold? }; groups are joined by ` · `, or a space when tight.
// `w` is workers wherever it is short: the band never says anything else with a w.
export function bandRuns(s, prs, columns) {
  if (!s) return null
  if (s.workers === 0 && !(prs && (prs.green || prs.red || prs.pending))) return null
  const cols = Math.max(1, Number(columns) || 80)
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`
  const need = t => s.need ? [{ text: t, color: COLOR.need, bold: true }] : null
  const busy = t => s.working ? [{ text: t, color: COLOR.working }] : null
  const team = t => [{ text: t, dim: true }]
  const forms = [
    [' · ', [team(n(s.workers, 'worker', 'workers')), busy(`${s.working} working`), need(`${s.need} need you`), ...prGroups(prs, 'long')]],
    [' · ', [team(n(s.workers, 'worker', 'workers')), busy(`${s.working} working`), need(`${s.need} need you`), ...prGroups(prs, 'short')]],
    [' · ', [need(`${s.need} need you`), busy(`${s.working} busy`), team(`${s.workers}w`), ...prGroups(prs, 'tight')]],
    [' · ', [need(`${s.need} need`), busy(`${s.working} busy`), team(`${s.workers}w`)]],
    [' ', [need(`${s.need} need`), team(`${s.workers}w`)]],
    [' ', [s.need ? need(`${s.need}!`) : team(`${s.workers}w`)]],
  ]
  let runs = null
  for (const [sep, groups] of forms) {
    runs = groups.filter(Boolean).flatMap((g, i) => (i ? [{ text: sep, dim: true }, ...g] : g))
    if (width(runs) <= cols) return runs
  }
  return runs
}

function prGroups(prs, form) {
  if (prs === undefined) return []
  if (prs === null) return [[{ text: 'PRs ?', dim: true }]]
  const green = { text: '', color: COLOR.green }, red = { text: '', color: COLOR.red }
  if (form === 'long') return [
    prs.green ? [{ ...green, text: `${prs.green} ${prs.green === 1 ? 'PR' : 'PRs'} green` }] : null,
    prs.red ? [{ ...red, text: `${prs.red} red` }] : null,
    prs.pending ? [{ text: `${prs.pending} pending`, dim: true }] : null,
  ]
  const bits = [
    prs.green ? { ...green, text: `${prs.green}✓` } : null,
    prs.red ? { ...red, text: `${prs.red}✗` } : null,
    form === 'short' && prs.pending ? { text: `${prs.pending}…`, dim: true } : null,
  ].filter(Boolean)
  if (!bits.length) return []
  const spaced = bits.flatMap((b, i) => (i ? [{ text: ' ' }, b] : [b]))
  return [form === 'short' ? [{ text: 'PRs ', dim: true }, ...spaced] : spaced]
}

// Cells, counting each code point as one: every glyph the band draws is narrow.
export function width(runs) { return (runs || []).reduce((k, r) => k + [...r.text].length, 0) }
export const plain = runs => (runs || []).map(r => r.text).join('')

// ── A WAKE THE FLEET IS HOLDING FOR THIS LEAD ───────────────────────────────
// hooks/fleet-event.sh pastes a wake only into an EMPTY input box, and when the box never
// reads empty it holds the wake rather than clear or send what is there: it may be the
// person's half-typed message. Held quietly, that was a lead never told its workers had
// finished, for as long as one stray character sat in the box. So the hold is drawn here,
// in the one place the person is certainly looking when the box is the cause: just above it.
//   The file is <sock>.<kind>.blocked, rewritten by the retry on every poll ("since␟why␟to");
// a stale one is a retry that died without its trap, and says nothing.
export const HELD_STALE_MS = 120_000
// The kinds whose wakes land in `me`: master is woken by the fleet's own kinds, a sub-lead
// by the ones carrying its name (the same naming fleet-serve's undeliveredTarget reads).
export function heldKinds(me) {
  return me === 'master' ? ['notify', 'needyou', 'jarvis'] : [`${me}.notify`, `${me}.needyou`]
}
// `files` is [{ name, mtimeMs, text }] for this socket's .blocked files; the earliest live
// hold wins, since that is how long the lead has gone untold.
export function heldWake(files, sock, me, nowMs) {
  const want = new Set(heldKinds(me).map(k => `${sock}.${k}.blocked`))
  let out = null
  for (const f of files || []) {
    if (!f || !want.has(f.name) || nowMs - (Number(f.mtimeMs) || 0) > HELD_STALE_MS) continue
    const [since, why] = String(f.text || '').split('\n')[0].split('\x1f')
    const s = Number(since) || 0
    if (!s) continue
    if (!out || s < out.since) out = { since: s, why: why === '1' ? 'typed' : 'nobox' }
  }
  return out
}
// The row, the longest form that fits. Its words say what the person can do (send or clear
// the box) and what the fleet will not, because "held" alone reads as the fleet's fault.
export function heldRuns(held, nowMs, columns) {
  if (!held) return null
  const cols = Math.max(1, Number(columns) || 80)
  const mins = Math.max(0, Math.floor((nowMs / 1000 - held.since) / 60))
  const age = mins >= 60 ? `${Math.floor(mins / 60)}h` : `${mins}m`
  const what = held.why === 'typed'
    ? ['this input box has unsent text', 'box has unsent text', 'box has text']
    : ['no input box is showing', 'no input box', 'no box']
  const lead = t => ({ text: t, color: COLOR.need, bold: true })
  const forms = [
    [lead(`wake held ${age}`), { text: ` · ${what[0]} · send or clear it to let workers' news in; the fleet will not touch it`, dim: true }],
    [lead(`wake held ${age}`), { text: ` · ${what[0]} · the fleet will not touch it`, dim: true }],
    [lead(`wake held ${age}`), { text: ` · ${what[0]}`, dim: true }],
    [lead(`wake held ${age}`), { text: ` · ${what[1]}`, dim: true }],
    [lead(`held ${age}`), { text: ` ${what[2]}`, dim: true }],
    [lead(`held ${age}`)],
  ]
  for (const runs of forms) if (width(runs) <= cols) return runs
  return forms[forms.length - 1]
}

// A ROTATION ON OFFER (lib/rotate.mjs): this lead's conversation is past its project's line, and
// starting over in the same slot is what is offered. The offer file is the producer's
// (<sock>.<slot>.rotate-offer, written at a Stop); only a well-formed one for THIS conversation
// draws, so an offer left by the conversation before a rotation says nothing in the new one.
export function rotateOffer(text, sessionId) {
  let o = null
  try { o = JSON.parse(String(text || '')) } catch { return null }
  if (!o || !Array.isArray(o.why) || !o.why.length || (sessionId && o.id && o.id !== sessionId)) return null
  return { why: o.why.map(String).slice(0, 3), slot: String(o.slot || 'master') }
}
// The row: what crossed the line, then what to type, longest form that fits.
export function rotateRuns(offer, columns) {
  if (!offer) return null
  const cols = Math.max(1, Number(columns) || 80)
  const lead = t => ({ text: t, color: COLOR.working, bold: true })
  const why = offer.why.join(' · ')
  const forms = [
    [lead('rotation offered'), { text: ` · ${why} · fleet-rotate ${offer.slot} starts a fresh conversation here, the old one kept; --later to wait`, dim: true }],
    [lead('rotation offered'), { text: ` · ${why} · fleet-rotate ${offer.slot}`, dim: true }],
    [lead('rotation offered'), { text: ` · ${why}`, dim: true }],
    [lead('rotate?'), { text: ` ${offer.why[0]}`, dim: true }],
    [lead('rotate?')],
  ]
  for (const runs of forms) if (width(runs) <= cols) return runs
  return forms[forms.length - 1]
}
