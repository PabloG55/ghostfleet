// web/ui/asked.js — WHAT BECOMES OF A PERMISSION REQUEST ONCE IT WAS ANSWERED, and what may be said
// of an answer that failed. No DOM and no imports, so the phone app can take the same file.

export const askKey = (a) => `${a.project}/${a.session}/${a.prompt.fingerprint}`;

// An answered request is off the list at once, and ONLY THAT ONE: the same command asked for again has
// the same fingerprint, and kept off for good it was never shown again, line or card. The computer
// gives the next one a new `since` when it saw the first one go. When it did not, the time tells: it
// reads a pane again after 20 s at the latest (lib/permission-asks.mjs REREAD).
export const GONE_MS = 25_000;
export const answered = (gone, a, now) => new Map(gone).set(askKey(a), { since: a.since, at: now });
export const waiting = (asks, gone, now) => asks.filter((a) => {
  const g = gone.get(askKey(a));
  return !g || g.since !== a.since || now - g.at >= GONE_MS;
});

// ONLY A REFUSAL THE SERVER WROTE says the answer did not reach Claude, which asks for a second tap.
// A dead line, a time limit or a page from something in between says nothing of the kind: the answer
// may be in, and a second tap would answer the next question.
export function answerWords(e) {
  const b = e?.body;
  if (b?.ok !== false || b.unknown || e.unconfirmed) return 'sess.answerUnknown';
  return b.unmoved ? 'sess.answerUnmoved' : 'sess.answerRefused';
}
