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
| 8 | messages sent together from Telegram are one turn | 3.1 | 69 | 1 | 4 places (6 rows fewer) | the slow turns, the crash's window, the cap's 40 messages | ~0.6 (~1.0 with a shorter cap) |
| 11 | entering master creates it once, and only when it is absent | 0.02 (asked as 2.3) | 5 (asked as 952) | 0 | 0 | none | 0 |

Together: about 5.6 of 51.2 minutes.

**Not done yet:**
2. the phone's bootstrap: pairing, passkeys, the frame and §11, in a real browser
3. Ghosts: the screen, fleet-ghost and the fleet_ghost tool are one path, and which app opens is the server's to say
4. Ghosts: the browser's guard holds what submits, sends, pays or deletes, per site, and never types a password into another site
5. Ghosts: one that dies comes back, and one the owner stopped does not
6. Ghosts: a session's request, a link into a project and how many wait reach whoever has projects
7. a Telegram chat talks to a fleet session, end to end
9. fleet-batch: what the merge guard refuses it refuses before a push, and a crash between two merges loses none
10. push after a gap: two real fleet-serves restarted, killed and put to sleep while things begin to wait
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

## 8. messages sent together from Telegram are one turn

69 rows, 177 s here. Ten exchanges with a daemon and a session; each exchange is a few seconds of waiting and
then four to nine rows read from it at once, so a row less saves nothing and a wait less does.

| Break | Went red |
|---|---|
| every message is handed over at once | 42 rows: each exchange that sends two messages |
| no rule for an album / the cap is 60 s / nothing goes into a running turn | 32 rows: the album's, "...and so is one past the cap", the cap's, both running-turn exchanges |
| anything goes into a running turn, the desk's too | "...it is held with --after-turn" and "...the owner's message ran next, saying it was held". **"a message to a desk turn is never put into it" stays green**: `fleet-send` holds it too |
| a voice note goes into a running turn | its first four rows, always together |
| a command overtakes what was sent before it | "...handed over before the command was answered" alone. **"...and what was sent before it went first" stays green** |
| a batch is not written down as it arrives | nothing: another write of the same file follows within the second. "a held message is in the state file inside the window" cannot tell when it was written |
| a batch kept over a crash is dropped at the start | "...it hands the batch over", "...from the state file", "...exactly once": together |
| a batch is never let go of | 49 rows: everything after is off by a turn |
| the hold notice does not name the task | the two "told what it waits behind", together (one for a voice note, one for the desk) |
| a folded message's address is not given | the first three of the four races by hand |

**Rows to take out**
- "...and what was sent before it went first" (a command): green on its own break; the row after it asks the log for
  the order and goes red. Guards an order of messages, not a lost one: what was sent still goes.

**Rows to put together** (read from one exchange, red together in every run above that reached them)
- "...that opens with the caption" + "...and has three photo lines" + "...no placeholder for the uncaptioned two":
  the album's prompt, whole. The third was never red.
- "...the first turn holds the first message" + "...every message in exactly one of the two". Guards a lost message:
  the second row holds the first.
- "...he is told what it waits behind" + "...at once, while that turn still runs" (the voice note); the same two for
  the desk stay, as the other kind.
- "...each message answered exactly once" + "...the first by the turn it started" + "...the second by its own".

**Waits**

| Wait | Seconds | Would the event do? |
|---|---|---|
| a message a second for 40 s, past the 30 s cap | 44 | 34 messages would do (the cut comes at 30 and a message has to be left out): **-6**. With the cap read from the environment and set to 6 s: **-34**, which is a change to the program |
| four "slow" turns that last 8 s each | 32 | yes: the turn has to last until the second message is in, which the test can say with a file. About **-12** |
| after the crash: the 10 s window again, then `sleep 12` for a second delivery that must not come | 25 | a window of 4 s is long enough to be killed in; the second wait proves a NOT and follows the window: 5 s. About **-12** |
| `sleep 4`, `sleep 3` (x3), `sleep 2` after an exchange: no second turn came | 15 | no: each proves a NOT, against a window of 3, 0 and 1 s. The two `sleep 3` after a 1 s window could be 2: **-2** |
| `sleep 5` between two messages of a 1.5 s window | 5 | 3.5 s is past the window and a poll: **-1.5** |

**Never red, and no break made for them (11 rows):** the setting's two first rows, "...as a reply to the link" and
"...and the command reached no turn" (zeros), "...after Telegram was told it arrived" and "...started again" (steps of
the test), the two "held to the phone's tools" of the running turns and "...its answer did not go to the phone" (they
guard what a turn from the phone may do, and a desk answer that leaks: **stay**), "...but is kept when its turn is the
one running", and "a line that arrives as the second runs out", which is about the test's own stand-in.

## 11. entering master creates it once, and only when it is absent

**This group is 5 rows and takes 1 to 2 seconds.** The 2.3 minutes and 952 rows asked about are the next group's
in the file, "the fleet's memory (fleet-know): every writer, the graph, ..." (117 s, and a floor of 600 rows). That
group was not asked about here; if it was meant, it is still to do.

| Break | Went red |
|---|---|
| master is made again when it is there | "master present: nothing is printed" and "...and new-session is never invoked": together |
| it says it is there and makes nothing | "master absent: it is created" and "...and still exactly one master": together |

"...and the call reports success" stayed green on every break, also where no master is made: it reads
the exit code, which those leave at 0. Nothing here is worth a change: no time to win.
