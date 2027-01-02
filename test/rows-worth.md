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
| 3 | Ghosts: the screen, fleet-ghost and the fleet_ghost tool are one path, and which app opens is the server's to say | 5.2 | 349 | 0 | 3 places (8 rows and 5 rounds fewer) | the page looks every 2 s instead of 4; two waits of 8 s for what never comes | ~1.3 |
| 4 | Ghosts: the browser's guard holds what submits, sends, pays or deletes, per site, and never types a password into another site | 4.8 | 215 | 0 | 3 places (2 rows and 7 pages fewer) | 15 s to 12 s; three of the six late writes | ~0.45 |
| 5 | Ghosts: one that dies comes back, and one the owner stopped does not | 4.7 | 246 | 0 | 4 places (11 rows fewer) | a start limit of 3 s where 30 s is waited out; one ghost restarted for a language instead of all | ~1.5 |
| 6 | Ghosts: a session's request, a link into a project and how many wait reach whoever has projects | 4.5 | 104 | 0 (52 if one diagonal is enough) | 2 places (4 to 12 rows fewer) | none needed: the four combinations side by side | ~2.3 |
| 7 | a Telegram chat talks to a fleet session, end to end | 3.3 | 229 | 5 | 8 places (about 21 rows and 4 turns fewer) | the slow turn, 4 s | ~0.25 |
| 8 | messages sent together from Telegram are one turn | 3.1 | 69 | 1 | 4 places (6 rows fewer) | the slow turns, the crash's window, the cap's 40 messages | ~0.6 (~1.0 with a shorter cap) |
| 9 | fleet-batch: what the merge guard refuses it refuses before a push, and a crash between two merges loses none | 2.9 | 91 | 0 | 5 places (9 rows fewer) | none; the eleven scenarios three at a time | ~1.5 |
| 10 | push after a gap: two real fleet-serves restarted, killed and put to sleep while things begin to wait | 2.4 | 49 | 0 | 2 places (2 rows fewer) | "nothing rings" 3.5 s to 2.5 s, one 3 s to 1.5 s | ~0.5 |
| 11 | entering master creates it once, and only when it is absent | 0.02 (asked as 2.3) | 5 (asked as 952) | 0 | 0 | none | 0 |
| 12 | Ghosts: a browser of its own fills real forms, and says what the page did with it | 2.3 | 83 | 0 | 2 places (5 rows fewer) | none | ~0.1 |
| 13 | fleet-serve: push tells a phone about the two events, and shuts up otherwise | 2.2 | 63 | 0 | 3 places (3 rows fewer) | ten `sleep 6` to 4 s (3 s at the tightest) | ~0.35 |

Together: about 13.8 of 51.2 minutes.

**Not done yet:**
2. the phone's bootstrap: pairing, passkeys, the frame and §11, in a real browser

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

## 3. Ghosts: the screen, fleet-ghost and the fleet_ghost tool are one path, and which app opens is the server's to say

349 rows, 280 s here. The first 160 rows ask the server, the command and the tool with no page and take
**30 s together**. The rest drives one page, and there the time is: a page is loaded again 22 times, and every change
made from outside it is seen only at the page's next look at the list, **every 4 s**.

| Break | Went red |
|---|---|
| a removed ghost's folder is not kept | "...the folder is kept aside and the session stopped" |
| a question is taken back by anyone | "a question is taken back by the ghost that asked it and nobody else..." |
| a second question while one waits | "...a second while the first waits is refused..." and "a question the owner answered in the chat does not hold the next one..." |
| an Always is taken for what is asked each time | "...and the server refuses an Always for each of the six..." alone |
| Remove leaves the skill's folder | "...Remove deletes its folder and nothing else..." alone |
| a ghost asks about another's screen | "screen-check: a ghost asks about its own screen only..." and "... another ghost cannot report one for it" |
| full memory is not asked about | "full: fleet-ghost new is refused...", "full: New ghost on the screen is a 409...", "full: Start on a stopped ghost..." and the owner's cap: together |
| a ghost answers its own question | its own row, "an answer in the box...", "a key: saved under its name...", "Don't..." (the answer is given already) |
| Allow once lasts | "Allow once...", "Always...", "...and taken back...", "screen-check: allowed once, it runs once...", "...who allowed it" |
| the owner wrote first and is told still | "the owner wrote first: nothing more is sent..." alone |
| the screen with Use this computer off | "screen-check: with Use this computer off every call is refused..." alone |
| a relayed message, a check-in, a plugin's prompt drawn as the owner's | their four rows |
| a key is typed in the open | "a key box: masked, with Show..." alone |
| a question taken back is not said | "a question it took back: one quiet line..." alone |
| a hold does not say why | "a held call in the chat...", the six cards "a walk over the home folder..." to "...what spends money...", and four more: together |
| a choice has a Skip too | "a question with choices..." and "...and in Spanish": together |
| the answer is told wrong after a tap | "...Don't, tapped..." alone |
| an entry of another ghost of that name counts | "Use the screen: off needs no passkey..." and "...an entry for a ghost of that name..." |
| Enter in a question's box does not send | **no row.** "a name typed in its box and sent with Enter..." stays green: the introduction's box is another one |

