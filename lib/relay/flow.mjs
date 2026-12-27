// lib/relay/flow.mjs — how much is on its way somewhere, and how much may be (docs/relay.md §5.5).
//
// Whoever sends knows what has left. What has arrived it is told: by the relay's pongs for the machine's
// line, by the phone's `took` for a session (both uplink.mjs), and by the machine's pongs for a phone's
// photo (carry.mjs). Kept short, a queue on a slow line holds up nobody else for long, and nothing piles
// up at the relay, which ends a stream that a megabyte waits for.
//   For the phone and the machine alike, so browser-safe.
export const MARK = 16 * 1024;     // how often the other end is asked how far it has got
const SPAN = 250;                  // ms the pace is measured over at least: a line's first bytes go faster than it does
const LONGEST = 5000;              // ...and at most, however long the way there and back looks: the other end can make it so
const EACH = 10;                   // ms between two words that are both kept: one said without end would make every other dearer
const AHEAD = 500;                 // ms of that pace let go at a time, beside what the way there and back takes

// Half a second's worth at the pace measured, and what goes by while a word comes back (the shortest time it
// ever took): never less than `low`, never more than `high`. Whatever those say, it is more than goes by
// between two marks, or no word would ever come.
export class Flow {
  constructor(low, high, out = 0) {
    Object.assign(this, { low, high, out, back: 0, marked: out, marks: [], heard: [], pace: 0, near: 0, idle: true, idleAt: 0, moved: performance.now() });
  }
  get flying() { return this.out - this.back; }
  get most() { return Math.max(2 * MARK, Math.min(this.high, Math.max(this.low, this.pace * (AHEAD + this.near)))); }
  // `n` bytes leave. Says whether to ask how far they have got.
  sent(n) {
    const at = performance.now();
    if (!this.flying) this.moved = at;
    // No slower for the way there, or for the time when nothing was asked for. What was heard before that still
    // counts for a faster one: a document's pieces, each asked for when the last has come, are over in less than SPAN.
    if (this.idle && this.flying < MARK) this.idleAt = at;
    this.idle = false;
    this.out += n;
    if (this.out - this.marked < MARK) return false;
    this.marked = this.out;
    this.marks.push({ to: this.out, at });
    return true;
  }
  // Everything up to `to` has arrived.
  got(to) {
    const at = performance.now(), h = this.heard;
    if (to > this.back) this.moved = at;
    while (this.marks.length && this.marks[0].to <= to) { const took = at - this.marks.shift().at; this.near = this.near ? Math.min(this.near, took) : took; }
    this.back = to;
    // Words that come together count as come with the first of them: what a held up line lets go at once is none of
    // what it does from there on.
    const last = h.at(-1);
    if (last && at - last.at < EACH) last.back = to; else h.push({ at, back: to });
    // ...and over the way there and back at least. What goes at once is heard of at once, and then nothing for
    // as long as that takes: measured over less, a far line looks like its own silence.
    const span = Math.max(SPAN, Math.min(this.near, LONGEST));
    while (h.length > 2 && at - h[1].at >= span) h.shift();
    const from = h[0], pace = (to - from.back) / (at - from.at);
    // Slower only by a time when there was always more to send: a quiet minute says nothing about the line.
    if (at - from.at >= span && (pace > this.pace || this.idleAt < from.at)) this.pace = pace;
  }
  nothing() { this.idle = true; this.idleAt = performance.now(); }
  // How long something has been on its way with none of it arriving.
  get stuck() { return this.flying ? performance.now() - this.moved : 0; }
}
