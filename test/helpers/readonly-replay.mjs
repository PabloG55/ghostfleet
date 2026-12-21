// Replays test/fixtures/readonly-briefs.json through a ledger.js: each brief delivered as a
// lead's brief (source `fleet`, with the sender's flag when it gave one), its answer read by the
// judge as done, and the proof nag counted. Prints one line:
//   nags <n> of <briefs> · readonly nagged <a>/<A> · implementer nagged <b>/<B> · closed on the answer <c>
// Run it against the ledger.js before this change to see every brief nagged:
//   node readonly-replay.mjs <ledger.js> <fixture.json>
import fs from 'node:fs'
const [js, fixture] = process.argv.slice(2)
const L = await import(js)
const { briefs } = JSON.parse(fs.readFileSync(fixture, 'utf8'))
const now = 10 * 86_400_000
let nags = 0
let closed = 0
const nagged = { readonly: 0, implementer: 0 }
const total = { readonly: 0, implementer: 0 }
for (const b of briefs) {
  total[b.role]++
  let l = L.addPrompt(L.emptyLedger(), { text: b.text, at: now - 60_000, source: 'fleet', whole: true, ...('flag' in b ? { readOnly: b.flag } : {}) })
  l = L.applyVerdict(l, { items: l.items.map(i => ({ id: i.id, status: 'done', reason: 'answered' })), promises: [] }, { nowMs: now, turnId: 't1', promises: 'show' })
  const n = L.proofTargets(l, now, 't1').length
  if (n) { nags++; nagged[b.role]++ }
  if (l.items.every(i => i.state === 'done')) closed++
}
console.log(`nags ${nags} of ${briefs.length} · readonly nagged ${nagged.readonly}/${total.readonly} · implementer nagged ${nagged.implementer}/${total.implementer} · closed on the answer ${closed}`)