**Stayed green on every break: 301 rows**, by far the most because nothing near them was broken: what a ghost's
CLAUDE.md says, the two trust files, the guard's readings of a shell command, the macOS and Windows sheets, the
introduction. **Not asked.** They guard **a sign-in**, **money** and a computer used without a yes, or are free.

**Rows to take out:** none.

**Rows to put together**
- "a question with choices..." + "...and in Spanish": red together; the second loads the page again for two words. With
  the other three "...and in Spanish" rows (the model, the access handed over, the routines) it is four page loads for
  strings that one row could read from the word table without a page: about **-8 s**. Guards a tap by accident at most.
- the six rows "phone-393: ..." about full memory and their six of "desk-1440: ...": the same sentences read twice;
  "...each figure held to its unit" is the only one the width can change. Not asked by a break of the page (the three
  server rows "full: ..." went red together, these take a figure of their own). Four rows fewer if the desk keeps the
  sheet's place and the phone the words. No time worth naming.
- the six cards "a walk over the home folder..." to "...what spends money...": they stay six rows, each its own words,
  but are six rounds of ask, wait for the page, answer, wait for the page: **51 s**. Asked for together they are one
  round: about **-35 s**, or -20 when the page looks more often (not tried). Guards **a sign-in** and **money**.

**Waits**

| Wait | Seconds | Would the event do? |
|---|---|---|
| the page's next look at the list, every 4 s: 31 waits of 2.5 s or more | 125 | nearly: the page has no other word of a change, but the test can let it look twice a second (it asks at most every 2 s then). Tried in a copy, by one line put into the page, together with the two waits below: 280 s became 226, all rows green. About **-38** |
| after "a tap answers with that choice": a wait for `.msg:last-of-type .ghost-answer`, **which never comes**: it waits out its 8 s and the row reads what was there all along | 8 | yes, with the last message's answer: **-8** |
| before "Use this computer is a switch of its own over the four": a wait for exactly four switches, where the page has more: waits out its 8 s | 8 | yes, with the four it means: **-8** |
| `sleep 4500` before "...on, on a machine with no Windows screen, it is still live" | 4.5 | the page's next look again: with the line above, 2.5: **-2** |
| 1.1 s: "a whole second later" | 1 | no |

## 4. Ghosts: the browser's guard holds what submits, sends, pays or deletes

