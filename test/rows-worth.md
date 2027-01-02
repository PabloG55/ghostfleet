# The slowest tests outside the phone client: which rows are worth their time

Thirteen groups take about 51 minutes. Of each: what breaks when the code it guards is broken on purpose. A row
that stays green then says nothing; one that always goes red together with another says the same thing twice.
This is the list to decide from: no test and no program was changed for it, and a row is only *proposed* here.

**How a row was asked.** The code was broken, never the test, in a copy of the repository; the group ran alone with
`./test/run.sh "<its name>"`, and the rows that went red were written down. Breaks that cannot hide each other
shared a run. **Minutes** are a Mac's, from `test/shard-times.macos.tsv`. The runs were made on Linux (12 cores,
tmux 3.4), several side by side, so a time in a group's own text is from there and says what is slow beside what,
not how long a Mac takes. A *minute saved* is an estimate from those shares.

| # | Group | Min | Rows | Rows to take out | Rows to put together | Waits to shorten | Saves (min) |
|---|---|---|---|---|---|---|---|
| 1 | the shards are the suite: every group in exactly one | 5.9 | 45 | 1 | 2 places (3 rows fewer) | none; 12 verdict rows asked of a small root instead of the real file | ~5 |

Together: about 5.0 of 51.2 minutes.

**Not done yet:**
2. the phone's bootstrap: pairing, passkeys, the frame and §11, in a real browser
3. Ghosts: the screen, fleet-ghost and the fleet_ghost tool are one path, and which app opens is the server's to say
4. Ghosts: the browser's guard holds what submits, sends, pays or deletes, per site, and never types a password into another site
5. Ghosts: one that dies comes back, and one the owner stopped does not
6. Ghosts: a session's request, a link into a project and how many wait reach whoever has projects
7. a Telegram chat talks to a fleet session, end to end
8. messages sent together from Telegram are one turn
9. fleet-batch: what the merge guard refuses it refuses before a push, and a crash between two merges loses none
10. push after a gap: two real fleet-serves restarted, killed and put to sleep while things begin to wait
11. entering master creates it once, and only when it is absent
12. Ghosts: a browser of its own fills real forms, and says what the page did with it
13. fleet-serve: push tells a phone about the two events, and shuts up otherwise

## 1. the shards are the suite: every group in exactly one

**Where the time goes.** Into asking about the real `run.sh`. Each `shard-plan.mjs pick`, `check` or `cover`
on it starts one `bash -n` per group (615 processes, 5 to 10 s here with little else running; `check` with a
plan does it twice), and the smoke set takes 17 s. The rows from "the verdict: four shards..." to "...a plan
without the whole smoke set is red" ask it some thirty times: 94% of the group. Of one run's 723 s (on a busy
machine): 330 s building the eight records and asking the first verdict, 95 s the same on both platforms, 163 s
the five ways to be red, 57 s and 14 s the pull request's plans, 21 s the timeout row, 13 s the real plan, 23 s
the nested runs at the end. The 21 rows before them are about a six-group suite and take 4 s together.

**Is it proven by reading the plan instead?** Yes, for all of it but two rows. I built a small root of its own in
/tmp (the real `shard-verdict.sh` and `shard-plan.mjs`, the six-group suite that is there already, one timing
table per platform, a two-line stand-in for the smoke set) and asked the twelve verdict rows of it: **5.6 s**.
Every break below that turns a verdict row red on the real file turns the same row red there, each platform's
own plan included. What has to go on reading the real file: "this suite's 4-shard plan is a partition that runs"
and "the shard job's timeout clears the slowest macOS estimate by half" (one `check 4` each).

| Break | Went red |
|---|---|
| a need is not joined to its provider | 9 rows, among them the real plan's, the first verdict's and the timeout's |
| a block is not kept whole | 5 of the rows about the six groups; **not** the real plan's row, since a CI shard of today happens to hold the blocks together |
| the shards' result is not read | a failed shard, a cancelled one, a skipped one: together |
| ...only `failure` is read as red | a cancelled one, a skipped one: together (small root) |
| the plan is not made for the platform asked about | "...on both platforms" alone |
| the plan job's result is not read | a plan job that failed, one that was skipped: together |
| ...only `failure` is read as red | one that was skipped alone (small root) |
| a push may have a plan / the smoke set is not asked for | its own row alone, each |
| the verdict does not read `check` and `cover` | "...and so is one that skipped a group" alone |
| a missing record is not counted by the verdict | nothing: `cover` says it too. Two guards, one row |
| a group that did not run is not said / a record without an end / one that ran twice | its own row alone, each |
| a plan without a provider, a plan with half a block | nothing, until the second guard (the shard's own needs, the parse) is broken too: then its own row alone |
| the median is the first value | "...by the median of several runs" alone |
| a group's time is when it began, not how long it took | "...by the median" alone. **"the records time their groups" stays green**: in its record the group begins at 2 and lasts 2 |
| the records are not counted against the number of shards | nothing: "a shard with no record at all is red" is then red by the count of each group. Two guards, one row |
| `pick` fails for an empty shard | nothing: "more shards than units leaves one empty, **not an error**" reads what `pick` prints and not how it ends |
| `--shard` takes a filter beside it | not red: the nested run then starts a quarter of the real suite and the group does not end |
| CF_IDX from the caller is taken | its three rows, always together |

**Rows to take out**
- "the records time their groups": stays green on the break above. Guards the timing table, nothing of the gate.

**Rows to put together**
- "the verdict: four shards that passed and ran their slices" into "...on both platforms, each held to its own
  plan": the second asks the first's verdict again, word for word, and then the other platform's. (The merge gate:
  nothing stops being asked.)
- "CF_IDX from the caller is refused", "...in one line", "...that says how to select groups": one run, one answer.

**Not rows, but where the minutes are:** the twelve verdict rows asked of the small root instead of the real
file. They guard **the merge gate**, so all of them stay, with the breaks above as their proof.

**Waits:** none. **Not asked (7 rows):** the two about the package cache, which read the workflow's text; "one
shard is the whole suite"; "--shard refuses a slice past the end" and "...what is not i/N"; "a named group still runs"; "...and so does a shard".