162 rows on Linux (the 215 of the list counts the Mac's), 291 s here. The first 108 need no browser; the other 54 press
things in a real one against a stand-in site, and most of the minutes are there.

| Break | Went red |
|---|---|
| a write sent after a press is not a submit | 26 rows: every held write of the real browser, and the first unit row of it |
| sending a POST form is not a submit | 24 rows: the submits, the sign-ins' "held" rows, Always, a yes across two pages |
| a password goes into any site | "a password goes only into its own site...", "...and with every switch off...", "a password into another site is refused, not held": together |
| paying can have an Always | "an Always for paying on that site is not read..." alone |
| a form that was typed into is still a sign-in | "(i) a form that was typed into...", "(i) the sign-in's own form...", "(i) an email change...", "(i) the real login with the username typed" |
| a password's grant is never spent | "a second submit after the first...", "another form on the page is held...", "(ii) the second sign-in..." |
| any page is the learned login page | the three "(ii) ... another path" rows, and two of the real sign-ins |
| the button that Enter presses is not read | "Enter in a field is judged by the button it presses..." and "Enter in "Card"...": together (without and with a browser) |
| five minutes are not a limit | "(3) a fresh code after...", "a sign-in's submit more than 5 minutes after...", "the engine's own press..." |
| a code needs no password step | "(3) a code submit with no password step...", "a second submit after the code is held...", and two that follow |
| a code goes into any field | "a code goes only into a field that reads as one..." alone |
| a press is not watched past its answer | "a write 2 s and 3 s after the press...", its two followers, "one address for everything...", "(a) ... 1.5 s after the press" |
| a page's own writes are not known | **nothing.** "a page that keeps itself alive every 3 s..." and "...the same keep-alive every 1 s..." stay green |
| a page too busy to send counts as quiet | **nothing.** "...and a page busy for 1.5 s before it POSTs..." stays green: probably caught by the watch after the answer, which was not broken in that run |

(The code breaks shared a run with others; what is listed beside each is what its own code can reach.)

**Not asked: 99 of the 162 rows stayed green**, nearly all because nothing near them was broken: 31 rows about what a
ghost's shell and file tools may read ("`.browser` is refused..." to "...while what is not in it reads as before"),
the addresses of this computer, the audit, `sms-mac`. They guard **a sign-in that leaks**, run without a browser in a
few seconds, and are not proposed.

**Rows to take out:** none. Every row guards **money**, **a sign-in**, **a password that leaks** or **a tap by
accident**. The three that stayed green on their own break are not proposed either: each is the only row with that
page, and the code has a second net under it.

**Rows to put together**
- "a password into another site is refused, not held" (by the server) + "...and with every switch off, a password into
  another site is still refused" (the same call by the guard): always red together. Guards **a password that leaks**.
- "...and the same submit is not held there any more, and is still held on another site" into "Always adds one allow:
  submit, on that site": the same hold, red together on the one break that reached them.
- the nine ways a page can send and be gone: 18 pages, each opened, pressed, left and asked about. On the break all
  nine went red together, and only "(a) ... 1.5 s after the press" also on another. Each way is a road of its own in
  Chrome, so the ways stay; but fetch, beacon and fetchLater are asked in up to all three for one way. Asking each
  of the three kinds on two ways (7 pages fewer) is about **-15 s**. Guards **money** (a payment sent as a window
  closes). This is the weakest proposal here: no break told the kinds apart.

**Waits** (all in the real-browser half)

| Wait | Seconds | Would the event do? |
|---|---|---|
| "a write 15 s after the press is past the watch": until it arrives | 15 | the watch is 10 s: 12 s is past it. **-3**. It proves a limit that is known and accepted |
| "a page that keeps itself alive...", two times 10.5 s, and 2.5 before the second | 24 | no: nobody is asked in the ten seconds after. Both pages could be watched in the same ten seconds only with two browsers |
| a write 2 s and 3 s after the press, three pages each | 18 | the 3 s ones ask the same as the 2 s ones (red together, one row): three pages fewer, **-11** |
| 1.1 s three times: a whole second has to pass | 3 | no |
| `pause(300)`, about forty, after a press before what the site received is counted | 12 | no: each proves a NOT |

## 5. Ghosts: one that dies comes back, and one the owner stopped does not

246 rows, 205 s here. One scene after another with real sessions, a stand-in agent and the keeper's clock moved by
hand, so the backoffs (5 s, 30 s, 2 minutes) are *not* waited for. Most rows read what a scene left.

| Break | Went red |
|---|---|
| an owner's stop is not read | its four rows, the owner's Start (2), and five further on that find a stopped ghost up |
| it never gives up | the ten rows of the fourth death |
| a restart does not back off | the helper ended at its first scenes: what it says is red, the rest not reached |
| a sign-in asked for at a restart counts as a strike | 20 rows: the three sign-in scenes (a sign-in screen, the first-run picker, a ready prompt), each with the same five |
| a held pane that asks for a sign-in is not read | "...its held pane is kept, and nothing was started" alone |
| memory is not asked | "with memory full a dead ghost is not restarted" and three after it |
| signed in again is not read | 30 rows: every ghost that should come back does not |
| the shell's job notice is kept | "...and not the shell's notice...", "...with the last lines the agent said...", and of the five notices **only "(a bare notice)"** |
| a ghost found signed out / on a question is not read | "a ghost found running signed out..." (and the sheet's four) / "a ghost found standing on one..." |
| a question at a restart is a strike | "gone with its machine while it waits..." and "...nor to one the keeper made..." |
| one idle look is enough to restart | "its turn over, one idle look is not enough..." and "...the next one restarts it" |
| a guess of the language moves a choice, or another guess | its two rows, and "the same language chosen after it was guessed..." |
| a ghost on old words about paying is not rewritten | "a ghost whose block leaves out that what pays is asked...", "...once it is idle" |
| ...nor one on old words about its language, or about taking a question back | the two "on the old rule" scenes and "told nothing of taking a question back": two rows each, "...given the new one, asked to restart" and "...once it is idle", always together; "...and once only" stays green |
| a change of language asks nobody to restart | nine rows: "...asked to restart" and "...once it is idle" of each of the four changes, together, and the audit's |
| a restart that is asked for is never made | 46 rows; **all fourteen "...once it is idle" rows together** |
**Stayed green on its own break:** "the crashed card keeps the agent's lines and drops the shell's job notice" for Linux
SIGTERM and SIGKILL and macOS SIGTERM and SIGKILL. Their lines also hold the start
command, and a second rule drops every line with that.

**Rows to take out:** none. What the group guards is **a lost message** (a ghost that is down answers nobody), a ghost
started that its owner stopped, and **a sign-in**.

**Rows to put together** (no time in it)
- the four platform notices into two: "(Linux)" and "(macOS)", each with both signals. They are four strings given to
  one function and never went red. "(a bare notice)" stays. 2 rows fewer.
- in the first-run picker's scene and in the ready prompt's: "...the roster says it needs a sign-in" + "...and
  fleet-serve says so once". Red together in both, and with the same two of the sign-in screen's scene, which stay
  apart. 2 rows fewer. Guards **a sign-in** (the owner is told); the joined row holds both.
- each of the four scenes of old words (two old language rules, taking a question back, what pays): "given the new one
  and asked to restart" + "...once it is idle" into one row: red together in each, on its own break and on the restart
  that is never made. "...and once only" stays. 4 rows fewer.
- "...no strike, no crash" / "...still no strike" / "...it is up, and not counted" into the first row of their scene:
  red together on the strike break. 3 rows fewer.

**Waits**

| Wait | Seconds | Would the event do? |
|---|---|---|
| "a Claude still drawing at the deadline is said as slow, twice": the start of the pane waits out its 30 s for a prompt, before the 3 s the row is about | 34 | yes: the case before it sets that start limit to 3 s, this one does not. **-28** in a copy of the test: 34.6 s became 6.6, every row green |
| "...once it is idle" after a change of language, five times: **every** ghost that is up is restarted, one a look, and the row is about one of them | 52 (8 to 12 each; the eight others take about 1) | the others can be stopped first. **-33** in a copy that stops all but two of them first: 52 s became 19, every row green |
| "a cold Claude, blank for 6 s and its link 7 s behind": both limits are the stand-in's | 14 | 4 s and 4 s are past the 3 s and the old five looks are gone: **-5** |
| `crash()`: 1.2 s before an agent is killed, four times | 5 | until its start is written, which the stand-in does: about **-3** |
| `settle` 1.7 s, for an account's answer to be old | 7 | no: the age is the program's |
| "the sign-in's own pane..." until 7 s have gone | 7 | no: the limit is what it asks; 4 s would do: **-3** |

## 6. Ghosts: a session's request, a link into a project and how many wait reach whoever has projects

104 rows, 270 s here: 22 to 28 rows at each of two widths in each of two languages (the slow three in English only).
Every combination opens the client some thirty times; the rows cost what their page costs.

| Break | Went red |
|---|---|
| another request opens by itself once one was answered | "...answered, the next request of another session does not open by itself", both widths (English only) |
| an address is read late | "...and an address of another ghost's session goes to that ghost", all four |
| a ghost's own session opens the dialog | "...and a ghost's own is its chat, with no dialog", all four |
| a request that is gone is waited for | "...a push for a request that is already gone leaves nothing", both widths |
| a ghost's own requests are counted | "the row to the projects says how many of their sessions wait...", all four |
| the dialog is shown on a guess | "before the server has said which app it is...", all four |
| the dialog listens only after the paint | "...and in the moment they can first be shown", all four |
| the button does not keep the choice | "...the link pressed again asks again, and its button opens that session...", all four |
| a tap before it is known goes Home | "...before the projects have been read", "...and before the server has said which app it is", "...which is the whole app after all": together, all four |
| it is told to whoever has only ghosts | "whoever has only ghosts sees none of it", all four |
| staying is kept as a choice | "...staying: Ghosts, and nothing chosen", all four |
| the Spanish words of the row are too long | "the row to the projects...", **Spanish only**, both widths |
| the dialog is no sheet on a phone | "a link to a session: Ghosts, and a dialog...", **390 only**, both languages |
| the page is not kept under the dialog | "...the app redrawn between an address and the news of it" (both widths), "...in the middle of a ghost's chat: over it, and staying..." (all four) |

Of fourteen breaks none went red in only one of the four combinations: **a fault of the width was seen in both languages,
a fault of the words at both widths.**

**Stayed green:** "a push that opens the queue" and "...the first page", "a request's name, pressed in Ghosts",
"...and it does not come back by itself, loaded again", "a notification tapped with the menu open" and the like: **not
asked**. Two breaks meant for the first rows (the dialog never drawn) made every wait run to its end and the run was
stopped after nine minutes, so they say nothing.

**What I would do: the four combinations side by side, no row out.** They share nothing but the browser, and the helper
already takes `--only 390-en`. Tried here, three at once and the last (1280 in English) again alone after this machine ran
out of memory, every row green: 47, 53, 97 and 85 s, so the whole would last
about 100 s instead of 270. On a Mac with fewer cores perhaps half instead of a third: about **-2.3 min**.

**Rows to take out:** none needed for that. If less is wanted still: one diagonal (390 in Spanish, the narrow page with
the longer words, and 1280 in English) saw every one of the fourteen breaks. 52 rows fewer. What would no longer be
seen: words too long only at 1280, or English too long at 390. Guards **a tap by accident** (a chat left for a page
nobody asked for), which the two that stay still ask.

**Rows to put together**
- "...before the projects have been read...", "...and before the server has said which app it is" and "...which is the
  whole app after all: its Home...": red together in all four.
- "a push that opens the queue" and "a push that opens the first page": the same press with two addresses, never red
  apart (and not asked by a break of their own). Guards a lost message; about **-3 s** a combination.

**Waits** (English only, once at each width; twice in a run). Side by side, they are what the longest combination lasts

| Wait | Seconds | Would the event do? |
|---|---|---|
| `sleep 17000`: the wait for a request that is gone has ended (its limit is 15 s) | 34 | no: proves a NOT. With the limit settable it would be 3 s: a change to the program. Once, at one width, is enough: **-17** |
| `sleep 5500` after it: nothing opens | 11 | no, a NOT, one round of the list (5 s). Once: **-5.5** |
| `sleep 5500`: the next request does not open | 11 | the same: **-5.5** |
| `sleep 2500` before the request is there | 5 | no, a NOT. Once: **-2.5** |
| news held back 5.5 s | 11 | no: a round of the list has to fall in it. Once: **-5.5** |
| `sleep 1500` (x2) and 1200 (x2) at the end of each combination | 22 | no, NOTs, go with the combinations |

## 7. a Telegram chat talks to a fleet session, end to end

229 rows, 215 s here. About 60 messages, each a real turn of 2 to 3.5 s in a stand-in session (1 s of that is the
stand-in waiting for the end of a paste). All the other rows read what a turn left, at no cost: **only a turn less
saves time.**

| Break | Went red |
|---|---|
| a stranger's message is taken | "a stranger's message is dropped, and logged", and 10 rows after it, off by one turn |
| a file over the cap is taken | "a file over the cap is refused..." and "...what to do instead" together; "a byte over the cap..."; "...and the turn is told" |
| nothing is redacted | 11 rows, each of another way out |
| the sender names the file | only the seven "...under a generated name" rows and those of the 300-character and the newline name |
| no quote of what is replied to / quoted whole | the nine reply rows / "a quote is cut to 400 characters" and "...so it cannot forge a line of its own": together |
| the quoted file is not fetched | the replied-to rows (8) |
| a voice sent is not remembered | 13 rows of the spoken answers |
| everything is spoken | the "never spoken" rows (7): a text, a file, an audio file, a question, a note, a video note |
| no receipt for a voice note | its rows (6), three kinds of note |
| links are not sent after the voice | "links follow the voice in one text reply", "...only the URLs", and the three of the stop before links |
| a failed voice drops the answer | 12 rows: "the text still goes, and nothing else" and "...the full answer survives" in all six ways to fail, always together |
| a failed voice is not logged | "...logged" in three of the six ways: the other three are logged elsewhere |
| a failed voice is not marked as failed | **no row: "...and the answer is not sent again" (6) stays green** |
| a busy session's message is not marked as held | "...the message ran as its own turn" alone |
| a repeated tail is not cut | its two rows, together |
| an image sent as a file stays a file; a caption is lost on a voice note | their own rows |
| the tool guard's wiring is not asked | no row: "start refuses while the tool guard is not wired" and "a message while the guard is unwired is refused" stay green |

The guard's wiring is asked in four places (at start, when the daemon runs, and twice at delivery) and one was broken:
the others still refused. Those rows are **not answered** by it and stay: they guard an answer to a turn with no guard.

**Not asked** (stayed green because nothing near them was broken): what a turn from Telegram may do (its shell call
refused, the read let through), the long answer cut in several messages, a PDF and who may read it, `send` and the MCP
tool, hearing a long note here (2 rows, 14 s), stop and the kept answer, the log's silence.

**Rows to take out**
- "...and the answer is not sent again" in five of the six ways a voice fails (kept once). Green on its own break, and
  it looks once, at once, at an empty outbox: a second answer a moment later would pass. Guards a message told twice.

**Rows to put together**
- in each of the six ways a voice fails: "the text still goes, and nothing else" + "...the full answer survives,
  including its links" + "...no voice reached the chat": one row, what reached the chat, whole. The first two are
  always red together and the third never was. 12 rows fewer. Guards **a lost message**: the joined row holds it.
- "a speak-cmd that writes nothing" + "...that writes something else": one turn with a file that is not a voice and
  one with none end in the same place, but each is a check of its own in the code and they were not told apart by a
  break: **left, not proposed.**
- the five names a sender can give a file (`../../x.sh`, `a/b`, 300 characters, `.htaccess`, a newline): five turns
  that ask the same four things. Sent together they are one turn with five file lines: about **-11 s**. Guards a file
  written where its sender says; every name stays asked.
- "...and it is there" of those five into "...stored in the session's store". 5 rows fewer.

**Waits**

| Wait | Seconds | Would the event do? |
|---|---|---|
| the "slow" turn, 4 s, that a message waits behind | 9 with its turn | yes: until the message is held, which the daemon's log says. About **-2.5** |
| `sleep 1.5`: a desk task's answer does not go to Telegram | 1.5 | no, a NOT (guards an answer that leaks) |
| a voice command that hangs, until its limit of 1 s | 1 | it is the row |
| 1 s of silence that ends a paste, in every turn | 60 | the stand-in is shared with other groups: not touched |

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

## 9. fleet-batch: what the merge guard refuses it refuses before a push, and a crash between two merges loses none

91 rows, 121 s here. Eleven scenarios, each with a git origin, a checkout and a stand-in for `gh` of its own, one
after the other. There is no fixed wait in it: all of it is `git`, `node` and the hook being started. Rows are read
from what a scenario left, so a row less saves nothing.

| Break | Went red |
|---|---|
| the merge guard always says yes | 20 rows, every refusal |
| ...is not asked again at the step | "--admin lifts no check of ours", "a worker cannot step the lead's batch either", "a hold placed while the CI ran" (2) |
| ...is not asked in the plan | 16 rows, the refusals of `--go` |
| no guard to ask is read as a yes | "no guard to ask: refused, nothing pushed" and "...saying so": together |
| a folder of its own is not told to the guard | the two other ways a worker is known, the sub-lead's refusal, the lead's start |
| a merge GitHub made before the crash is not seen | "...step again: none merged twice, none forgotten" and "...the first is known for what it is" |
| the draft PR is not looked for again | "...step finds that one, and opens no second" alone |
| a re-run is not remembered | "...they are not re-run a second time" alone |
| a stopped batch goes on | 8 to 12 rows of the two stopped scenarios |
| ...a green half of it, by its own name | its row and "...saying it was given up": together |
| a head that moved is merged | "a green batch whose head moved..." (3) and "a half tested again, whose PR moves meanwhile..." |
| a PR's own failed check is not looked at before the first merge / between two | 5 rows / 3 rows, each set always together |
| a PR GitHub would block is not looked for | "a PR GitHub would block stops the merge..." and "...naming it": together |
| a refused merge goes on | "a merge refused halfway stops there", "...with GitHub's words", "...and step goes on", "...and the rest stay out" |
| `--admin` does not reach the merge / what it went past is not said | its own row alone, each |
| a lock held by a live run is taken / one of a dead run is kept | its own row alone, each |
| a branch of somebody else's, or of any name, is deleted | "a branch somebody else pushed to is left..." (2) / "a name that is not batch/<id>..." alone |
| the pre-push hook is skipped / commit hooks judge the throwaway merge | its three rows together / its own alone |
| in front of the tool: the rule gone | its four rows (71 to 74); by path only: its own alone; `step` only: its own alone; any word with the name: "...and its dry run and status are not" |
| Jarvis does not ask / a PASS is not said | its own row alone, each |
| the check result of another head is read | "a head that moves between two merges: its checks are not those of what was tested" and "...and that is said": together |
| `--admin` is let through with `--go` | "--admin is not for --go, which merges nothing" alone |

**Stayed green on every break:** eight rows for what has to be let *through* ("the lead passes...", "a sub-lead
passes...", ""workers can merge" lets a worker through", "...its children's PRs into its own branch are not", "...and
once released the batch goes on" and the like): red only under a guard that always refuses, which was not tried. Also
"...and not for the one whose checks all passed", "killed as the draft PR was opened" (says the crash was staged) and
"...and nothing was merged".

**Rows to take out:** none. Every one guards **the merge gate**, and every one costs next to nothing.

**Rows to put together** (always red together above; no time to win, 9 rows fewer to read)
- "a check of its own that failed since: --admin merges nothing" + "...naming the PR, the check and the way on" +
  "...and without --admin it says that..." + "...by no word of it"
- "a check of its own that fails between two merges stops at that PR" + "...saying which are in and which are not"
- "a PR GitHub would block stops the merge before the first one" + "...naming it and the way on"
- "no guard to ask: refused, nothing pushed" + "...saying so"; "the gate on and no PASS..." + "...saying so"
- "...its pre-push hook does run, in the checkout" + "...and its no is a no" + "...in its words"

**Where the minutes are:** the scenarios share nothing, so the helper could run them three at a time, as the
push-after-a-gap check does with its halves. Tried here as three processes at once: all 89 rows, all green; the
parts took 133, 180 and 63 s beside everything else that was running, so the whole would last as long as its longest
third. About **-1.5 min**, and no row lost.

**Waits:** none.

## 10. push after a gap: two real fleet-serves restarted, killed and put to sleep while things begin to wait

49 rows, two halves side by side: "gaps" lasts about 105 s here with little else running and "sends" about 80, so
only what the first half loses is saved. Nearly all of it is waiting: 68 s of fixed waits in the first half, 45 in
the second, the rest restarts.

| Break | Went red |
|---|---|
| the file is never read after a restart | 9 rows of the second half; the first half stops at its first rows (22 not reached) |
| only a change seen with one's own eyes is news | 8 rows: each that says a session, a lead or a dialog *began* meanwhile |
| a wait that was known already is news again | 23 rows: every "none of them again", and each that counts exactly |
| a long gap drops nothing | "after a night away..." and "a laptop that slept..." |
| a push that could not be sent is not kept | "no network yet when it starts..." alone |
| what the desk held is not kept | "what the desk held before the restart..." and "...and what the desk held of it..." (what a ghost learned): together |
| the file is written at every look | "it is written when something changes, and once a minute" alone |
| a paired machine that was silent is no gap | "a session that began on the paired machine..." and "a laptop that slept..." |
| the file stays when no device is left | "with no device left nothing is kept..." alone |
| the file is taken for everybody's | "it is for this account alone" alone |
| a broken file is not said / an event is kept whole | "a file that is torn / from a newer version / not one of these" and "one that can be neither read nor written": the four together / no row (see below) |
| a push already sent is tried again | "no network yet when it starts...", "...until it arrived", "killed while a push is on its way" |
| what is asked is written to the log | no row: **"what is asked is in neither log" stays green** (below) |

**Rows to take out:** none. They guard a lost message (a wait nobody is told of) and one told twice.

**Rows to put together**
- "...once, whichever of the two starts again" (its second half: the paired machine starts again and nothing rings,
  12 s of waiting) into "...nor when the paired machine was away", which makes that same restart and waits the same
  12 s: with what the ghosts learned put before it, one restart asks both. About **-17 s**. Guards a message told twice.
- "...and what the desk held of it before a restart rings when he leaves" into "what the desk held before the restart
  rings when he leaves, an answer too, ...": one stay at the desk instead of two, red together above. About **-11 s**.
  Guards a lost message.

**Waits**

| Wait | Seconds | Would the event do? |
|---|---|---|
| `none()`: nothing rings, 3.5 s (7 in the first half, 17 in the second) | 84 | no, each proves a NOT. But a look is made every second and five other rows take 2.5 s for the same: **-1 each**, 7 s of the first half |
| the paired machine is asked again only after 10 s: 12 s twice, 14 s once | 38 | no: it is the program's own rest. One of the three goes with the row above |
| `settle` 1.5 s after a push, for a second one that must not come | 33 | no, a NOT; one look and a half, so not shorter |
| 5 s while the paired machine is away and is asked every three | 5 | no: that it gave no answer is the row |
| 3 s while it is away, in "...nor when the paired machine was away" | 3 | 1.5 s is past a look: **-1.5** |

**Stayed green on every break:** the 7 control rows (they say the fixture stands; they cost nothing); "...and that is
all"; "it has names and status words in it, and neither what anybody wrote nor a device", though an event was kept
whole; "what is asked is in neither log" (2), though a line with it was added, which the test's events may not reach;
"no connection was made off this machine" (2), not asked. The last five guard **a name or a text that leaks**: not
proposed, and the two breaks that did not reach them have to be made sharper before anything is said of them.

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

## 12. Ghosts: a browser of its own fills real forms and proves each field, and hands a sign-in over

83 rows, 126 s here. Chromium and pages of the test's own; the fixed sleeps are three, 3.6 s together. The rest is
pages opening, keys typed one by one and some twenty hand-backs of a window, each a browser started again. The 30 s
in the helper are limits that nothing waits out.

| Break | Went red |
|---|---|
| a field is said to hold what was typed, whatever it holds | "held as typed...", the date and amount typed by key (3), "a field that keeps five characters of ten", "a field that empties itself" |
| what was there before is not told apart | "held as typed...", "type into a field that held something", "... and one that held something already" |
| an amount a hundredth of the one typed is taken for it | "... and an amount a hundredth of the one typed is not it" alone |
| keys go on after the page moved the focus | "a page that moves the focus halfway..." |
| a masked field's content is told | "a password field that cuts what was typed..." and "a filled value the page copies into the field being typed into..." |
| a control is not pressed by its label | the five radio and checkbox drawings, "... and pressed again", the form in a frame (2) |
| a thing under another is pressed all the same | "under a label that is all a button...", "... and nothing else was pressed for them", "a link in a frame with a layer over it..." |
| the state after a press is not said | the five drawings again, and four rows of states |
| a captcha is not seen | its three rows, always together |
| a refusal (403, 429) is not said | its two rows and the two "in a space" rows |
| a space is told what a computer is told | the two "in a space" rows, always together |
| a page that is gone is not said | "a page whose process ended...", "... and with the guard's own word...", "... but not for one of a minute ago" |
| the cookies are not given back | 12 hand-back rows; read only at Hide: 8 of them; the last tab forgotten: 5 of them |
| the tabs are not given back | the helper stopped there: 17 rows not reached |

**Stayed green on every break: 31 rows.** Most are about things that were not broken (the words of a ghost's block, a
form among 30 frames, date fields, the user agent, addresses after a refusal): **not asked**. Of the others:
- "the owner signs in, **in the live view**, and gives it back...", "... and goes on from there", "... (that was the
  owner's sign-in...)": green with the cookies not given back, with the last tab forgotten and with cookies read only
  at Hide, since the browser is never ended there. Guards **a sign-in**: stays.
- "... (that was the owner's sign-in: with its cookies gone, it is signed out)", twice: a control of the page.
- "Plain radio / Plain box, as the browser draws it": the control for the five drawings.

**Rows to take out:** none. Nearly every row guards **a sign-in**, **money** typed wrong, or **a password that leaks**.

**Rows to put together**
- the five drawings of a radio or checkbox pressed by its label, red together on all three breaks that reached them:
  one row that names the drawing that failed. Guards a press that did nothing. No time to win, 4 rows fewer.
- "the browser goes at a Hide with no tab left" + "with no tab left, a browser that would say it has no cookies":
  red together on all three breaks; the second is the first with a worse answer, so it holds it. Guards **a sign-in**.
  One hand-back less, about **-4 s**.

**Waits:** 2.5, 0.6 and 0.5 s: each lets a page finish what must *not* change. Left as they are.

## 13. fleet-serve: push tells a phone about the two events, and shuts up otherwise

63 rows, about 130 s here. The group does not run alone ("this filter cannot be lifted out on its own"): it was asked
in the block of 33 groups it belongs to, 1212 rows, and only its own rows are counted.

| Break | Went red |
|---|---|
| a push goes although the app was read a moment ago | "a poll a second ago means silence" (and "a personal-profile session delivers", which then finds one too many) |
| at the keyboard it goes all the same | 9 rows: "at the Mac, a need-you is held" (3), the tmux client (3), the paired host (3) |
| no window for a burst | "a burst is ONE notification" alone |
| a dead endpoint is kept | "...and dropped", "...while the 201 endpoint survived": together |
| names are sent when he asked for none | "anonymous sends the count only", "...with no name anywhere in it": together |
| a plain http address is taken | "a non-https endpoint is refused", and five rows that count devices |
| workers off is not read | its two rows, and "a new subscription is told it has workers off" |
| a release is not logged | "leaving the Mac sends what was held", "...as the one held push, saying why", "...logged as released" |

**Not asked:** the encryption (rows "...encrypted the way iOS requires" to "...a record delimiter of 0x02"), the
payload's keys, revoke, and the 401 and 400 answers. They are read from one push and cost 2 s together. "NO transcript
path", "NO note text" and "...and no cwd either" cannot be red while "the payload says what happened" is green, which
compares the payload whole; they guard **a name that leaks**, so they are only named here.

**Rows to take out:** none.

**Rows to put together**
- "anonymous sends the count only" + "...with no name anywhere in it": the first compares the whole payload. Guards
  **a name that leaks**; the first row holds it. No time.
- "linux: a tmux client typing now holds the push" + "...and serve.log says tmux held it"; "a paired host reporting a
  fresh reading holds it" + "...and serve.log names the peer": always together, no time.

**Waits** (about 95 s of the 130)

| Wait | Seconds | Would the event do? |
|---|---|---|
| `sleep 6` before each of ten cases: the last poll must be older than 5 s and the last push older than 4 s | 60 | no event says it, but both limits are the test's own. With 2 and 2 s in its config, `sleep 3`: about **-30**. "a poll a second ago means silence" then polls, and looks inside the 2 s, which is tight at one scan a second; with 3 and 2 s, `sleep 4`: **-20** and not tight |
| `sleep 2` after it, for the scan to take a baseline (ten times) | 20 | yes, if the program said so: it does not. One scan is 1 s, so 2 stays |
| `sleep 3` after "a poll a second ago", after the burst and after revoke; `sleep 2` in the three "holds" and in OFF | 17 | no: each proves a NOT. Left |
| `sleep 4` after the poll, until it is old | 4 | follows the limit above: **-2** |
