# Changelog

What changed between releases, and why it might matter to you. Written for somebody
deciding whether to upgrade rather than for somebody reading the diff — the commit log has
the detail, and every entry here names the PR that carries the argument.

## Unreleased

**A paired computer that is asleep no longer slows the app down.** Your phone talks to one computer, and that one
asked each paired computer before it answered. With a laptop's lid closed the lists waited for it, five seconds and
eight for the projects, and did so again every ten seconds or so. Now they come at once, with that computer shown
offline as before, and it is back with its projects within fifteen seconds of waking. One that is only slow is not
called offline: what it said a moment ago stays on the screen, and its newer answer comes with the next read. What is
kept that way is kept for the phone it was meant for, and a request you answered is not shown again from it.

**A ghost says it plainly when a site turns its browser away.** Some sites refuse with an empty page, and the ghost
then read a technical error and could not tell you what had happened. It now reads that the site turned the browser
away and that it stops there, as it did when the site showed a page. And in your space on a Team server it no longer
hands you the browser for it, since you would be turned away from there too: it tells you that the site does not let the
server in, and that it needs a ghost on your own computer. A captcha still comes to you, in both.

**A button that moves money asks you first, also when it says Transfer or Withdraw.** A ghost that uses your screen
stopped before Pay, Buy and Order, and pressed "Transferir", "Withdraw", "Recargar", "Renew" and "Confirmar reserva"
without a word. Now it asks before each of those, in English and in Spanish, and before any button with an amount in
its name, with Skip permissions on or off: you say Once or No. A link there asks when it finishes something, such as
"Confirm $20", and "Headphones $25" just opens. In the ghost's own browser the same words now wait for you with
Skip permissions off as well, while Spends money is on, whatever you chose for changing data. New on the list, in both:
"Actualizar plan", Hire, "Try free for 30 days", Exchange, Adquirir, Yapear, and "Confirmar 20,00" with no currency. A
button with a very long name is read to its end, where the "Pay $20" often is. And with Skip permissions on, a sign-in
code sent to a page that moves money waits for you too, as the bank meant it to.
And a button on your screen that says Confirm, Approve or Authorize, alone or with more words after it ("Confirmar
operación"), or Submit, waits for you when its window shows a sum. So does one that says Continue, Accept, OK, Send,
Agree or Proceed when its window also says that money is about to leave, such as "Transferir", "You send", "Cuenta
destino", "Valor" or "Your card will be charged" beside $250.00. It looks at the whole dialog or page, whatever stands
right beside the button, a line about privacy too. The question names that amount, and your yes is for that amount in
that window. Enter in a field there waits too with Skip permissions on, and so does such a button when what its window
shows cannot be read, which the question says. Continue in an installer, Next on a page of products, Accept on a
cookie notice and Enter in a chat go through as before. "Mover dinero" is on the list now too. A ghost that uses your
screen restarts once after the update, on the same chat, to learn it.

**With Skip permissions on, a ghost stops asking in its own browser too, except before it pays.** You turned it on and
were still asked at every new site, and at every press that sends a form, messages someone or deletes something. Those
now go through, each with its line in the record. What pays always waits for you, with Spends money off as well, and
not only when the button says Pay: "Continue" on a form that goes to a checkout waits, and so does a harmless button
whose page then sends an order or an amount, which is stopped before it leaves. Transfer, Withdraw, Renew, Book, Sell,
Change plan and Start free trial wait too, in English and in Spanish; and so does
any button with an amount in its name, such as "Confirm $20". Transfer files and Renew session do not, and a link to a product with its price just opens. When what a page sends cannot be
read, the record says so. Your own rules still ask, and what was refused still is.
A first sign-in goes through without teaching the ghost which page is the login: turn the switch off and you are asked
at the next one. A ghost that has both switches on restarts once after the update, on the same chat, to learn it.

**An answer closes its question, also when you type it while Claude is working, or when the question is old.** What
waits on you kept questions you had already answered, and grew by dozens a day. A message sent while a turn runs was
never held against them, and neither were the first of several you sent in a row; an answer to anything but the newest
ten closed nothing either. Now each message counts once, for the questions that were there when you sent it, also when you sent it from your
phone to go after the turn, and with
many open the ones your words are nearest to are looked at first. Nothing closes without your words: not for its age,
not on an "ok" sent while Claude works, and not when you wrote about another pull request, project, environment or date.
"No, move it to Monday" and "yes, merge it and then rebase #172" are answers, and close theirs.
What is on your list already stays until you answer it.

**A session that was open when you shut the computer down shows as lost, like one that crashed.** Shutting down
ends some sessions properly, and those had no card anywhere: not on the grid, not on the phone, not in
`fleet-list`. You had to remember the name. They now get the same lost card, for the same seven days, and pressing
it reopens them. A session you ended yourself does not: `/exit`, a stop, a sleep, a restart and a switch of agent
leave no card, and neither does an end nobody can explain. It counts from this version on. And one status file cut
short, by a power cut say, no longer stops `fleet-restart` from reading the others.

**A command asked for twice is asked twice.** After you answered a request, the same command asked for again never
showed on the first page. And an answer lost on the way no longer says it did not reach Claude, which invited a
second tap that could answer the next question. The dialog of requests now closes with its last one, so a later
request no longer opens it by itself.

**A Yes to a request that counts down goes in.** Claude gives some requests two minutes and shows the time left. The
time was read as part of the question, so each second it was another one, and a Yes from the phone was refused every
time, until Claude blocked the request itself. And a notification tapped while the app is still opening shows its
request over the page you were on; it could leave you on an empty first page.

**A session that was open when you shut the computer down can be reopened.** Shutting down ends a session
properly, which removes its status record, and `fleet-restart --reopen` then refused it: "the conversation's
checkout () is gone", with the checkout right there. It now reads what the session left as it ended, and comes
back in its own folder on its own conversation. When a folder really is missing it names it, after looking in
the snapshots a restart keeps.

**A second tap no longer answers a request you have not read.** When one request was answered, the next moved
up under your finger with its Yes live at once, and a chat's sheet that opened by itself did the same: tapping
on gave a yes to a command nobody had looked at. Now what has just come up waits before it takes an answer,
0.7 seconds when it arrives and 1.5 when it takes another one's place, dimmed while it does, and a tap in that
time starts the wait again. Read it, tap once, and it goes through. It is the same in the list of requests, in
a chat and in what the assistant asks a yes for, on a phone and on a computer. A ghost's cards wait too, the call
it was stopped at and the question it asks you, and theirs starts again when the chat moves them: a new line
could push Allow once under a finger that was coming down on something else. Scrolling the chat yourself starts
no wait. The other sheets that open by themselves wait too: a new passkey, where one stray "That was me" cleared
the warning on every device; a session that needs a secret, where a tap anywhere beside the sheet told it no; and
a ghost a teammate shares.

**One yes answers one request, and never the next.** When a session asked for two things in a row, your Yes to the
first could also say yes to the second, which nobody had read. Behind the number of your answer went an Enter,
and Claude and codex take the number by itself, so the Enter landed in whatever came up next: with codex every
time, with Claude when the computer was busy. In the same way, asking to see the script of a workflow started the
workflow. The number now goes alone. An Enter follows only where the same request is still on the screen with your
answer picked. And when the same request is still there after your answer, the app says it cannot tell whether
Claude took it, where before it said nothing. `fleet-answer` then ends with 6.

**A message you send or schedule never answers a question.** A message ends with an Enter. If a codex or opencode
session was asking for something at that moment, the Enter said yes to it: a `continue` scheduled hours before
could run a command nobody had read. A scheduled message now waits until you have answered, on every agent. Its
card goes on showing it, so you can still cancel it, and the same words scheduled five times go in once. A message
sent to codex goes to its queue, and one to opencode, agy or cursor is refused with what they ask.

**The chat shows what you write to a session while it works, and what it says on the way.** Neither reached the phone
or the browser, though the terminal showed both. A message sent in the middle of a turn waits at the end of the chat
until the session reads it, however long the step it is on, and then stands where it was read, as in the terminal: it
no longer disappears, shows twice or changes places. The short notes Claude writes between two steps are in the chat
too. Its private reasoning is not: only what is marked as written for you is shown. Your own long messages no longer
come back between two `pasted_content` tags. Scrolling up a long conversation goes on past where it used to say the
conversation began, and no longer leaves out one of two messages from the same second. And a chat over a very long
conversation opens faster: a read of one of 1.8 GB took 1.4 seconds and takes 0.2.

What you say to a session mid-turn now counts in three other places that read only what starts a turn. A ghost learns
from a correction you make while it works, and from the words you write after a paste. `fleet-ledger sweep` finds an
open item you answered that way. And a session that changes agent takes those messages over with it.

**The chat works on Debian 12, and in a person's space on a server.** Both have jq 1.6, which refused the program
that reads a conversation, so no chat showed a single message there, and a corner of the page said "did not return
JSON". `fleet-adopt` no longer takes an open conversation for a closed one there, which would have opened a second
copy of it. And a Linux without `lsof` and `ss`, as a slim Debian is, now shows what a session left listening, finds
the phone's server when it runs, and does not call a turn finished while a job it started still runs. On the grid, ^N
says why nothing opened when the machine has no editor.

**A session that hit its limit gets the message you scheduled, and no `continue` on top.** A session stopped on its
usage limit is sent `continue` once the limit resets, unless you scheduled a message for it. That exception never
worked for a message scheduled from the grid, so the session got both.

**A `continue` sent after a weekly limit arrives.** At a limit that resets more than a day later, Claude Code opens
a menu and leaves it up past the reset. A message typed there chose "Stop and wait" and was lost, whether you had
scheduled it, sent it, or left it to the fleet's own `continue`. The menu is now closed first, with the key that
decides nothing. It never picks an upgrade or extra usage for you.

**An agent could approve another session's request in a narrow window.** Only you may approve what another session
wants to do. But in a window of about 30 columns a command, a file change or a web page to read was not recognised as
a request, and a file with a long path was not in wider ones either: another agent's `1` said yes for you, and the
question was missing from your list of requests. It is now read whole, however many lines it takes.

**Three more of Claude's questions wait for you, and not for another agent.** "Run a dynamic workflow?", which can
start many agents at once, was not recognised as a request, so another agent could say yes for you and the app did not
show it. Entering plan mode was not either, and leaving it only in a wide window. All three are now in your list of
requests, and only you can say yes.

**An agent cannot change what another session may do without asking.** `fleet-answer` sent Shift+Tab, which moves a
session to its next permission mode, and ctrl+x, which starts the keys that allow what its sandbox has just stopped.
Both are refused from an agent now, also with "agents can approve tool calls" on. You still can. And a message one
session sends another carries words only: any control key hidden in its text is taken out first.

**A sheet that opens by itself is not closed before you read it.** Tapping while a new passkey's notice slid up
closed it, and it stayed away until the app was opened again; the first offer to sign in to Claude went the same
way and never came back. A tap beside either, on its cross or on Later now waits as an answer does. Esc still
closes at once, and so does the first tap on a sheet you opened yourself.

**A request shows the command, and nothing else, as the command.** The box also held Claude's description, its tip
about auto mode and the technical words around a rule that asked: "Hook PreToolUse:Bash requires confirmation for this
command". Now the box is what would run. Why you are asked stands above it: "This spends money. Notes is a ghost, so
you are asked every time.", or a rule in your own Claude settings, quoted. And the title says what will happen, in your
language: "Run a command", "Change a file", "Use a connected app", where it was "Bash command" or "Tool use". A line or
a title ghostfleet does not know stays as Claude wrote it, and so does everything a command draws to look like one.
The answers to Claude's plans and to its workflows of many agents are in your language too, and each says what follows
from it. Yes to a workflow is saved by Claude, so that in auto mode it is not asked again: the card says that as well.
A yes that is about one folder, one site or one kind of command names it, on a line of its own. "Don't ask again for
this kind of action" did not say which kind, and another left out that it covers a folder outside the project too.
And the yes that lets Claude change files unasked says that it lets it delete them as well.

**Claude's question about auto mode says what you are agreeing to.** Its Yes reads "let Claude decide by itself in every
new session from now on", and that it is written into your Claude settings. A ghost that waits at that question says so
now, where it said it was not ready and to try again.

**Saying no is not an error.** A session you told no, or stopped halfway, said "Interrupted" in red. It is
"Unfinished" now, in grey, and goes on when you write to it.

**One session can think harder than the others.** Claude Code has one thinking level for all your sessions, and
`/effort high` typed in one changed it for every one of them. Now `fleet-spawn --effort high` starts just that worker on
high, and it is still on high after a sleep, a restart or a rename. A lead can ask for it too. `fleet-project set
<project> effort <level>` sets the level for a project's sessions and `master-effort` the one for its master, so a master
no longer drops to the calm level when it restarts; `fleet-project set --profile <profile> master-effort <level>` does it
for all masters of a profile at once. The levels are low, medium, high and xhigh, and `default` takes one back. Set none
and everything starts as before. Your Claude settings are not changed by any of this.

**One lost read no longer says your computer isn't answering.** A phone taken out of a pocket has dead connections, so
its first question often failed and the next one, a second later, worked. The red bar called the computer asleep, off or
offline in between. Now the app asks again at once when you come back, without waiting for what was still out, and the
bar comes only after six seconds with no answer. When it is the phone that has no network, it says that instead, at
once: "This device has no connection." Nothing you sent is ever sent twice by this.

**A Yes that does more says so.** Claude's newer permission question has four answers, and the app showed two of
them as the same "Yes". One was yes to this command. The other also let Claude stop asking for the rest of the
session. It now reads "Yes, and let Claude decide by itself from now on in this chat". A yes or a no the app does
not know is shown as Claude wrote it, and two answers of one question never read the same.

**`fleet-review` records a review when you call it by its name.** `fleet-review round`, `pass`, `stuck` and `status`
worked only when called by the full path of the file. Called the way everybody calls it, it said that it could not read
the pull request from GitHub and recorded nothing, so a project with its review gate on could not get a review on
record. It records now. And when a file of the install is missing it names that file and stops, where it blamed GitHub.

**A request under another sheet no longer takes your answer.** When a session asked for a secret over a permission
request, a second tap on Decline or Save landed on the Yes underneath, and so did the key 1 while the request was
out of sight: a command was approved that nobody could see. Now a covered request takes nothing, and once the
sheet over it goes, however it goes, it waits 1.5 seconds like one that has just come up.

**Reviewed pull requests can wait in a line and go in together.** Until now an agent named the pull requests of a
batch and typed every step of it, and each step and each wait read its whole conversation again. Turn on `merge-line`
for a project (`fleet-project set <name> merge-line on`, or the settings page) and `fleet-batch add <pr>` puts a pull
request in the line of its base branch. `fleet-batch tick` makes the line's next move: it starts a batch when four wait
or the oldest has waited 30 minutes, merges what came out green, and sends back by name the one that is red, with the
failed checks and the link to the run, while the others go in the next batch. Two that fail only together both come
back. A hold or a missing review stops that one pull request and not the others, and one from a fork always waits for
you. `fleet-batch line` says what waits and why. The line works in a clone of its own, never in your checkout. It is off
by default, and nothing calls `tick` by itself yet.

**Nor does one under the menu, the assistant or the list of tasks.** On a phone those three are drawn over the
page, and a permission request can come up under them: the tap that shut the menu and one more on the same spot
said yes to it, and so did the key 1. Now it takes nothing until the panel goes, and then waits 1.5 seconds. It
no longer takes the keyboard from the box you are typing in either: it takes it once it is on top. A question such
as "Stop the session" that another sheet comes up over takes neither `y` nor a tap until that goes and 1.5 seconds
more; one you have just opened still takes both at once. `a` and `r` answer a review only when no panel hides it,
and Esc closes the one on top and leaves the one under it for you to read.

**The Requests page waits for a tap that is meant, too.** One tap on an option there answers for good, and the
next card moved up into its place with its options live after 0.4 seconds. Now a card that comes up waits 0.7
seconds and one that moved 1.5, dimmed while it does, and so do the options in the Explain sheet, again when the
explanation arrives over them.

**A question put to you stays until you answer it.** "May I reboot the server?" could leave your list though nobody had
answered: it was enough that the session spoke of that work again in other words, that another agent sent a go-ahead
about something else, or that you mentioned it in passing. Now it goes when you answer it, or when the session closes it
by hand and says why, and the work that waits for it stays open with it. Work is not marked done either while the reason
says your answer or approval is still missing. `fleet-ledger clear` and `/ledger clear` leave such work open too, and say
how many they closed and which they left. Nothing goes for its age, and a question keeps its place when its session
goes on under another profile. And in the list of `fleet-ledger` and on the phone a question number is now on one item
only, the one that number answers in the chat: with the questions of two turns open, several said "#1".

**Nobody but you answers Claude's "Make auto mode your default permission mode?".** Claude Code can ask that when
a session starts, if your own settings name another mode. Yes is already highlighted, and it changes your settings
for every session from then on. A lead that sent `1` or Enter to that session said yes for you. And a session
started with a task lost it there: the task was typed into the question, which ignores it, and it was reported as
sent. Now no command types into it, an agent's answer is refused, and the session shows as needing you. You answer
it in the session's chat in the app, or in its terminal. Its task waits three minutes for that, and if you have not
answered by then it is not sent and the inbox says so. It is the same for the other questions a session can start
on, such as whether you trust the folder.

**A new ghost that waits for your yes to Claude says that it waits.** Where Claude never worked without asking before
each step, it asks you for that first, and a new ghost stands on the question. The list said "Ready", nobody told you,
and if you took more than half a minute the ghost started without what you had asked of it. A message from a schedule
or another agent answered "No, exit" for you, and after that No the ghost was called crashed. Now it says that it is
waiting for you, you are told once, and it waits as long as you take: when you accept, it starts on what you asked.
Until then it says that it starts once you have answered, and not that it is on it. After "No, exit" it is stopped,
and says how to start it; started again, the question opens by itself again. Only you can answer that question.
Claude's own warning is there to read, whole, under what the app says about it: the card had only a link. That a Yes
makes you answer for what the ghost does is said in your language, and not only in Claude's English. On a Team
server the card also says what is around the ghost in your space, and what it still stops at to ask you. A ghost
that waits for this answer is in **Waiting on you** and in the Queue, and counted there: closed unanswered, the
question was only in that ghost's own chat.

**A request reaches a session once.** Tapping a project twice in the list of requests sent the request twice. And
when the answer to a send was lost, on a weak line say, the request, the message or the reply was marked as not
sent although the session had it, and trying again sent it a second time. Now it is looked for there first: found,
nothing is sent and it is marked as arrived, with what the session answered since; not found, it goes once. When
that look fails nothing is sent, and it says so. A request made, placed or ticked off while the list was being read
is no longer undone, and "clear" takes away only the answered ones you were looking at.
And a project clicked at the moment the page beside the list was changing did nothing; the click counts now.

**A send that never answers no longer holds up the ones after it.** On a line that died, a request typed to the
assistant could wait for ever, and every request after it waited behind it until the page was reloaded; an answer in
the Queue stayed off the list the same way. After three minutes it is now said that nobody knows whether it arrived.
Nothing is sent again by itself: you give the request its place again, or answer the item again, and it is looked
for there first.

**The assistant leaves the page alone unless you just asked for something.** It opened any session of the last
project that started to work, hours after your last request, in the middle of a sentence or from under a question
that waited for you. It does so now only in the quarter of an hour after a request, and never then. On a phone, a
session tapped in the assistant or in the requests opened behind them; they close now. And Voice mode in a chat,
with "until I tap I'm done" chosen, waited three minutes for a button it does not have: a pause of 4.5 seconds ends
the turn there.

**A note on a review is kept, marked or not.** A note typed before Approve, Reject or a step's mark showed "Saved"
and was gone at the next visit. It is kept now, on a computer connected to this one too once both are updated, and
the review still counts as not reviewed until you mark it. `fleet-shots --check` prints the note beside "not
reviewed", so whoever waits for the review reads it. And when the other computer is not updated yet and drops the
note, the page says it was not kept, and why, where it said "Saved".

**The list of reviews says where each one stands in your language.** "approved", "2 unreviewed" and "1 flagged" were
the computer's own labels, in English on a Spanish phone too. They read "aprobado", "2 sin revisar" and "1 con
alerta" there now, also for a review on a connected computer that is not updated yet.

**A file that did not reach the computer is not lost without a word.** A message whose attached file had failed to
upload came back after a reload with no note about it, and Send sent the words "[Image 1]". It is told now, like any
file a reload loses. And a file you attach again stays where you put it when you leave the chat and come back; it
went to the end.

**The live map tells only what happened.** When a paired computer stopped answering, each of its sessions was told
as closed, in red, and as opened when it came back. Now nothing is said until it is known. The ghost ship stands at
a project that is on the map, under its name: it used to stay over nothing once a project's last session closed.

**A page that could not be read says why, in words.** Activity, the paired machines in Settings, Automations,
Ghosts, a project's page, the Queue, held items, reviews, Status and Search printed what was thrown, such as
"Failed to fetch". Each now says what it could not read and why, with a Try again button, and so do Stacks.

**Settings no longer moves under your finger.** Saved secrets, Connected apps, Notifications and Paired machines
each read for themselves, and each answer pushed everything under it down, so a press could land on another control.
Now what is under a panel still being read appears once it has answered. After three seconds the page stops waiting:
that panel keeps one line, which says how much there is when the answer comes, with a Show button.

**Stacks says why it could not read a project, in words.** It printed "Failed to fetch" or an address with "HTTP
400". And a request in a stack has the same head as in a chat: it was half as high again.

**A person's space on a server has a browser of its own, and walls that match.** In a Team install each person's
ghosts can now open pages, in a Chrome that comes with the space, with its own sandbox on. Every space runs in
gVisor, so what a ghost runs never meets the server's own kernel; a server without it refuses to start one. From
the shared address nobody can send mail, scan or flood, and one person's upload is slowed instead of stopping the
rest. Each person has a share of the disk: when it is nearly full the app says so, new ghosts, check-ins and
routines wait, and your messages still go through, so you can ask a ghost to delete something. A program that eats
all the memory is ended by itself and your ghosts go on; if it was a page, the ghost knows why it closed. A space
that hangs is started again by itself, about 17 minutes after it began, and holds up nobody else's. On the
server: `host/gvisor.sh install`, then `host/disk.sh setup 40G`, before the next upgrade of the provisioner
(docs/ghosts-team.md). Where the machine has other work too, `host/disk.sh speed` holds the spaces to a part of the
disk's speed; the first minute after a restart is slow then, up to 73 seconds for a page. When the memory of the whole
machine runs out, a space is ended and not the relay or the pages. What a space prints is kept nowhere any more, so
`docker logs` of one says nothing.

**A person whose space does not answer can restart it.** The server ends a space that hangs by itself, but it takes its
time, because one that is only busy is silent too. Until now somebody who opened the page meanwhile read "Setting up your
space…" and nothing else. Now it says **Your space is not answering**, with **Restart my space** under it. It asks once
before: what the ghosts are doing right now is cut, and the ghosts, the conversations and the files stay. Each person can
do it once in ten minutes, for their own space and no other, and it is in the activity log. The phone app has the same
call (`POST /api/app/restart`); its button comes with a later version of the app.

**On a Team server with spaces, people can come in with a code you say aloud.** Until now each person needed a link
made for them by name. In Administration → Users, **Make a code** gives ten letters like `GP7CX-WRD4R`: you say how
many people it lets in and for how long, and Share sends it with a link that already carries it. Whoever opens the
page signed out now sees two ways in, a passkey or **I have a code**. They read what they need before they start (a
paid Claude plan of their own), give a name, make a passkey and land in their own space. The list says who came in with
each code, and **Turn off** ends it. `GFW_MAX_PEOPLE` says how many people the server holds; when it is full a good
code is not used up. It is on the console too: `make-code`, `codes`, `code-off`.

**A Team server can be for people, and not for a company.** `npx ghostfleet-cli install --hosted` is for a server
you run for others. People come in only with a code you give, there is no Invite, and nothing on it speaks of a
company or shows one person to another. Each deletes their own account and everything in their space from Settings,
or on the page `/delete`. With `--relay-domain` the relay gets a name of its own on the same machine, and with
`--old-domain` the computers that joined at the name before go on working. An address you gave the relay by hand in
`relay.env` is never changed without a word: the install stops and says how to keep it. Docker starts no space there before the
firewall is up, not at a restart of the machine either, and the system's log keeps 30 days.

**Connect Claude works in a new space.** The phone waited 45 seconds and said that Claude had opened, but not on its
sign-in, every time. A space runs Claude with its telemetry switched off, and Claude then writes "Not logged in" above
its input box and not below it, where nobody looked. It is read in both places now. If you set `DISABLE_TELEMETRY` on
your own computer you had the same fault, and a sleeping session woken there without an account was reported awake.

**A space that has died on a Team server says so.** When the sandbox around one person's space dies, Docker goes on
calling it running, and the person's page said "Setting up your space" for ever. It now says that their ghosts are
stopped by a failure on the server, and goes on by itself when they are back. Administration shows the space as
Down with the line that ends it. An account deleted in the meantime is not said to be deleted. And an account closed
while its space could not be stopped used to leave that space running behind a closed door, its phone still
connected: the server now tries again every minute until it is stopped.

**Somebody with no computer can sign up in the phone app.** On such a server the app takes the code and a name, the
server makes the space, and the phone pairs with it over the relay as it does with a computer. Whoever loses their
phone gets a code for a new one from you, and the old one is out once the new one is in. A ghost's own browser is
turned on from the app too, since it takes a passkey the space knows; the page says so where the switch is.

**An upgrade of a Team server no longer takes its firewall down for a moment.** It was removed and loaded again with
everybody's space running, and at a restart of the machine Docker started the spaces before it was there. Now it is
replaced in one step, and loaded before Docker.

**Administration says which way to close somebody's space.** Deactivate keeps what is in it for 30 days and can be
undone; Delete now keeps nothing and is only for who asked for it. Each says so beside its button. On a phone, the
page no longer gets wider than the screen once somebody is deactivated.

**The Team app's terminal opens again.** Opening a project's terminal or editor tab there answered "Could not
attach the terminal. Open again.", every time, and opening again did not help. It was not in a release: only a
server run from the repository had it.

**The keys of a review work however you opened it.** `a`, `r` and `q` answered in halves: opened from the list, `q`
did nothing; opened by its address or loaded again, `a` and `r` did nothing. The same was true of `/` and `q` in
Search. And a letter typed with a panel open over a chat no longer goes into the message under it. Esc is heard from
the moment a sheet, a picture or a list is there: before, one pressed that early was lost, or closed the sheet a list
was open in.

**The first offer to sign in to Claude is not used up before you see it.** The device was marked as offered just
before the sheet opened, so an app closed in that moment never offered it again.

**A right sign-in code is no longer called wrong on a busy server.** You pasted it, Claude signed in, and Connect
Claude said that Claude did not accept the code. The program that ran the sign-in had missed that it was over. It is
now told to look again. When nobody can say how it ended, the page says that Claude did not finish signing in.

**A sign-in code Claude does not accept is said at once, and Try again works.** Connect Claude answered "code
sent" to any code, so after a wrong or expired one you waited half a minute, and Try again then waited three
quarters more and failed: Claude was on a screen that asks for Enter, which nobody knew. Now it says within
about a second that the code didn't work, and Try again brings a new page to sign in on.

**When your sign-in to Claude runs out, the app says so, and Sign in again is one tap.** Claude goes on saying it is
signed in until something uses a sign-in that ran out, and a ghost then answered your message with a line about
`/login` and nothing else: no notification, no card, and the app called Claude connected. Now the ghost says that your
sign-in ran out, you are told once, and Sign in again opens the same three steps, with your passkey. The sign-in you
had is left alone until the new one is accepted, so stopping halfway or a wrong code changes nothing. Afterwards the
ghosts that were waiting start again by themselves on the same conversation. The message that got no answer is not
sent twice for you: send it once more. Sign in again is also there when Claude is signed in, for another account.

**A computer that is slow to answer is no longer taken for a page of demo data.** The first thing the app asks is
whether there is a Ghostfleet behind its page, and it gave up on that after four seconds, or as soon as the connection
failed. A computer that was waking up, or a phone with no network for a moment, then showed the demo's door, to
somebody who was signed in too, and nothing asked again. Now only an answer decides. After a few seconds the app says
that the computer isn't answering, with Try again, and goes on by itself when it does: your sign-in is kept, and no
face is asked for meanwhile. On the computer itself, a slow start no longer ends in a request for a passkey, and
neither does pointing the app at another address in Settings. The page a connected app signs in on waits the same way.
The demo on a plain file server opens at once, as before.

**A page you had just signed in to no longer opens on the lock.** A page may be open without a sign-in, as on the
computer itself. When the computer then came to want one, and you signed in and went on to the next page, a last
question of the old page could be refused a moment later. It locked itself, and threw away the sign-in the new page had
started with. Locking the app yourself still forgets it.

**A computer that does not answer no longer leaves the app an empty page.** Before it opens, the app asks whether your
sign-in is still good and which app you use, Ghostfleet or Ghosts. Until each was answered there was a grey line or
nothing at all, for as long as it took. After five seconds without the first it now says that your computer isn't
answering, with a Try again button, and opens by itself when the answer comes. You stay signed in meanwhile. Without the
second it opens all the same, on what this device showed last.

**The app opens in Ghosts, and asks nothing first.** A card used to ask how you wanted to use it before you had seen
either. Now it opens on your ghosts, and if you have projects, **Your projects and their work** at the foot of the menu
takes you to everything with one press. When one of your sessions waits for your OK, its notification opens the request
right over your ghosts, and that row shows how many wait. On a phone, what a notification opens is no longer left under
the menu when that was open. A link into a project says where it leads and lets you go there or stay. Settings → View goes
back and forth. If you had chosen already, nothing changes for you; if you never had, this is what you will see on your
next visit, on every device, until you switch.

**Connect a phone says to scan the QR in the app, if the phone has it.** It said to use the phone's camera, which
opens the web page, and that page used the code: the app was left without one. The QR for use from anywhere still
names the camera, since the app does not read that one yet.

**The colour you pick for a new ghost stays lit.** In its introduction the one you chose was dimmed as much as the
ones you did not, so the row no longer said which it was.

**A ghost that wants to send an email says "Send an email with Gmail".** The box read the app's own name for it aloud,
"Use Gmail: send email", which in Spanish was half in English, and a mail command came as "Run mail". Now both say it
as you would, on the web, in a notification and to the ghost. What only reads, lists or drafts mail does not say that it
sends, and what it cannot tell keeps the words it had. What is asked about, and what your answer allows, is the same.

**A ghost's press on a page that never stops loading no longer hangs.** On a page whose ads come and go all the
time, one click could take up to 49 seconds on a slow computer, and nothing said why. A press now takes 18
seconds at most, and 40 when the page is going to another one or your computer is slow to say whether it may.
Nothing it sends goes out sooner or unasked for that: what a press sends is watched for just as long, and if your
answer to it does not come in time it is stopped. When a ghost could not see what a press did, it says that it
does not know, where it could say that nothing had changed.

**A ghost no longer says a press went well when what it sent was stopped.** With your answer not there in time, a
ghost could be told that its click had worked and nothing had changed, though the message or order it sent had just
been stopped, and could tell you the same. Nothing went out. A press now waits, a second at most, for the browser to
confirm the stop, and says it as an error. If the browser does not confirm it, the ghost says that it does not know
whether it went out, and the ghost's record says so too. The same when the ghost closes its browser, or you take it.

**What a ghost's press sends is asked about on a busy page too.** A page busy for more than a second when the
press reached it could send an order after nobody was watching for it any more, and it went without your yes. It
is watched for now until the page has taken the press, however long that takes. If that is more than 10 seconds,
the ghost says that it does not know what the press did, and nothing the press sends after that goes out. If
another page comes in its place meanwhile, such as one that says it is taking you to the payment, that one is
watched in the same way.

**So is what it sends a few seconds later.** A page that says "sending in 3 seconds", one that works on it in
the background, or a next page that sends by itself a little after it has come: each went without your yes,
since the press had been answered by then. A press is as quick as before, and is now watched for ten seconds:
what comes of it in that time waits for you as it would have at once, and the ghost is told with its next
answer. What you had allowed goes without a second question, and what the page was already sending by itself, to
keep you signed in say, is left alone. The first of something new on a page may cost you one question more. What
can still go unasked is listed in [the browser's limits](docs/ghosts/browser.md). And a ghost no longer says
that nothing on the page changed when the page had gone somewhere else.

**And what a window sends as it closes.** A pop-up that sent something and closed itself got it out without your
yes, and so did a part of a page that was taken away as it sent, or a window closed by the page that opened it.
Now it waits for you like the rest, and the question still names the button, the site and where it was going,
though the window has gone. Say yes and it goes, once; say no and it never left. Signing in through a window that
closes itself works as before, with no question more.

**A page that contacts its site every second no longer blocks your ghost.** On such a page every press took ten
seconds, asked you about a message the page sends by itself to stay signed in, and stopped it. Now that message
goes, nobody is asked, and the press takes the second it takes anywhere. Only one that is exactly what the page
had been sending before the ghost touched it: one letter of difference and it is asked about as before, and so is
anything about money, deleting, a message to someone, a password or a card, the same or not. A page that puts the
time in each of its messages is still slow, and still asks.

**A ghost that uses your computer does it in fewer turns.** It can now fill the fields of a window, press the
button and read what came in one call, up to 8 steps, where each was a turn of its own; and after a press it
waits for the window to settle before it reads it, at most 4 seconds. Nothing about what waits for you
changed: every step is checked when its turn comes as it would be alone, the first that is held, refused or
not plainly done stops the rest, and what did not run never runs by itself, after your yes either. A ghost
that is running gets it the next time it starts. The Mac's screen helper is the same, so your two switches
stay as they are. See [Use the screen](docs/ghosts.md#use-the-screen).

**A session at its 5-hour limit says so again.** Claude Code 2.1.354 calls it "your 5-hour limit" where it used to
say "your session limit", and its card went on saying ready, with nothing to tell it from a session waiting for
work. The card shows the limit and the time it resets, and with several Claude accounts the one that ran out is
marked with the limit it hit. The old wording is still read.

**A Status page says which project needs you.** One row per project, in the order they need you: waiting on
you, red, working, a PR open, only old questions, up to date. Each says what to look at first, how many
sessions are working, the PRs merged in eight weeks and how long they take, the open ones with their CI, and
the last deploy. Tap one to open it. Above them: how many wait on you, what is open and red, and what is left
of your Claude limits. PRs and CI come from GitHub through the `gh` already signed in on that computer, at
most every five minutes a repo however many people look, and nothing is set up for it. What could not be
measured says so instead of showing a 0, and so does a paired computer that is off or on an older version.
*Where it comes from* lists the source of each number and how old it is.

**A ghost never looks inside your password manager.** With Use the screen on, a password manager's window was
like any other: a ghost could read it, take a picture of it and press in it. Now every screen tool refuses
one, before anything in it is read, and no Always or switch opens it: 1Password, Bitwarden, LastPass,
Dashlane, the KeePass family, Proton Pass, NordPass, Enpass, Keeper, Apple Passwords, Keychain Access and
the system's own password prompts, their web vaults and the browser's own password page. The ghost is told
why and asks you to do that step. What this does not cover, such as an extension's pop-up over an ordinary
page, is listed in [A password manager is never looked into](docs/ghosts.md#a-password-manager-is-never-looked-into).

**A button that spends money waits for you on the screen too.** Send and Delete did, and a button called only
Pay, Pagar or Buy did not. Now those wait, with Pay now, Place order, Checkout, Comprar and the like, as they
already did in a ghost's own browser. Payment history, Payee or a Buyers tab do not.

**What pays always waits for you, also with Skip permissions on.** With that switch on, a ghost pressed Pay on
the screen without asking, as it does Send. Now a button that pays is held every time, in an app, in your own
browser and in the ghost's, and with nobody there to answer it stays held. The same for a request or an app's tool
that spends money, which Use this computer let run. The answer is Allow once or Don't: there is no Always for it
any more, and one you gave before no longer counts, since an Always for Pay in your browser was Pay on every site.
Your own word about money still stands: with Spends money off for a ghost, what it does in its own browser, its
requests and its apps' tools are not held for paying, only for whatever else they do. A button on the screen is.
Skip permissions still covers sending, deleting and what can't be checked first. A ghost with either switch on
restarts once after the update, on the same chat, to learn it.

**Jarvis is back, smaller, and off until you turn it on for one profile.** It says how your projects
are and passes your words to the right project's lead, and that is all it can do. It has no terminal
and edits no files; it cannot merge, stop, approve, answer a permission, start a worker or change a
setting, and it cannot reach a project on another profile, here or on a paired computer. These are
refused in code, not only in its instructions. It reads a project's open requests and decisions before
writing to it, asks you when your request clashes with one, and never carries your yes: you answer in the
project that asked. Only a session on its profile that is blocked on you wakes it, and it starts fresh
after an hour of quiet. **If you had Jarvis on, it is off after this update.** Turn it on with
`fleet-jarvis enable --profile <profile>`; it gets a new home with empty logs, and the old one is left as
it was. The installer no longer asks about it. See [Jarvis](docs/jarvis.md).

**Jarvis says so when it cannot confirm that a message reached a project.** It told you your words were
passed on also when they had only been handed over and nothing showed that the project's lead had read them,
so a request could sit unread with nobody looking. Now it tells you that it could not confirm it and to look
at that lead, and it does not send the words twice. The same goes for a project on a paired computer, once
that computer has this version too.

**With worker notifications off, a worker that has workers of its own is quiet too.** A phone with
*Notify me about workers too* off, and a desktop with `popup-workers-off`, still heard any worker that had
started a helper, on every turn it ended: up to 35 pushes in an hour on one busy computer. Now only a
project's master and your ghosts reach that phone with an answer or a need, and only a master pops up on
that desktop. See [Notifications](docs/OPERATIONS.md#notifications).

**...and a worker's permission dialog goes to its lead first.** With *Notify me about workers too* off, that
phone is no longer sent a worker's permission dialog its lead was woken for: the lead tells you if it is
yours to answer. It is still sent whenever the lead was not told, because waking leads is off (as it is on a
new install), the lead is not running, or the wake did not get through within half a minute. The dialog is on
the phone's list of dialogs either way, and a master's or a ghost's is sent as before.

**Notifications can go to a native app too, straight from your computer.** `fleet-serve` could only notify
the web app. With a key from your own Apple Developer account it now sends to a native iPhone app through
Apple, with no server in between, by the same rules for when to stay quiet. Apple can read these alerts, so
they say "A session needs you", in the phone's language when the app has it, and name nothing until you turn
the details on. A phone with both the app and the web app on your tailnet is told once. `fleet-serve push apns`
sets it up and says what is missing. See
[Pushing to a native app](docs/OPERATIONS.md#pushing-to-a-native-app).

**In a native app, what a ghost asks you is a notification of its own.** An act a ghost was stopped at, or a
question it asked, no longer shares one line with everything else, so the app can put the buttons that answer
it there. Up to three stand side by side; the rest share one, which rings at most every ten minutes. Ghosts on
a paired computer ring too, and what they ask never leaves that computer. The web app's notifications are as
they were. See [docs/mobile.md](docs/mobile.md#to-a-native-app-through-apple).

**Your phone rings for the sessions of a paired computer too.** It is subscribed on one of them, and until now
a session, a lead or a permission dialog that waited on the other one rang nowhere. Now they ring by the same
rules, in the web app and in a native one, and a tap opens the session where it runs. Only names and "it waits"
cross, never what is asked, and nothing of a project you keep from paired computers. A phone subscribed on both
is told once when they can tell it is one phone. Both computers need this version. A project's "keep from paired
computers" setting that cannot be read now counts as set. See
[docs/mobile.md](docs/mobile.md#for-the-sessions-of-a-paired-machine).

**A restart no longer loses a notification, or repeats one.** Whatever began to wait for you while `fleet-serve`
was being updated, or the computer was off, never rang, and what was being held because you sat at the keyboard
was forgotten. A sign-in, a secret or a crashed ghost you had been told about rang again at every start. Now a
small file remembers what you were told: after a gap you get one notification for all that began meanwhile, and
none for the rest. The same goes for a paired computer that was away and a laptop that slept. After more than
ten minutes only what still waits rings, not answers. See
[docs/mobile.md](docs/mobile.md#what-began-while-nobody-looked).

**A ghost filling in a form on your Mac no longer asks for your keyboard at the first no.** A field that
answered once that its text could not be set was enough for the box asking for your mouse and keyboard, even
when the same field took text in the background at another moment. Now the ghost looks at it again for about
two seconds first, and asks only if it still cannot be set. It never sends a text twice: it looks again only
when nothing was sent. If the page replaces the field meanwhile, it goes on only when there is exactly one
like it, after the same check as any press. Nothing changes on Windows, and the screen helper is the same, so
your Mac's two switches stay as they are. See [On a Mac](docs/ghosts.md#on-a-mac).

**A computer that is busy is no longer shown as gone.** With two computers paired, one that was slow to
answer a single read was marked as not answering for ten seconds, and one under load went red and came back
about once a minute while it was working all the time. Now one slow answer is followed at once by a small
question, and only a computer that answers neither is shown as gone: some four seconds later than before,
and at once when it refuses the connection. A slow one keeps its projects and ghosts on the screen from its
last good answer. And fleet-serve no longer stops when its own computer is overloaded: a fleet-digest that
ran out of time ended it, and so could an update check or a web terminal there was no memory to start.

**Installing no longer leaves the shared MCP server stopped.** On a Mac, an update could leave every session's
fleet tools failing to connect until something happened to start the server again, and said nothing. The service
now keeps the same file whichever session installs it, so an install that changes nothing restarts nothing; a
restart waits for the old server to go and tries again if refused; and if it still does not answer, the install
says so in one line with the command that starts it. The Telegram service gets the same two fixes.

**Two messages sent at the same moment can no longer swap.** Two sends to two sessions of one project,
or a send and a scheduled message, could cross: one session got the other's message and the other got
none. Now each message travels on its own, and its text is not left behind in tmux when a send fails or
is stopped halfway.

**A message tmux refuses is reported as not delivered.** `fleet-send` could say a message was delivered
when tmux had refused it, as it does with any message over 16 KB. It pressed Enter anyway, and a queued
message was dropped from the queue as sent. Now it says "not delivered", exits 1 and presses nothing, and a
queued one is set aside where `fleet-inbox` lists it. A scheduled message that is refused is filed as failed
in its lead's inbox instead of vanishing.

**A ghost goes on by itself once you have done your step on a page.** A ghost that reached something only
you can do, such as terms to accept or a sign-in, told you what to do and to write "done" when you had.
If you did the step and wrote nothing, it sat there. Now it watches that page, in your own browser or in
its own, and carries on when the page moves to its next step. You can still write to it, and that ends the
watch. Ticking a box, scrolling or covering the window does not set it off. No model runs while it waits,
and it waits up to 30 minutes. Its waking is never taken as a yes from you to anything. On a Mac or
Windows for your own windows, and everywhere for a ghost's own browser. A ghost can also take back a
question it no longer needs, and one you answered in the chat instead of in its box no longer stops it
asking the next. Each ghost restarts once, when idle, to learn this, and keeps its chat. See
[A step that is the owner's](docs/ghosts.md#a-step-that-is-the-owners).

**A session you already have open can be a ghost.** New ghost now has From a session: pick the project, give it a
name and a color, and its own session is on the Ghosts screen with the conversation it already had. Nothing is copied,
restarted or written in its project, and it stays the lead it was. One press in its Edit turns it back. It keeps
the permissions it had, so Ask me first does not cover it, but a purchase or a payment that can be read asks you
every time. Only sessions of the ghosts' own profile that run Claude Code are offered. It is on your other computer's
Ghosts screen too, when its project is shared with that one and both are updated: you can talk to it from there, and
change it or answer what Claude asks before a payment on the computer it runs on. Other ghosts cannot ask it anything
yet. See [A session as a ghost](docs/ghosts.md#a-session-as-a-ghost).

**A ghost learns from your corrections by itself.** You write "no, in Spanish, and shorter", and from the next day
it answers so, in a new conversation too. Once a day, and only for a ghost you wrote to, a small Claude reads what
you wrote to it and keeps a clear correction as one plain sentence. You get one short summary in its chat, with Keep
and Undo on each, a notification, and a line on Telegram where you have it. The notification comes to a phone that
is subscribed only on your other computer too, once both are updated. It reads only your own words, never a page, a
file or another agent's message, and it never learns a permission: what a ghost asks first is still only in its
settings.
Edit → Routines has the list and a switch. It is on, and starts from what you write after this update. See
[What it learns from your corrections](docs/ghosts.md#what-it-learns-from-your-corrections).

**Your Esc on a ghost's screen work holds until you say so.** One Esc takes your mouse back from a ghost
using the screen until your next message. Any message that woke the ghost used to count as yours: a
check-in, a routine, another ghost's request, a message from any other session. Now only what you write to
it does, or your answer to one of its boxes, and the pause also survives the ghost restarting. A routine
that needs the screen waits with it. A `fleet-send` you type in a terminal is yours; one a script runs
reaches the ghost as another agent's request.

**Send a file to your other computer and have it open there.** `fleet_send_file` could put a file on the
paired machine; now `open: true` (or `fleet-send-file … --open`) also opens it on that machine's screen,
behind the window you are using. Documents only, checked by the machine that opens them: a script or a
web page is delivered and not opened, whatever it is called, and so is an Office file with macros or
with an OLE object inside it. A deck or a report with charts opens. It opens on a Mac somebody is signed in
at. On Linux and Windows the file is delivered and the answer says why it was not opened. It needs the same
switch as the send, and both machines have to be updated. See
[The other machine](docs/ORCHESTRATION.md#the-other-machine--projectmachine).

**Name a file that is on your other computer, and the session gets it.** With two machines paired, "look
at ~/Downloads/quote.pdf" used to end in "there is no such file" when the file was on the other one. Now
it is copied over before the turn starts, up to 6 MB, and the session is told where the copy is and where
it came from. It works from the terminal and from the phone, in both directions, for a message you typed
yourself and never for one a worker, a lead or a schedule sent. The machine that has the file decides:
hidden files, keys, browser profiles and app folders are never handed over, and it does not say whether
one exists. It needs the switch that lets the other machine's sessions act here
(`fleet-serve pair --agents on`), and both machines have to be updated. See
[The other machine](docs/ORCHESTRATION.md#the-other-machine--projectmachine).

**A ghost can work a web page in your own Chrome or Brave without your mouse, on a Mac.** Asked to fill
in a site, it used to open a tab in the window you were using, ask for your keyboard to press Enter in
the address bar, and say it could not read the page. Now it opens the address in a window of its own,
in the browser profile you name once, and reads, fills and sends the page behind your windows. It sees
the names of your profiles and their account's domain, nothing else of them. A window being covered is
never a reason to ask for your mouse; a drop-down still is. A ghost with a browser of its own goes on
using that one, and yours only when you ask for it. **This one changes the screen helper**, so
after the update each Mac with Use the screen sets up Ghostfleet Screen again, and turns its two macOS
switches off and on, once.

**vite, which builds the phone's client, moves to 8.3.8.** That closes a critical advisory against its development
server (remote code execution when the server can be reached from the network). ghostfleet never starts that
server, so nobody was exposed. Updating the usual way leaves you nothing to do: the installer, and so
`ghostfleet update`, installs the new packages before it builds. Only a bare `cf-sync` in a clone built with npm
or an older pnpm stops, copies nothing and prints the command to run.

**Several reviewed PRs through one CI run.** `fleet-batch 11 12 13` says which of them can go together,
and `--go` tests them as one, on a throwaway branch and a draft PR, so a queue of small PRs no longer
costs a round each and two that only break together are found before they are merged. When it is green,
`fleet-batch step <id>` merges each at the head that was tested; when it is red, it re-runs the failed
jobs once, then splits until it can name the PR, or the two that clash. It merges nothing the merge
guard would refuse you: holds, the review gate and "workers can merge" all count. Where the branch
requires checks on each PR itself, a batch replaces them only with `--admin`, which you type; it goes
past a check that is still running or never ran, and never past one that failed on the PR itself. See
[Batched PRs](docs/ORCHESTRATION.md#batched-prs--several-reviewed-prs-through-one-ci-run).

**Desktop popups for the master only.** `touch ~/.config/ghostfleet/popup-workers-off` stops the popup a
worker raises when it finishes or needs something, a worker with workers of its own included; its lead's
inbox and wake work as before, and the master's own popups still reach you. Off unless you create the
file. See [Notifications](docs/OPERATIONS.md#notifications).

**On Linux, a running session's conversation is found, so its lead can be given a fresh start.**
`fleet-rotate <lead> --status` said "has no conversation to measure" about every lead that was running,
so none could be rotated; `fleet-restart` refused with "its live conversation could not be
established", and nothing ever slept. Check `hibernate.enabled` and `hibernate-leads.enabled` before
you update a Linux machine: one that was already on starts to take effect. On every platform, when a
conversation goes on as a copy inside its session ("Copy to <account> and continue", or `/branch`),
a crash now resumes the copy and not the conversation it left, and its age is the original's. Its
unfinished items come along as they were, and the session is asked once to check each and close the
ones already done. And a lead is offered a fresh start after two automatic compactions in a row
that each left it over 60% full, however new it is (#470).

**A ghost's own browser fills real forms.** It used to report how many characters it had sent, so a
masked date, an amount or a date picker that had taken nothing was "Typed 10 characters". Now it
reads the field back and says what it holds, types digits as real keys where a field takes only
keys, and sets the browser's own date fields. For a password or a code it says only whether the
field holds what was typed. A radio or a checkbox drawn on its label is pressed by that label, and
its state is said after. On a page with many frames, one that never answers no longer costs 30
seconds at every press. For a site you keep no sign-in for, the ghost asks you to sign in in its
browser, then goes on from the page you left, whether you press Hide or close the window; at a
captcha or an "access denied" it stops and asks you. What it asks you before doing is unchanged. A
ghost that exists already gets this at its next start.

**A ghost can go on without asking, asks for as much as it needs, and answers in your language.** Under
Use this computer, in a ghost's Edit sheet, there is a second switch: **Skip permissions**. Off, as it
starts, nothing changes. On, the ghost also sends, deletes and presses on the screen without asking,
and runs a script that cannot be read first. It still asks for your mouse and keyboard, the browsers'
sign-ins and your own rules, and passwords stay closed to it. Turning it on takes your passkey. Any
number of requests can now wait on you: a fourth used to be refused, and an old one nobody had
answered could disappear. And a ghost answers in the language of the last message you typed, where an
app whose language was only guessed could hold it to English. Each ghost restarts once after the
update to learn that, on the same chat, when its turn is over.

**Don't on your mouse and keyboard no longer stops the whole job.** A ghost that asked for them for one
step, and was told Don't, was also told not to try another way, so it dropped everything, even when you
had since written "try again". Now it leaves your mouse alone, does not ask for it again for that step,
and goes on in the background where its rules leave a way. If there is none it says so in one line.
Don't still stops every way of doing it when the step was to send, pay, delete or issue something, or is
under a rule of yours. What a ghost may do without asking is unchanged.

**One command retires every finished worker.** `fleet-clean --finished` lists the workers of your
fleet whose work is over, with what each one frees, and then the others with the reason each one
stays; `--go` retires the finished ones, one at a time. A worker is finished when its PR merged, or
was closed with every commit still on the remote, or all of its work is in the main branch, and
nothing in it is unsaved, running or waiting. It is never finished for being idle, and locking its
worktree keeps it. Its containers go with it. A volume goes only when it has no name or compose made
it for that folder alone: any other may be the data of a stack that is stopped, so it is left and
listed, with the command that removes it. The plain `fleet-clean` also keeps three it used to offer:
a worktree with a commit made after its PR merged that is only on this machine, one that a sleeping
session of any profile wakes in, and a locked one (#465).

**The disk filling up is said before it is full.** Under 10 GB free, one lead gets one row in its
inbox, the owner gets one push, and the Queue shows a card, once for the machine however many
projects and profiles are on it. It names up to five finished worktrees or their containers, with
sizes, and removes nothing. The limit is a number in `~/.config/ghostfleet/disk.warn-gb`, and `0`
turns it off. `fleet-spawn` now refuses a new worktree that would not fit, before it creates
anything; `--ignore-disk` starts it anyway. In the app, a session that could not be started says why
and keeps the form open, where it used to look started.

**What waits on you says what it is about.** An item in the Queue was the agent's one line and nothing
else ("Can I put the hold on acme-web and toolbox?"), and out of its conversation nobody could tell
what the hold was or what a yes would do. Now each one carries what work it comes from, what is being
decided and what each answer causes, under the question: on the card, whole in the Reply window, and in
`/ledger`. It comes from the judge call the turn already makes, or, without one, from the heading or
paragraph over the question and your own request, quoted. Items already open get the second as they are
read. `fleet-ledger add` takes it as `--context "<text>"`. An item nobody said anything about shows
nothing extra. A decision card's long explanation is now cut to six lines on the card and whole in the
Reply window.

**A ghost on a Mac keeps Use the screen after ghostfleet updates.** macOS judges the screen helper by
the program that began its chain, and an update restarts that program. From then on every ghost was
refused Accessibility and Screen Recording with both switches on, and sent its owner to turn on a
switch that was not off. The helper now starts as its own program whoever starts it, and that
does not touch your two switches. A ghost that is running when you
update keeps the old way until its session restarts: turn Use the screen off and on in its Edit
sheet. That sheet now also says when a switch is off on the Mac under a ghost that has the screen
on, or when macOS refused its helper though both are on.

**`/ledger` shows what waits on you, and nothing else.** It used to print the session's own work
first, eighteen rows of it above the three that needed an answer. Now it lists only yours, numbered,
each with the reply that answers it, and ends with one line: `18 more the session is working on:
/ledger all`. `/ledger all` is everything open, and `/ledger history` adds the closed ones, which is
what `all` printed before. "2" typed after the list answers its second row, where it used to be read
against the last turn's questions. A numbered list of new work typed under it ("1. fix the login
page") answers nothing: each line is recorded as a request and your rows stay open. A number on a row that has options but names none leaves it open,
and the session asks which. The band leads with your count and names `/ledger`. Tasks for a third
person and bare names out of a list no longer become questions to you. `fleet-ledger list` is
unchanged.

**A heavy job waits its turn, and a hung one is noticed.** `fleet-lease suite -- ./test/run.sh`
(also `dev`, `port` and `db`) admits a job only when a slot is free and the machine is under the
load and memory limits in `~/.config/ghostfleet/leases.conf`. Until then the job says what it is
waiting for and its place in line. The lease is a kernel lock, so it is freed however the job
exits, `kill -9` included. A leased job that prints nothing and uses no CPU for ten minutes is
reported in its lead's inbox as `HUNG`, and it is killed only under `--kill-on-hang`.

**Retiring a worktree stops what still runs for it.** A dev server or a compose stack used to
outlive the worktree that started it, with its lease and port still taken, or to keep the worktree
from ever being removed. `fleet-clean` and `fleet-stop --reclaim` now stop what the worktree's own
leases record, free those leases, and then remove it. A process that cannot be confirmed as the
recorded one is left, and so are its lease and the worktree. A dry run lists what would stop.

**A review PASS covers one commit, whether or not the review gate is on.** With the setting off,
the merge guard used to check nothing, so a pass recorded at one head still read as "reviewed"
after a push, and a PR merged on that stale verdict. Now a merge is refused whenever a pass is on
record for the PR and none is at its current head, and the refusal names the SHA the pass saw and
the current head. A PR nobody reviewed merges as before, and the guard asks GitHub nothing for it.
`fleet-review round|pass` also takes `--sha`, or a `HEAD <sha>` line from the reviewer, and refuses
a round for a head the PR has already left.

**`fleet-seq`: the next migration number, to exactly one worktree.** A project declares its
numbered sequences in `.ghostfleet/sequences` (`migration db/migrations/{n}_*.sql`,
`req-row docs/requirements.md:REQ-{n}`). `fleet-seq claim migration` then hands out the lowest
number above what the integration branch already uses that no other worktree holds. Two
concurrent claims never get the same number, and `fleet-clean` frees a worktree's numbers when the
worktree is removed.

What it changes for you:

- **A lead with the gate off may now be refused a merge.** That happens only when a pass on record
  names an older head. Review the new head, or merge the head that was reviewed.
- **Run `./install.sh` once** to put `fleet-seq` on your PATH.

**The memory reads what a row says, and an account is a boundary.** Who may read an event used to
be its project's setting alone. A plain fact from a private project now reaches every project of
the same profile unmarked. A line about the owner's own affairs (immigration, personal money,
health, identity documents, his job, keys) stays with the project that wrote it, at every setting.
Other projects are told only how many rows they are missing and whose lead to ask, and such a line
never crosses a pairing or reaches a model vendor. The reading is a word list in English and
Spanish, run at read time with no model call. The words that are about you go in
`~/.config/ghostfleet/sensitive.json`, which never leaves the machine. `fleet-know mark <id>
sensitive|plain` corrects one row. A new setting, `sealed`, keeps a project's or a profile's
memory to its own sessions. And nothing crosses from one profile to another unless that profile
names the other with `fleet-know privacy --profile <p> share-with <q>`, which carries plain rows
only.

What it changes for you:

- **A profile's plain rows no longer reach another profile's projects.** If you relied on that,
  set `share-with`.
- **No existing setting gets looser.** A private project's plain rows lose the `[private]` mark
  in this profile's answers, and they still never cross a pairing or reach a vendor.
- **Upgrade both machines of a pairing.** A machine on the old version still sends what the old
  rule sent. The new one refuses sensitive lines on arrival, and does not show ones already in
  its cache.
- **Restart `fleet-serve` after the sync.**
- **The phone's `fleet_know` cannot mark rows yet.**

See [docs/MEMORY.md](docs/MEMORY.md#privacy--what-a-row-says-where-it-was-said-and-whose-account).

**A machine keeps one relay link, not several.** Joining the relay or changing its settings while the machine
was very busy could start two links at once. Each kept taking the machine's place from the other, so a phone
was cut off again and again and the log said another connection had taken over, until `fleet-serve` restarted.

**Over the relay, "It did not run" is said only when the computer is sure.** When the line dropped after you
sent something, the phone asked the computer, and a computer that knew nothing of it was taken to mean that it
had not run. It could have run just before the computer's ghostfleet restarted, or still be held by the relay
and run a moment later, and sending it again ran it twice. Now the computer refuses from then on what it said
had not run, and when it cannot be sure the phone says so: check there before you send it again. One phone's
changes no longer push another's out of the computer's memory either.

**Over the relay, nothing you sent runs long after you sent it.** Whoever holds the relay could keep a change
back and let it through up to an hour later. The computer now refuses one that is more than 45 seconds old, by
its own clock, and closes a terminal rather than type an old key into it. A long photo has 2 minutes more. What
could not leave your phone for 45 seconds, because there was no connection, is not sent later either: the phone
says that it did not run. And recorded pairing messages no longer close the window on the phone you are
connecting.

**Over the relay, a film or another phone does not hold up what you send.** On a computer with a slow way up,
everything it had to say was put on the line at once, and a message sent beside a film waited behind the whole
of it. Now the computer keeps little on the line, short answers go before the next piece of a long one, and the
phones take turns.

**Over the relay, a slow phone keeps its connection.** The relay ends a connection for which more than a megabyte
waits, and a phone that took things in more slowly than the computer sent them ran into that: printing three
megabytes in a terminal, on a phone at 300 KB/s, closed everything it had open. A large photo did the same the other
way, to a computer that takes them in slowly. The phone and the computer now tell each other how far they have got,
and neither sends far ahead. The relay is unchanged. One connection carries half a megabyte for each trip there and
back, which on a very far line is slower than before: about 1.4 MB/s at 300 ms. It needs the new version on the
computer and the page loaded anew; with either one older, it is as it was.

Restart `fleet-serve` after the sync. A phone's page from before this keeps working: what it sends has no age
limit until it is opened again with the new page, and where the computer is not sure it says that there was no
answer in time.

**Over the relay, the connect page says when a computer is slow to open, and waits for it.** A phone that is short of
memory can stand still for up to a minute. The page showed an empty screen meanwhile, with no word on whether to wait,
and it closed a computer whose page took longer than ten seconds to answer. Now it says after 25 seconds that this
takes longer than usual, and that you can wait, or go back and open it again, and it gives the answer a minute. In
Safari's engine the connect page stands still together with the computer's page, and can say nothing until that goes
on. It comes with the next connect page and needs nothing on your computer.

**Many computers and phones can use the relay from one address.** The relay took 16 connections at once from one
network address, computers and phones together. A server with a computer for each of seventeen people had the last
one refused, and so could phones that share an address with others, as many do on mobile data. A computer that has
signed in no longer counts, and phones have a number of their own: 64. Whoever has shown nothing is still held to
16. It changes the relay only, so a relay you run yourself needs the update.

**If you run a relay yourself, update it.** What it holds in memory has a limit now. Phones and computers need
nothing. On a Team server the install does it, and looks afterwards that the relay that runs is the one it brought: a
file beside the relay's service can start another, and the old one would have gone on without a word. A file of yours
there is named and left.

**If other people sign in to your Team server, update it.** Its terminals and the live view of a ghost's browser have
limits of their own now, and so have those of `fleet-serve`.

**A relay can take computers without an invite, if its owner says so.** `relay-admin signup open` lets a computer join by
itself, `close` ends it, and it is closed until then. Such computers have less than an invited one, share a part of the
relay between them, and lose a place that no phone uses. For every computer: a home's IPv6 addresses count as one
address, a link key changes three times a minute at most, and a day of the log has an end. Nothing in ghostfleet asks
for such a place yet.

**What the relay costs, and how the license counts it.** The license counts people, not machines:
one person with three machines and two phones is one User. The hosted relay is $5 per person per
month or $48 per year, after a 14-day trial with no card, and a paid Team seat includes it.
Tailscale stays free, and running `ee/relay` yourself follows the Team License's two-User free
rule. See `docs/LICENSING.md`. This is a wording change to `ee/LICENSE` ("User"), not code.

**A phone connects by scanning a QR.** `fleet-serve enroll` prints one above the code, and the
app has Settings, Connect a phone. The phone's camera opens the app and goes straight to the
passkey. The code is the same one-use, 15-minute code, carried after the `#` so no server sees
it in an address. The sheet opens for the app on the computer, or for an enrolled device that
passes its passkey again; never for a paired machine. A running daemon needs a restart.

**The QR in a terminal can be scanned in macOS's Terminal.** That terminal draws a block character shorter
than its line, at its own default font, so the QR of `fleet-serve enroll` and `fleet-serve relay pair` came
out cut into strips and no camera could read it. It is painted with background colours now, larger where the
window has the room (about 90 columns by 57 lines). Where it has not, a smaller one is drawn that reads too,
with the size that gets the larger one. It also says who scans it: the ghostfleet app if the phone has it,
since the camera opens the browser and the page there may spend the one-use code, or else the camera. The
ship over the Projects screen had the same lines through it there and has none now, and the picture card a
session draws for a pasted image no longer starts each row with a strip of the pixel below. Every other
terminal shows the ship exactly as before.

**A session that compacts mid-turn no longer reads idle.** An auto-compaction in the middle of a
turn marked the session `idle` until the turn ended, so `fleet-list` showed a working session as
idle. A compaction now leaves the status as it found it. A running session picks this up at its
next hook event, once the runtime is synced.

**"Connect <app>" opens only an address your computer would have taken itself.** A computer refuses a script, a
file or plain http when it writes an app's address down, but an address that came from a paired computer was made
a button as it was. Now it is asked again before it is drawn, and one that is refused gets no button.

**A connected app's sign-in switch reaches the paired machine.** An app connected to a session on
the other machine had no sign-in switch in Settings; it could only be turned on at that machine.
It is there now, flipped over the pairing: on takes a passkey touched on this machine, and the
other machine takes it only from a pairing it lets act on it (`fleet-serve pair --agents on
<machine>`, run there). Where it does not, the switch is dimmed and a tap says why and where to
allow it. Off takes neither. Both machines audit it. And a setup link whose app never opened (not
installed, or too old to have a Connect screen) now says so in a sheet instead of doing nothing.

**The desk says when its list is last time's.** Right after an unlock the client shows the list
it saw last while the fresh read is out. A phone dated it in the top bar; a desk, which has no top
bar, showed it as if it were live. It now says "as of ..." beside the sidebar's Projects heading
until the fresh list lands, and nothing moves when it goes.

**A lead works the paired machine too.** With two machines paired, a lead session's tools take
`project: "toolbox@vm"`: `fleet_projects` lists both machines, and list, read and inbox reach the
other one straight away. Send, interrupt and spawn are off until the machine being acted on runs
`fleet-serve pair --agents on <machine>`. A refusal says so, naming the command. Both machines
audit every call with the session that made it. A session started before the update keeps the old
tools until it is restarted (docs/ORCHESTRATION.md, "The other machine").

**Nothing floats over the phone's screens.** The Requests chip and the assistant's button sat on
the project list and on a chat's last message. Both are rows in the menu now (the sidebar on a
desk), the menu button counts the requests waiting on you, and a live talk's Done and Stop take
the wordmark's place in the top bar. The lock screen shows the server's address and nothing else.

**Search on the sign-in picker.** When a connected app asks which session it may talk to, there
is now a field above the list that filters by session or project name, project leads included.

**On the sea, names come and go with a fade.** A small zoom put every session's name on the water in one frame,
and it read as more sessions appearing.

**The phone's first page is a sea.** Every project is a fleet on a night sea, its lead the big
boat and each session a boat in the colour of what it is doing. A fleet that needs you glows,
flares and shows its count from the whole view. Tap a fleet (or press Enter on it) and the camera
flies there; close up, a boat opens its chat, and Esc, back, "All fleets" or a pinch out returns.
The search at the top finds projects and sessions as you type, in any case and with or without
accents, and the counts beside it light one state's boats. A fleet keeps its place on the sea, and
a new project takes a free one. The assistant is its row in the menu, as on every other page.
What it waits on a yes for still opens over the first page by itself, and once put away a button
beside the counts opens it again (on a phone: how many wait and "Answer"). The Claude accounts
line moved into the menu, and while no request waits the menu button is marked "!" when an account
is out or needs a sign-in.

**A fleet started from inside a session no longer inherits that session.** The new lead was handed
the caller's conversation id, tried to resume a conversation that was open elsewhere, and its pane
closed at once. Every session now drops what it only inherited from whoever started the tmux
server (conversation, slot, agent, model, Claude Code's own session variables). Accounts,
credentials and the profile are inherited as before. If you relied on exporting
`CLAUDE_FLEET_AGENT` or `CLAUDE_FLEET_MODEL` before starting a server, set the project's agent or
model instead.

**`fleet-send` reads its flags after the session too.** `fleet-send <session> --why "…" "<prompt>"`
typed the flag and the reason into the session as part of the prompt, with an empty `Why:` line
and exit 0. The flags are now read on both sides of the session; a prompt that is itself a flag
word goes after `--`.

**A hold on a pull request, in the owner's words.** An owner said "local for now, I want to see
it first"; the record kept the first half, and the feature's PR went on the list to merge on
green. `fleet-hold add <repo> <PR> "<their words>"` now stops an agent from merging it, pushing
its branch onto `staging` or `main`, or deploying from it, and the briefing prints it above
everything else. Only the owner releases one (`! fleet-hold release …`). It is a seatbelt, not a
sandbox. `fleet-know decide … --words "…"` keeps what was said beside the paraphrase.

**Looking for sessions that need a sign-in no longer keeps your computer busy, or your phone waiting.** With a
phone notified by a paired computer, `fleet-serve` read every live session's screen every three seconds, all
day, and answered nobody while it did. It now reads a screen only when it has changed, looks every nine
seconds while no session waits for a sign-in, and answers everybody else meanwhile: with 40 sessions, 5 of
them working, about 100 process starts a minute where there were 1020. An account that runs out is still told
within 15 seconds.

**One fleet MCP server per profile, and the browser tool only for a session that uses it.**
Every Claude session used to start its own copy of the fleet's MCP server and of the browser
tool (three processes each, with a telemetry watchdog), and keep them for its whole life — and
a session's copy kept the code it started with after a `cf-sync`. Now `install.sh` points each
profile at one shared server on `127.0.0.1` (`fleet-mcp`), which:

- **acts as the calling session on every call**: the session's own fleet, slot, profile and
  checkout ride on each request, and the call runs with exactly those, so two sessions of two
  fleets get their own fleet's answer, and a session of another profile is refused by name.
- **needs a per-profile key** that the profile's config carries, and refuses a web page, any
  other host name, and another profile's sessions. It is not a sandbox against programs running
  as you; docs/OPERATIONS.md says what it does and does not keep out.
- **starts the browser tool on first call, one per session**, lists its tools from a cache so a
  session that never calls it starts nothing, stops it after 10 minutes without a call, and
  switches its telemetry watchdog off. `fleet-mcp lazy add <name>` does the same for any other
  heavy server you configured.
- **is kept up by launchd or `systemd --user`** (or a pidfile), and restarts on its own new
  code after a `cf-sync`. When it is down anyway, a fleet tool call starts it again and tells
  the session to repeat the call, instead of only `ECONNREFUSED`. A session that starts at
  that moment waits for it, rather than going without its fleet tools until it is reopened.
- **leaves a profile alone** once you run `fleet-mcp shared off --profile <p>`, a setting kept on
  the machine: install then does not open that profile's `.claude.json`. Nothing is off by
  default, so a machine whose only profile is `~/.claude` gets the shared server.

codex, opencode, agy and cursor stay on the stdio server, since each keeps one config for every
profile. A session open before the install keeps its stdio servers until it is reopened.

**A message to a working session reaches the turn that is running, at its next step.** Since
#15 every send to a busy session waited for its turn to end, so a correction ("stop using that
file") arrived after the work it was meant to change. Now a send from the phone, the web
client, `fleet_send`, Telegram or `fleet-send` goes into the running turn, labelled as queued
work to do after the task in hand. A message that says stop, instead or first do still
switches, and two tasks sent are still both finished. Now:

- **Waiting is a choice:** `fleet-send --after-turn`, `fleet_send` `after_turn: true`, or the
  composer's Send button held (right-clicked on a desk), which opens a sheet with **Send now**
  and **Send after this turn**. A held send shows in the session's queue as before.
- A send that would do harm in the turn still waits, and the sender is told why in the reply
  line: a session stopped on a question, a box someone is typing in or one that cannot be read,
  the fleet's own nudges, a question to a turn that already owes another asker an answer, and a
  Telegram message into a turn that did not come from Telegram.
- **Telegram** joins only your own Telegram turn. Into anything else, and for every voice note,
  the bot says at once what it waits behind: `Queued: <session> is finishing "<task>"`.
- `--now` stays the explicit interrupt, unlabelled, used only by the fleet's need-you nudge, and
  its mark now unlabels only the prompt it was written for. Nothing sent by default writes it.
- codex takes a send into its running turn too (steer), with the label in the prompt itself;
  `--after-turn` uses `codex queue`.

**Voice on a Linux machine: it hears in seconds, the phone hears it back, and it says when it
cannot.** A phone served by a Linux machine had a voice mode that neither heard nor spoke, though
the machine had whisper.cpp, a model and Kokoro. Now:

- whisper.cpp is given half the machine's cores (4 to 16; `CLAUDE_FLEET_WHISPER_THREADS`
  overrides). It ran at its own default of 4, which on a CPU-only machine took about 24 s for
  one sentence instead of about 7, and a long one ran into the timeout. The timeout now grows
  with the clip. A `whisper-cli` in `~/.local/bin` is found whatever the daemon's PATH.
- A reply the machine speaks plays on the phone. The daemon's page policy refused audio the
  phone client holds as a `blob:` URL, and iOS refuses a new audio element per sentence started
  outside a tap. If the device still refuses a sentence, the rest of the reply is read in the
  device's own voice, never in silence.
- With no whisper.cpp where the app is served, speak mode and the assistant open a sheet naming
  that machine, why, and the command for each half, instead of switching to the browser's
  dictation without a word. The device's dictation is offered on it as a choice.
- `fleet-jarvis voice --install` builds whisper.cpp from a pinned, commit-checked source tag
  where there is no Homebrew. It needs git, cmake and a C++ compiler; when one is missing it says
  which and prints the one line that installs them, and it never runs sudo itself.

**Several Claude accounts (experimental): a login is who its token says, and a reading is that
login's.** With several saved logins in different organizations, the accounts engine filed a
`/login` by hand into the account in use, copied one account's tokens into another's slot, kept
one account's week under another, refused a real early reset, moved a session onto an account
that cannot run its model or into another organization without saying what that costs, and undid
a choice by hand after two hours. Now:

- Who a login is comes from its token (the provider's read-only profile request, the one Claude
  Code makes), never from `.claude.json`, and nothing is refreshed to ask. A `/login` to an
  account no slot is for becomes a new slot (`login-1`; `add` names it). `list` shows each
  slot's organization and flags a `DUPLICATE` or `MISLABELLED` slot, which is out of rotation.
- A reading is kept with the login that took it; an early reset is believed and a stale report
  after it is refused. `fleet-accounts reset <profile> <name>` clears an account's figures.
- A failover stays in the organization in use while it can, and says which sessions lose their
  earlier thinking when it crosses. A planned move never crosses.
- `fleet-accounts models <profile> <name> --without <model>`, also learned from a
  `model_not_found` refusal: such an account is the last resort while a session runs that model.
- **A choice by hand now holds** until that account reaches the threshold or stops working, or
  until the new `fleet-accounts auto <profile>`. `exclude`/`include` take an account out of
  rotation and back.
- A profile with one saved account has its login copied back too, so the copy no longer falls
  behind the live login and dies on the first swap back.

**A project can be kept from paired machines, one project or one profile at a time.**
`fleet-project set <name> pair hide`, or `fleet-project set --profile <p> pair hide` for a
profile's default, with a project's own value beating its profile's. A hidden project is absent
from everything a paired machine reads (projects, grid, conversation, pane, settings, queue,
reviews, the fleet's memory), and a send, wake, park, resume, photo or verdict aimed at it is
answered as a project that does not exist. This machine's own phone, client, leads and commands
are unaffected. `share` is the default, so nothing changes until a project is set.
`fleet-project pair` shows every project's value, where it comes from and whether a paired
machine sees it. The memory now crosses only when a project is `include` **and** `share`.

**`fleet-restart` no longer loses a session whose old process is slow to exit, and no longer says
it restarted one it lost** (#157). In one restart 22 of 42 sessions vanished, with every fleet reporting
them as relaunched and exiting 0: on a swapping machine the old processes took 20-60 s to exit,
the new launcher gave them 3 s, refused, and closed the pane. Now:

- It waits for the old process before starting the new one, up to 120 s, then sends `TERM` to
  that pid and no other (`CLAUDE_FLEET_RESTART_WAIT`, `CLAUDE_FLEET_RESTART_TERM_WAIT`).
- It counts a session only once an agent is seen on the right conversation, so a restart takes a
  few seconds longer per session (`CLAUDE_FLEET_RESTART_CONFIRM`). Anything else is listed under
  `Failed:` with its reason and the exact command that brings it back, and the exit status is
  non-zero. **A script that reads `fleet-restart`'s exit status can now see a failure.**
- A launcher that refuses a conversation another process holds files a `failed` row in the inbox
  and closes its pane, which then reads as `lost` with the reopen beside it.
- `--reopen` falls back to the newest restart snapshot naming that socket and slot when the slot's
  records name nothing, or name an id with no transcript, and says where the id came from. It still
  never guesses the newest conversation in a folder.
- `--reopen <name>` no longer kills a live session whose name starts with `<name>`.

## 0.7.0 — 2026-11-09

**After upgrading**, the pieces that are long-lived keep their old code until they restart.
`ghostfleet update` runs the install, restarts a launchd `fleet-serve`, offers
`fleet-restart --all` and tells you to relaunch the phone app. A bare `cf-sync` does none of
that. What this release changes, piece by piece:

- **The install:** run `./install.sh`, not only `cf-sync`. `fleet-accounts`, `fleet-know`,
  `fleet-know-event`, `fleet-model`, `fleet-telegram` and `fleet-web` are new commands, and
  each profile's `settings.json` gains two hooks: `PreCompact` (#145) and the Telegram guard
  (#134). An upgrade through npm or `ghostfleet update` does this for you.
- **`fleet-serve` is a daemon: restart it** for everything below that reaches the phone or
  the web, among them the localhost listener (#93), pairing (#99), the terminal (#89), the
  queue (#81, #90), Reviews (#124) and automations (#137). Only a launchd job is restarted
  for you. Run by hand, or under systemd, restart it yourself.
- **The installed phone app runs the client it cached**, and this release takes it from v72
  to v100. Swipe it away and relaunch it, since reopening it from the app switcher is a
  resume and keeps the old one. The launch that fetches the new client can still paint the
  cached one, so if nothing looks different, do it once more.
- **A running Claude session keeps its mod and its MCP server.** `fleet-mod reload --apply`
  moves every idle session onto the new mod, one at a time, and says which it skipped
  (#132). The mod carries the ledger (#83, #108, #109, #117), delivery (#100, #132), the
  memory's writes (#133) and peek (#128). Use it rather than sending `/reload-plugins` by
  hand, which reloads a session on the old mod twice. A reload does not replace the MCP
  server, only a new start does, and that is what `fleet-restart --all` is for: it
  relaunches each session on its own conversation. It is needed for `fleet_know`,
  `fleet_model`, `fleet_project_model`, `fleet_telegram_send` and `fleet_spawn`'s `kind`.
  The same start picks up the context ceiling (#111), a project's default model (#135) and
  the profile's environment (#72).
- **A running grid or Projects screen** keeps the old code until you back out and re-enter
  it. Re-entering a project also restarts its governor, which notices its code changed. The
  tmux bindings and the zellij layout did not change, so neither needs anything.

**This release gives the fleet a memory and makes the web client a place to work.**
`fleet-know` records what the fleet does as it works, so a lead answers "where does acme-api
stand" from that record instead of reading files, and a session's reasons outlive it. The
phone and web client gain a real terminal and editor, a two-pane desk layout, the stack, one
search across machines, and a second machine in the same app. A Telegram chat can talk
straight to a session. Several Claude logins can share a usage limit. And the wake path is
quieter and more honest: a lead hears about a finished worker once, after the worker has
gone quiet, and a wake that did not land says so.

**Behind a switch, and off until you turn it on** (`fleet-experimental enable <name>`, with
the defaults in `lib/experimental.mjs`):

- `accounts`: several Claude logins per profile, moved between at a usage limit (#68).
- `peek`: a pasted `[Image #N]` previewed on hover in Claude Code (#128).
- `know-infer`: a small model reads each finished turn for decisions. It sends that turn's
  text to the model vendor, and only for a project whose memory setting is `include` (#133).
- `know-brief`: a project's lead starts, resumes and comes back from `/compact` briefed
  (#145).
- `automations`: a trigger and steps `fleet-serve` runs on its own (#137).

`jarvis` and `shots` are unchanged: on only if this install had already used them. The
review gate (#122) is off by default too, as a per-project setting rather than a switch. The
memory's own recording is **on**, with no switch; its entry below says how to narrow or stop
it.

### Added

- **The fleet keeps a memory, recording from the day you install** (#133, #140, #142, #152,
  #154). `fleet-know <project>` prints where a project stands: what it is, its sessions,
  branches and PRs, the last deploy, what waits on you, and the decisions that hold, each
  saying who said it (workers' decisions are a count, and `--all` lists them). `waiting`
  lists what waits on you across every project and paired machine, `touched <path>` finds
  who changed a file, `find <text>` searches everything recorded, `history <project>` reads
  it back by day, and `--at` / `--known-at` answer as things stood and as they were known.
  Agents get it as the MCP tool `fleet_know`. The log is per profile, in that profile's
  fleet dir. It goes to a machine you paired, to a session that asks, and with `know-infer`
  on to the model vendor, and nowhere else.
  `fleet-know privacy <project> include|private|exclude` sets what is kept: `exclude` writes
  nothing, and `private` is never sent to a model or across a pairing.
  `CLAUDE_FLEET_KNOW=off` stops it all. Secret-shaped text is scrubbed as it is recorded,
  which does not reach lines already written, and `fleet-know forget <id> [--purge]` takes a
  line back. `fleet-know backfill [--dry-run]` fills in the past from merged PRs, ledgers,
  spawn manifests and git logs; nothing runs it for you. It adds about 10 ms to a turn's
  end, and a project page answers in under 300 ms at 30k events. docs/MEMORY.md.
- **A project's lead can start already knowing your rules (experimental, off)** (#145,
  #152). With `know-brief` on, a lead that starts, resumes or comes back from `/compact`
  gets a briefing of at most 2,000 characters: your standing rules, the decisions from you
  and from leads that still hold, and what waits on you. A worker never gets one.
  `fleet-know rule add|list|accept|close|share-from` keeps the rules, `decide --supersedes`
  and `fact` let a fact close, and your answer to a numbered question becomes a decision.
  `PreCompact` is wired for everyone, and leaves at once with the switch off.
- **A Telegram chat talks to a fleet session, and the session is the bot** (#134, #141,
  #144). `fleet-telegram link <project>/<session>`, then `start`. No second agent decides
  when the session has finished: the reply is the final message of the turn that prompt
  started. Only the allowlisted chat is delivered. A Telegram turn may use only what is on a
  tool list, which starts as reading, the fleet's own tools and writing in a scratch folder,
  so no `Bash`. A guard refuses the rest, including any tool shipped later, and a desk turn
  in the same session is untouched. `config allow` widens it with `Bash(<prefix> *)` entries
  and a `:checkout` scope; docs/TELEGRAM.md says plainly that an editable script plus a
  command entry for it is a remote shell. Photos, any file up to 20 MB, voice notes (with
  your own `transcribe-cmd`, and answered aloud with `speak-cmd`) and replies that keep what
  they quote all arrive. The token comes only from a command you name and is never stored.
  Agents can message you unprompted with `fleet_telegram_send`.
- **Several Claude logins per profile, moved between at a usage limit (experimental, off)**
  (#68, #69, #70, #71, #78, #79, #80, #91, #146). `fleet-experimental enable accounts`, then
  `fleet-accounts add <profile> <name>`. At 97% of a 5-hour or 7-day window the profile
  moves to another login and **nothing restarts**: a running Claude re-reads its login, so
  no session loses its place. While every account has room it spends the allowance that
  expires first. An account that hit a limit is out until its reset, and a planned move does
  not trust a stale reading. With all of them spent, workers (never the lead) are parked and
  resumed at the earliest reset, with one inbox row and one push, unless the project's
  budget is set to ignored. A hand `/login` to a login you have not saved pauses failover,
  and `list` says so. Saved logins live only in the OS secret store, or a mode-600 file on
  Linux. Claude only.
- **What each login has left, on the phone and the web** (#85). With `accounts` on, Projects
  opens with a line per profile (`main · 5h 37% (2h10m) · 7d 42% (Sat)`) and a tap shows
  every account. Read only.
- **Two machines in one app** (#99, #119, #121, #126). `fleet-serve pair --as laptop` on
  one, `fleet-serve pair <url> <code> --as vm` on the other, and `acme-api@vm` sits beside
  your own projects under one passkey: grids, chat, photos, panes, the queue, usage,
  Reviews, and wake, park and resume. The terminal, anything that needs a passkey, and
  project settings do not cross. Requests are signed per direction, both sides audit them,
  plain http is refused except on loopback, and an offline machine is a card rather than an
  error. Push now holds while you are at either keyboard, by tmux activity as well as the
  Mac's input, so Linux holds at all for the first time.
- **A real terminal and editor in the web client** (#89, #106, #107). `Ctrl-a t` opens the
  project's fleet tab and `Ctrl-a n` the editor, behind four gates: off per device, a fresh
  passkey on every open, an Origin check with a one-use 30-second ticket, and only inside
  the fleet's tmux. Idle closes it after 15 minutes. It works on a phone too: at least 64
  columns, pinch or A−/A+, touch as a mouse, and a two-band key row with Ctrl and Alt
  latches. If you audit such things, the CSP gains `style-src 'unsafe-inline'` for it.
- **The web client works at a desk** (#87). At 1024 px and up with a mouse: two panes, the
  grid's keys (web/README.md has the table), ⏎ sends and ⇧⏎ is a newline, images paste and
  drop, and a draft per session survives a reload. The session screen's own letter keys
  (p/P/x/r/l/s/q) are gone; those actions are under `⋯`.
- **The web client on the machine itself, with no tailnet** (#93). `ghostfleet web` opens
  `http://localhost:8787`, with its own passkey (`fleet-serve enroll mac`). It is a second
  listener on loopback, and nothing crosses between the two. A missing tailnet address no
  longer crash-loops the daemon: it retries every 30 seconds, and `fleet-serve check`
  reports it.
- **The stack on the web** (#101). A picker, then up to four columns plus chips at a desk,
  and a swipe between them on the phone.
- **One search finds projects and sessions** (#75, #94, #104). `/` at a desk and a field on
  the phone, by name, label or branch, across paired machines. `/` on the terminal grid
  finds an agent and highlights it in place.
- **The address carries your place, per tab** (#131). A reload lands where that tab was, and
  a link can name a screen, a project or a session. It never skips or previews the passkey
  lock, and no token or message text goes in it.
- **Everything a lead still holds reaches the phone** (#81, #90). A Queue page, with a
  `queue · n ›` row on Projects, red while something waits, and one push per project for a
  new waiting item. A reply goes back naming the ledger item. A short status question to a
  lead ("whats the status") makes it list each one and ask.
- **A review gate, per project and off by default** (#122).
  `fleet-project set <p> review-gate on` and `fleet-review round|pass|stuck|status`:
  `gh pr merge`, a REST or MCP merge, `--auto` and GraphQL are refused unless the last
  verdict at the current head is a pass. It is not a sandbox, and a merge from GitHub's web
  page is not seen.
- **A running session can move to another model and stay there** (#135, #139).
  `fleet-model <session> <model>`, or the MCP tool `fleet_model`. The conversation
  continues, your profile's `settings.json` is put back (a hand `/model` makes that model
  the default for every later session), and the pin survives hibernate, restart and reopen.
  A launch takes the pin, then the model it was spawned with, then
  `fleet-project set <p> model <m|default>`, then the profile's; a master never takes the
  project default. `fleet-list` gains a `MODEL` column. Claude only.
- **A worker's model by the kind of job** (#115).
  `fleet-spawn --kind verify|ci|docs|video|build` with
  `fleet-project set <project> model-<kind> <model|default>`. With neither set, nothing
  changes.
- **A pasted image, previewed while you write (experimental, off)** (#125, #128). A row
  above the prompt lists the draft's `[Image #N]`: hover previews, click opens the system
  viewer, and a sent prompt's images work the same. A borderless window on macOS, terminal
  graphics in Ghostty or kitty outside tmux, a half-block card elsewhere.
  `fleet-experimental enable peek`.
- **Automations (experimental, off by default)** (#137). A trigger — on days at a time,
  once, every N minutes, or a session changing state — and steps the fleet runs on its own
  through the same verb path a tap takes: send, start, pause, resume, wake, interrupt,
  reopen, stop, plus "tell me", "wait" and "continue only if…". Built on the phone by taps
  or by saying it in a sentence. A start or a stop asks for the passkey when the automation
  is saved, since nobody holds the phone when it runs, and again on "run now", since
  somebody does. A missed schedule is not run late, and a run going when it is switched off,
  deleted or edited stops. The sentence builder names only projects whose memory setting is
  `include` to the model vendor. While an enabled automation listens for a session changing,
  each registered project costs one `fleet-grid --json` every 8 seconds.
  `fleet-experimental enable automations`; docs/automations.md.

### Changed

- **Every Claude fleet session now starts with a 300k context ceiling** (#111). It compacts
  around 238k. Measured before the change: 83% of cost was cache reads, and 54% of spend
  came from calls at 500k or more.
  `fleet-project set <project> context-window <size|off|default>`, or
  `~/.config/ghostfleet/context-window`; `off` launches as before, and a value you exported
  is kept. `fleet-meter --context` shows the effect.
- **A worker's DONE now waits for a quiet window before it wakes the lead** (#112). 600
  seconds by default, then one wake naming every worker, dropping any that went busy again
  or that you already read. These nudges were 64% of a lead's turns. A need-you is still
  immediate. `CLAUDE_FLEET_NOTIFY_QUIET=0` or `<sock>.notify-quiet` restores the old timing.
  A wake blocked by text in the input box is held rather than expired, and says so on the
  band and the phone.
- **A turn that ends with its own background job running is WAITING, not DONE** (#130). It
  wakes nobody, and the turn with nothing left running is the DONE, so a lead is not woken
  before the PR exists. If the job outlives 30 minutes, or ends with no turn following, a
  watcher files the DONE. A repeat DONE with nothing new is no row and no wake. If it cannot
  tell, it wakes, as before. The phone's push path is unchanged, so a waiting turn can still
  buzz it.
- **A resume turn that made nothing is RESUMED, not DONE** (#92). It wakes nobody and sends
  no push, and `fleet-inbox` folds them into one line.
- **The ledger holds a brief to its proof, and stops counting what a turn already answered**
  (#82, #83, #108, #109, #117). A brief from the lead is done only with proof, with one
  nudge per brief. A person's message is owed only once it outlives its turn; 75% used to
  close before the next message. Words sent from the phone count as the person's
  (`fleet-send --owner`, only through the passkey door). Waiting items untouched for 24
  hours become `expired`. `fleet-stop` hands a worker's open items to the lead,
  `fleet-inbox` does it for a worker that died, and a merged PR closes them. Items already
  closed keep their state, and `fleet-ledger drop-carried` clears what an older carry left
  behind.
- **A NEED-YOU says who and what** (#76). `permission · Bash command: …`, `question: …`,
  `limit: …`, each with its own immediate nudge, and `fleet-inbox` pins what is pending
  under `NEEDS YOU NOW`.
- **Reviews move into the phone app, and `fleet-shots serve` is retired** (#124, #126,
  #129). A `reviews · n` row behind `shots`, one card per branch, a video with chapters,
  from every paired machine. `fleet-shots serve` now prints `<origin>/#reviews` and exits
  non-zero, so a script calling it will notice. `list`, `verdict` and `--check` stay, and
  your approve of a recorded flow is now enough for `--check`, with any flags printed as
  accepted.
- **Every login lands on Projects** (#105). A back swipe no longer previews the lock screen,
  and Face ID after a cold relaunch no longer reopens the chat. Your draft is kept, and a
  tapped notification still goes where it points.
- **The web client is redesigned on one token system over the same palette** (#102, #103).
  Count tiles wrap two by two on a 320 px phone. The GIFs in the docs still show the old
  client.
- **`fleet-list` starts one `jq` where it started hundreds** (#148). 50 sessions took 122 s
  and take 0.78 s, with byte-identical output.
- **The desk stack picker fits its window** (#96): `↑ N more` / `↓ N more`, `/` to search,
  resize, and held keys count.
- **Talking to a session no longer needs Jarvis on** (#73).
- **The repository is open core now** (#138, #147). Everything is still MIT except `ee/`,
  which holds only its Team License today, so nothing needs a subscription and the npm
  package is MIT-only. Contributions now sign a CLA, by a click on the bot's page.
  docs/LICENSING.md.

### Fixed

- **A fleet runs under its own profile, whoever started its tmux server** (#67, #72). Hooks
  wrote to the default fleet dir, the phone showed no messages and a `--reply-to` question
  was never answered, with no error anywhere. `fleet-restart` and the grid now use the
  fleet's account, not the caller's. The governor corrects the server's environment and
  files one inbox row naming any session still on the old one, with its `fleet-restart`
  line; it restarts nothing itself.
- **With no UTF-8 locale, the fleet read as empty and a working agent as idle** (#151). tmux
  turns a tab and every non-ASCII byte into `_` for such a client, so records stopped
  splitting; and `✻` did not match in the C locale, so an agent switch could replace a
  spinning agent mid-turn. launchd and systemd start daemons with no locale, on any
  platform.
- **A wake that fails says so, and one that does not land is retried** (#95, #123). A wake
  counts only if the session stays up 5 seconds, and a failure reports at once with its last
  lines. A nudge that did not land is retried after 60 seconds and 180 more, then becomes a
  `failed` row and a phone marker. A lead had sat idle for 8 hours behind one. A queued wake
  is followed across a compaction.
- **A brief that opens with a slash command runs it** (#100). `//`, a bare `/` and a path
  are refused, as are the mod's own `/fleet`, `/inbox` and `/ledger`, with a pointer. A
  delivery that fails becomes a `failed` inbox row for the lead.
- **A handed-over `/reload-plugins` runs once, and `fleet-mod reload` finds sessions on old
  mod code** (#132). One send had caused 65 reloads. A deploy bumps no version, so each
  session now records a digest of the code it loaded, and `fleet-mod status` says how many
  are behind. Slash text an old mod refuses is pasted instead of failing, and peek survives
  a reload.
- **A queued prompt survives the drain dying** (#110). `fleet-inbox` lists what was
  stranded, and `fleet-send --requeue <session> <id>`, `--discard` and `--stranded` deal
  with it.
- **`fleet-send` can see a prompt the pane wrapped across rows** (#144). It reported a
  landed send with the prompt still in the box. Prompts under 24 characters, which could
  earn a second Enter and an empty turn, are fixed with it.
- **An agent started from another agent's tool shell files nothing under its name** (#114).
  One worker's nine short probes had filed nine DONEs and woken its lead nine times.
- **The merge guard judges what a command runs** (#116), not the words inside a `fleet-ack`,
  `fleet-send`, `fleet-ledger` or `git commit` message. A chained or `$(…)` merge is still
  refused.
- **An open chat converges to the transcript** (#86). A reply lands while you type, opening
  always loads, sideways scroll and selection survive a poll, and older messages load as you
  scroll up. A repeat read of a 42 MB transcript went from about 1,000 ms to 74 ms.
- **Every sheet has an X and closes on an outside press** (#106), keeping what you typed.
- **A burst of keys is each of them, and the settings pages fit their terminal** (#145,
  #150). `jjj` in one read moved nothing. Both settings pages now keep their title and keys
  at any size.
- **A mouse drag in the editor tab copies** (#74). A keyboard selection does not.
- **`fleet-list`'s MODEL read `?` when installed** (#139), because the symlink hid `lib/`;
  lost sessions were never listed either.
- **Entering a master no longer flashes `duplicate session: master`** (#127).
- **The guard that keeps two panes off one conversation no longer switches itself off on a
  busy machine** (#88, #97), and a worktree's path no longer leaks into the built client's
  comments.
- **`fleet-merged` serves a good cache when `gh` is absent** (#153), rather than exiting.

Nothing to upgrade for: the suite and CI (#77, #84, #98, #143, #149), and docs alone
(#113, #118, #120).

## 0.6.1 — 2026-10-16

**A first install from npm on WSL now goes cleanly.** Four things a fresh
`npx -y ghostfleet-cli --yes` on a new WSL2 distro, with no clone on the machine, tripped
over (#64):

### Fixed

- **`ghostfleet --help` prints its usage and exits** instead of opening the Projects
  screen. And any form that would open a screen with no terminal behind it — `wsl -- bash
  -lc 'ghostfleet'`, a script, a pipe — now exits 1 with "needs a terminal" rather than
  waiting forever on a screen nobody can see. The forms that never needed one (`update`,
  `<project> --plain`, `--sync-check`, `--update-check`) are unchanged.
- **The installer's closing line tells an npx user a command they can run.** It said
  `./install.sh --verbose`, because the npx shim ran the installer from inside the package
  directory; it now runs from your own directory, and an npx install is told
  `npx ghostfleet-cli --verbose`.
- **An npx install no longer points the runtime at npm's cache.** `.source` recorded
  `~/.npm/_npx/<hash>/…`, which npm prunes, after which `cf-sync` asked for a repository
  you never cloned. No pointer is written for the npx cache now, `cf-sync` says to re-run
  `npx ghostfleet-cli` (or `ghostfleet update`) when there is nothing usable to sync from,
  and the "a newer version is on npm" notice, which stayed silent without a pointer, now
  shows for these installs too.
- **A WSL distro that opens as root is called out.** Ubuntu 26.04's WSL image already has a
  UID-1000 user, so the account you create gets 1001, WSL's stored default no longer
  resolves (`getpwuid(1000) failed`) and you land as root — where a ghostfleet install
  would sit in `/root` without your Claude sign-in. The installer now warns when it runs as
  root inside WSL and names the fix, and docs/windows.md leads with
  `wsl --manage <Distro> --set-default-user <you>`, keeping `/etc/wsl.conf` as the fallback
  for older WSL.

## 0.6.0 — 2026-10-14

**This release is mostly about two things: the ledger, and the phone.** The ledger stops
being something a side model guesses at from the turn's prose — the agent now closes its
own items with proof as it works, and the judge only reads what is left — and it stops
recording the fleet's own wake-ups, resends and bare "2"s as asks. The phone client took
most of the rest: it can answer a claude question picker, send several photos in one
message, keep every queued message and take one back to edit, interrupt a turn, and hold a
conversation in conversation mode without cutting the owner off mid-thought. Alongside
that, a lead or a codex session that a crash took down comes back on its own conversation,
never on one another pane has open.

0.5.1 was merged but never published to npm, so if you are upgrading from npm's 0.5.0 its
ledger fix (below, under 0.5.1) arrives with this release too.

**After upgrading**, the pieces that are long-lived keep their old code until they restart:

- a running Claude session keeps the mod and the MCP server it started with —
  `/reload-plugins` in it, or start a new one, for the ledger tools and `fleet_interrupt` /
  `fleet_queue` / `fleet_unqueue`; Jarvis needs a restart for the mod's delivery marking
  (#50);
- `fleet-serve` is a daemon: restart it for the unlock rate limits (#46), `/api/auth/end`
  (#54) and the session queue (#56);
- the installed phone app runs the client it cached: swipe it away and relaunch it, since
  reopening it from the app switcher is a resume and keeps the old one. The first cold
  launch after the upgrade still runs the old client; the one after that locks (#54).

### Added

- **The agent closes its own ledger items, with proof, and the judge is only the backup**
  (#39). The judge was the only way an item closed, and it read the turn's prose rather than
  its work: a commit that landed counted only if the text said so, and every turn that left
  anything open cost a model call. The mod now registers `ledger_close(id, proof)`,
  `ledger_drop(id, reason)` and `ledger_add(text)` (a close with no proof and a drop with no
  reason are refused), each prompt carries a short hidden note of what is open, the judge
  is asked only about what the agent left open — a turn that closed everything makes no
  call at all — and the gate re-prompts only the latest prompt's items. A message with two
  or more plain asks becomes one item per ask. Every close records who made it: `agent`,
  `judge` or `person`.
- **`fleet-ledger close`, `drop` and `add`, for an older session** (#51), with `--session
  <id>`. They run through the same functions the mod's tools use, and close `stale`,
  `waiting` and `expired` items as well as open ones.
- **A claude question picker can be answered from the phone, one tab at a time** (#40). A
  session sitting on an `AskUserQuestion` picker used to show "Nothing to answer": a picker
  whose descriptions wrapped put its selected option further up than the menu reader
  looked. The phone's answer sheet now shows the question and one button per option,
  follows a multi-question picker tab by tab to its Submit step, and takes a typed answer
  for the free-text row. `fleet-answer` no longer adds an Enter after a picker's option
  number — a digit already moves to the next tab, so `3` + Enter answered the next
  question too. A send to a session waiting on a question says "queued behind a question",
  on the phone with a button that opens the sheet.
- **The phone sends several photos in one message** (#48), up to ten, each a tile above the
  box with its own ×. Send waits for every upload and refuses while one is failing. The
  daemon's per-session attachment quota is now at least one whole message: before, ten large
  photos on a machine with no image converter deleted the first six of their own message
  while the rest were still uploading.
- **The phone keeps every queued message, and can take one back to edit** (#56). Two sends
  to a busy session drew one bubble; now each stays, in order, marked `queued · tap to
  edit`, across polls and across leaving the chat. A tap pulls it back into the box and out
  of the fleet's queue (`fleet-send --unqueue`), and says so if it was typed in first. A
  photo's path goes in where the caret was and follows later edits.
- **Interrupt a turn from the phone's ⋯ menu, the lead included** (#56). `fleet-pause
  --interrupt` (and the `fleet_interrupt` tool) sends Escape until the turn ends, and never
  parks or kills — so it is allowed on a lead and on Jarvis.
- **Conversation mode can be talked over** (#60). While an answer is read the mic stays
  open, and the owner talking over it stops the whole reply and starts listening, keeping
  the first word; a tap on the band does the same. The app's own voice is gated out against
  echo measured on a real speaker and mic. **Unchecked on a phone:** whether iOS then plays
  replies through the earpiece rather than the loudspeaker — see the PR before relying on
  it.

### Changed

- **Jarvis restarts when its conversation outgrows `restart_tokens`, not at 4am** (#45). The
  daily restart threw away a good conversation every morning whatever it held. The trigger
  is now the context the model last saw (default 200k tokens), still only when Jarvis is
  idle, and `fleet-jarvis status` shows where it stands. An old marker's `restart_hour` is
  read and ignored.
- **Closing the phone app from the app switcher locks it** (#54). The session token was kept
  in `localStorage`, which survives a kill, so closing the app and looking away for a
  second got the same answer. It is in `sessionStorage` now: a resume stays unlocked, the
  app's own reload to take a new client stays unlocked, a cold launch asks for Face ID. An
  iOS eviction of a backgrounded app is also a cold launch, so it locks too. The token an
  older client left behind is removed and ended on the server on first open.
- **A project card on the phone takes a tap and nothing else** (#55). Ordinary thumb
  movement was reaching a long-press "remove from projects?" and a title drag that the
  server refused with a red banner. Both are gone, with the `x` key; remove stays under
  `⋯ → remove`. Session cards keep all their gestures.
- **Messages enter once, screens slide like iOS, and back no longer flashes white** (#57).
  The phone rebuilds the screen on every poll, so an entrance tied to drawing replayed over
  the whole transcript; a new message now fades in once and a sent one rises from the
  composer. The page's dark background is inline, so a back gesture before the stylesheet
  arrives shows dark, not white. `prefers-reduced-motion` turns the motion off.
- **The phone waits in skeletons instead of loading text** (#58) — the chat, Jarvis's chat
  and the pane draw placeholder bubbles until the first answer arrives — and the composer's
  placeholder is `message…`, which fits on one line at every phone width.

### Fixed

- **A lead comes back on its own conversation, and never on one another pane has open**
  (#47). After a crash, opening a project rebuilds `master` without naming a conversation,
  and on tmux the launcher then took the newest conversation in the folder. In a fleet whose
  cards share one folder that is whichever card wrote last: a lead came back running a
  worker's conversation, the worker's card vanished, and later a lead was launched with
  `--resume` of a conversation that was live in its own card. Claude and codex launchers now
  resume the slot's own recorded conversation first; fall back only to one no other card
  claims and no live process holds; and refuse an explicit id that another process holds.
  Two records for one slot are settled first by a deliberate placement (`fleet-open <id>
  --into <slot>` now records one), then by the conversation's name history (the slot it was
  first named as), and only then by which was written last; `fleet-restart --reopen` does
  the same. Every such choice, and every conversation that moves into another pane's slot,
  is written to `<fleet dir>/slot-claim.log`.
- **A lead is woken when a worker needs it, even with Claude's suggestion in its input box**
  (#49). Claude fills an empty input box with greyed text — `Try "…"` in a new session, a
  suggested next prompt after a turn — and the wake read that text as something a person had
  typed, so it never pasted into an idle lead: it retried for ten minutes and gave up into a
  file nobody reads, while the worker sat on its permission prompt. Grey text now counts as
  empty (real typing is never drawn grey). And a wake that does give up — because somebody
  really is mid-sentence — leaves an `UNDELIVERED` row in that lead's inbox, and
  `fleet-serve` sends it to the phone as a needs-you for the lead.
- **A click on a session card opens it the first time** (#44). The grid refreshes with
  synchronous tmux work that holds the screen for most of a second on a fleet of twenty
  sessions, and a click that landed during a refresh reached it as a press and a release in
  one read — which the screen didn't recognise as a click, so it dropped it. On a 21-session
  fleet that was every combined press-and-release, and half of all clicks. Every screen now
  splits what it reads into separate events first (mouse reports, arrows, ⏎, Esc), and holds
  a mouse report the terminal sent in two pieces until the rest arrives, so the click, the
  arrow typed beside it, and a lone Esc all land. A paste is still one piece of text.
- **A screen never outlives the ghostfleet that opened it** (#43). Kill the launcher while
  the grid or the Projects screen is up and the screen used to carry on in the background,
  repainting every second over whatever ran next in that window — a second `ghostfleet`
  there showed a blank screen and a cursor until the old one was `kill -9`'d. A screen now
  exits within about a second of losing its launcher (or its terminal), hands the shell back
  a normal screen with the mouse off, and leaves the terminal's own modes to whoever owns it
  now. A SIGTERM also exits within a few seconds when a tmux server has stopped answering:
  the refresh's tmux, git and pgrep calls are bounded, instead of holding the screen, and
  every signal sent to it, for as long as tmux took.
- **A codex session the machine killed comes back on its own conversation, the same way a
  claude one does** (#42). Codex has no hooks, so a codex pane left no fleet record: after a
  crash or reboot its conversation was intact on disk but showed nowhere as `lost`, and the
  only way back was `codex resume --last`, which picks the newest conversation in the
  folder. `codex-here` now records the rollout the codex process has open as `<fleet
  dir>/<id>.json`, in the same shape claude's hook writes, and keeps it current if the pane
  starts a new conversation. A dead codex session is then `lost` in `fleet-list`, the grid,
  the phone and the digest, and ⏎ / `fleet_reopen` / `fleet-restart --reopen` / `fleet-open
  <id>` bring it back with `codex resume <id>` in its own checkout. Re-measured on codex-cli
  0.160.1: the rollout is written as the conversation goes (0.146 wrote it only on a clean
  exit), so the codex adapter's `resume` is now `yes`, and an agent switch back to codex
  resumes its conversation too. A conversation already open in another pane is not reopened
  a second time.
- **A reopened session runs as its own agent, under its fleet's config** (#42). The reopen
  now passes the recorded agent explicitly, so it no longer takes whatever agent the
  caller's environment had. When no tmux server is left (after a crash), the one it starts
  loads the fleet's tmux config and the session's profile, not `~/.tmux.conf` and whoever
  ran the reopen.
- **A pane id reused after a crash no longer hides a lost session** (#42). Pane ids restart
  at `%0` with every tmux server, and pids are reused across a reboot, so a new server could
  carry the `%0@<pid>` an old record names. That match now counts only when the record is no
  older than the server holding the pane (tmux's own `start_time`), so a session renamed by
  hand on a running server still is not lost.
- **The phone's chat shows a codex conversation** (#42). `fleet-read` (and so
  `/api/session`) reads a codex rollout's user and assistant messages and drops what codex
  injects itself (the environment block, AGENTS.md).
- **The ledger's judge no longer breaks for good past ~20 open items** (#38). It asked for one
  verdict per open item in a single 700-token reply; past about twenty the reply was cut
  off, dropped whole, and nothing closed, so every later turn failed the same way while the
  band showed only a growing count. It now asks ten items a call, newest first, and keeps
  what a cut-off reply finished. A failing judge is on the band (`judge failing: <why>`) and
  in `fleet-ledger list`, and a promise no judged turn addresses in five closes as `stale`.
  A session's existing backlog is judged on its next answered turn.
- **Promises stop multiplying** (#38). The same follow-up restated in new words each turn was a
  new promise each time, and steps the agent asked the person to take ("still waiting on
  you: run X") were recorded as the agent's own. The judge now names the open promise a
  phrasing restates, a word-overlap check catches the ones it misses, person-addressed
  steps are dropped, and at most five promises are open at once.
- **The ledger's gate stops re-prompting work the session already reported on** (#41). "Open"
  meant both "the turn ignored this" and "the turn reported on it while a worker builds it",
  and the gate re-prompted both, so an agent that had just said "the build is in progress in
  a worker" was told to finish it now and could only say the same thing again. The judge now
  has an `in-progress` verdict: the item stays open, on the band and in `/ledger` (marked
  `[in progress]`), and the gate never names it. There is also no re-prompt at the end of a
  turn that asks the person something or waits on their decision, a turn the gate's own
  re-prompt started, a lead's turn while its workers are still working, or within five
  minutes of the last re-prompt. "I'll wait for your reply" is no longer recorded as a
  promise. An item a turn never mentions is still re-prompted once.
- **Unlocking the phone asks for Face ID inside the tap, and tapping cannot lock the owner
  out** (#46). After an iOS update the installed app stopped unlocking: the button fetched
  its challenge and only then asked for the passkey, which spent the tap, so WebKit
  refused with no sheet and no message — and every further tap was one more challenge,
  until the daemon's auth limit answered 429 to all of them. The challenge is now fetched
  before the tap, one ceremony runs at a time, the error is on screen, and challenges have
  their own rate bucket; only refused assertions count toward the auth limit.
- **The suite stops sending prompts into the live fleet, and a fleet delivery into Jarvis is
  never the owner's yes** (#50). A worker running `test/run.sh` exported its own fleet
  directory, the suite's Jarvis group fell back to it, and a live mod record matched by socket
  name alone — so the real Jarvis received `ok`, recorded as the owner's own words, about a
  hundred times over two weeks. The suite now runs under its own `HOME` with the caller's
  fleet variables unset; `fleet-send` hands a prompt only to the mod of the tmux server it
  addresses; the mod marks what it delivers into Jarvis from inside Jarvis's session; and a
  `.sent` row names its caller.
- **The ledger stops tracking nudges and resends, and stale or waiting items can still
  close** (#51). Measured on one lead's week of ledger (156 items): ten of its fourteen fleet
  items were the same wake-up nudge, a message stopped and resent counted twice, a stale
  promise could never be judged again even after its work landed, an item waiting on the
  person counted as open, and a bare "2" answering a numbered question became an ask of its
  own. A replay of that shape goes from 33 items, 14 open at the end, to 18 items and 1.
- **A phone send that did not arrive says so** (#52). An undelivered `fleet-send` reached
  the phone as a quiet 200; it is now a red toast naming the session, with the typed text
  and photos back in the box. A photos-only message no longer starts with `/` (which the mod
  refuses as a slash command), and background-task notices, compaction summaries and
  slash-command wrappers stop drawing as the owner's bubbles: compactions and runs of tool
  calls are small folded cards.
- **The session screen stays inside the visible area while the iOS keyboard is up** (#53).
  In the installed app the keyboard shrank the visible area but not the screen, so iOS
  scrolled the page and the header went up under the status bar. The screen now takes its
  height from the visible area while the keyboard is up, and the layout is exactly the old
  one when it closes.
- **A picked photo no longer goes missing** (#56). The poll's redraw could drop the file
  input the photo picker belonged to before the pick came back; there is one persistent
  input now, outside everything a redraw rebuilds.
- **The phone app stops pausing the owner's music when it opens** (#59). The first tap
  anywhere claimed the iOS audio session for playback, which interrupts other apps' audio.
  Audio is now claimed only inside a tap that asks for sound (a bubble's speaker, `talk`)
  and given back when the voice ends or is stopped.
- **Conversation mode waits through a pause, and long replies are read to the end** (#60).
  A turn ended one second after the owner stopped making sound, shorter than a breath taken
  to think; the pause is now a setting (3.5 s by default, 1.5–8 s), shown as a draining bar
  that refills when speech resumes, and a tap on the band sends now. Replies were cut at 1200
  characters, so a long one never reached its closing question; they are now read in chunks,
  the next prepared while the current one plays.

## 0.5.1 — 2026-10-08

**After upgrading**, a running session keeps the ledger it loaded: `/reload-plugins` in it
(or start a new one) to get these fixes.

### Fixed

- **The ledger's gate stopped re-prompting requests the session had already answered**
  (#35). The judge now reads every text block of the turn, not only the last, so "the draft
  is above" closes the request the draft answered; a plain status report ("I'll merge once CI
  is green") closes the item as reported-waiting instead of leaving it open; an item is the
  person's own words, with pasted material marked rather than standing in for them; and a
  message stopped with Esc and sent again is one item, not two.

## 0.5.0 — 2026-10-07

**After upgrading**, run `fleet-mod reload` to see which running Claude sessions predate the
mod, then `fleet-mod reload --apply`: a session reaches the mod only by starting after the
install, so everything below that lives in the mod passes the ones already running by.

### Added

- **A request ledger, a one-shot gate and promises** (the mod's ledger, docs/OPERATIONS.md;
  #26). Every message a Claude session receives, typed mid-turn or sent by the fleet, is an
  item until the session finishes it or reports it not done; the band shows
  `ledger · 3 open · oldest …`. At the end of a turn a small model judges which items the
  final message answered, and if any are left the session gets **one** follow-up naming them
  — never a second for the same item, never after Esc, never in a subagent; a judge that
  fails lets the turn end. Commitments the agent makes ("I'll merge when green") are kept as
  promises, shown but not chased unless `CLAUDE_FLEET_LEDGER_PROMISES=gate`. `/ledger` and
  `fleet-ledger [session] list|close <id>|clear` read and close them by hand;
  `CLAUDE_FLEET_LEDGER=off` and `CLAUDE_FLEET_LEDGER_GATE=off` switch it off.

- **`fleet-mod reload` moves running sessions onto the mod** (#29). A dry run by default: a
  table of every live session on every profile with its running Claude version and what it
  would do. `--apply` sends `/reload-plugins` to one new enough to load the mod, and restarts
  an older one onto its own conversation by id; only idle sessions with an empty input box
  are touched, and each row ends ✓ or ✗ by the session's own status record. A process keeps
  the version it started with, so a session older than 2.1.287 cannot load a mod by
  reloading — measured, and the reason this restarts rather than reloads.

- **Changing a project's agent switches its running master** (#27). The settings page's agent
  column, `fleet-project agent` and the `fleet_project_agent` tool used to apply to the *next*
  master only. Now an idle master is restarted under the new agent at once, and a busy one
  after its turn (`switching to codex…` on its card). Each agent's conversation is kept per
  slot, so switching back resumes the one it had — except codex, which cannot resume a killed
  pane and says so. A new agent that fails to start rolls back to the old one, resumed. A
  master can switch itself. Running workers keep their agent.

- **The phone talks to any session, and reads to you in the Mac's voice** (#11, #12, #14).
  Speak mode on every session, not only Jarvis; a play button on every message; Kokoro on the
  Mac picks a voice per sentence, falling back to the phone's own voice when it is not
  installed (`fleet-jarvis voice --kokoro --install`, or the installer's new question, #19).
  Copy one message's markdown, and tables render as tables. Pushes are held while you are at
  the Mac (input in the last two minutes and the screen unlocked), for up to ten minutes.

- **Sessions a crash killed come back as lost cards** (#21). A session from the last seven
  days with a record but no process and no marker shows as lost; ⏎ reopens it on its own
  conversation and `x` dismisses it.

- **`ghostfleet update`** and a folder browser that filters and makes folders (#4).


- **A Claude Code mod that reports a session's state and budget from inside it**
  (`mods/ghostfleet`, docs/OPERATIONS.md "The mod"; Claude Code 2.1.287+). `working`,
  `ready`, `interrupted` and `need-you` come from the turn and permission events themselves
  rather than from a regex over the pane, and the grid, the phone, the digest and
  `fleet-list` prefer them while the session that wrote them is alive, falling back to the
  pane otherwise. The governor reads the engine's own 5h figure, so a narrow pane no longer
  leaves it blind. `/fleet` and `/inbox` answer without starting a turn, mid-turn too.
  `install.sh` installs it into every profile, after backing each one up. The new
  `fleet-mod` command plans it (`--dry-run`), reports it (`status`) or removes it
  (`uninstall`), and `CLAUDE_FLEET_MOD=off` skips it.
  Known gap: in auto mode, a call the classifier decides reads `need-you` until it resolves.

- **A lead's team above its prompt** (the mod's band, docs/OPERATIONS.md "The lead's band").
  A master, and a worker once it has children, draws one line above its prompt:
  `3 workers · 1 working · 1 need you · 2 PRs green`, from the fleet's status records every
  5 s and `gh pr list` every 2 minutes, without starting a turn. It narrows with the pane and
  keeps `need you` in view at any width. `PRs ?` when gh cannot answer. Workers draw nothing.

- **The fleet's guards also run inside Claude, and fail closed there** (the mod's guards,
  docs/OPERATIONS.md "The guards"). Jarvis's confirm-list, "a worker does not merge its own
  PR" and "an agent does not approve another agent's tool call" are now `tool.call` hooks in
  front of Bash and the MCP tools, with the same rules, switches and defaults. A guard that
  cannot decide (git, gh, node or fleet-answer not answering) now **refuses** the call,
  where the shell hook let it through; a session without the mod keeps the shell versions,
  unchanged. One yes is still one action when both run.

- **Prompts delivered through the mod instead of typed into the pane** (docs/OPERATIONS.md
  "Delivering prompts through the mod"). For a Claude session whose mod is live,
  `fleet-send` (and so `fleet_send`, the phone and every nudge) hands the prompt to the mod,
  which submits it as a turn of its own once the session is idle. A half-typed message in the
  box stays where it is. "Could not confirm submit" gives way to the id of the turn the
  prompt started, and a `--reply-to` is armed by that turn rather than by whichever prompt
  comes next. The queue, the outputs and the exit codes are unchanged. `--now` still pastes.
  Sessions without a live mod get the paste, as before, and so does any call with
  `CLAUDE_FLEET_MOD_DELIVER=off`.

- **cursor (Cursor's CLI, `cursor-agent`) as a fifth agent** (docs/multi-agent-sessions.md).
  `fleet-spawn --agent cursor`, the project agent column and the phone's pickers offer it once
  `cursor-agent` is on PATH. `install.sh` writes an event bridge, the ghostfleet MCP server and
  the orchestrate skill into `~/.cursor/` (merging, and keeping each edited file's original as
  `<file>.pre-ghostfleet`); restart and reopen resume a worker's own chat by id across a pane
  kill. One thing short of parity, measured: cursor starts MCP servers without the session's
  environment, so a cursor session's `fleet_*` calls must name the project, as codex's do.
  Also fixed for every fleet that runs cursor at all: `cursor-agent` runs Claude's hooks from
  `~/.claude/settings.json` too, with its own payload, which `fleet-event.sh` read as a stray
  "working" record with no cwd — it now ignores a cursor payload that did not come through
  the bridge.
- **agy (Google's Antigravity CLI) as a fourth agent** (docs/multi-agent-sessions.md).
  `fleet-spawn --agent agy`, the project agent column and the phone's pickers all offer it
  once `agy` is on PATH. It is the first non-claude agent at full parity: `install.sh` writes
  an event bridge, the ghostfleet MCP server and the orchestrate skill into
  `~/.gemini/config/`, `agy -c` resumes per checkout across a pane kill, and its pane signals
  were measured at seven widths — including that its footer says "esc to cancel" while a
  permission dialog is waiting, so busy keys on the spinner instead. New worktrees are
  pre-trusted so a worker does not open on agy's folder-trust prompt.
- **Jarvis** — one conversational session above every project's lead, on every profile
  (docs/jarvis.md). `ghostfleet jarvis` creates it the first time (a small repo outside your
  checkouts, registered like any project) and opens it every time after. It reads
  **`fleet-digest`** / **`fleet_digest`** — one pass over every profile's status files,
  inboxes and markers, no agent asked anything — and is woken **only** by a need-you
  anywhere, so an idle Jarvis costs zero turns. Merging, pushing, stopping, removing,
  answering a worker's prompt and a second worker per request are **refused by the tools**
  until the owner says or taps yes. It restarts fresh once a day while idle, carrying a
  `HANDOFF.md` forward.
- **Nested leads: a worker can run its own workers** (docs/ORCHESTRATION.md). `fleet-spawn`
  from a worker's worktree used to refuse; it now makes a **child** of that worker — branched
  from its branch, PR into it, same fleet, tagged with its parent. The child's done and
  need-you go to the **sub-lead's** inbox and wake it; the top master sees one card reading
  `2 workers · 1 needs you`, and ⏎ (or a tap on the phone) opens the sub-lead's **sub-grid**.
  Exactly two levels: a sub-worker cannot spawn. `fleet-stop` on a sub-lead with workers now
  refuses until `--children`, which stops and reclaims them first. The subagent guard's
  worktree exemption now covers only sub-workers — a top-level worker is pointed at
  `fleet-spawn` like a lead. A sub-lead may merge its **children's** PRs into its own branch
  with *workers can merge* off (base = its branch, head = a child's branch); its own PR
  upward is still its master's to merge. Phone client v49.
- **Conversation mode on the phone**: a Jarvis screen (from the top of Projects) where one tap
  on *talk* runs a spoken conversation — on-device voice detection, transcription by
  whisper.cpp on the Mac (audio never leaves it), answers read aloud. Optional:
  `fleet-jarvis voice --install`, or the installer's new question. Screen on, app open only.

### Fixed

- **A fleet codex session stopped on "Background server has incompatible feature settings".**
  codex's shared background server updates itself, so it can run a newer codex than the one
  on PATH, and every session of the older one then asked whether to restart it (#30). Fleet
  codex sessions now start with `--no-daemon` where codex has the flag, and never restart the
  shared server; `CLAUDE_FLEET_CODEX_DAEMON=1` restores the old behaviour. A codex stopped on
  that dialog, or on 0.160's new folder-trust dialog, reads as need-you rather than ready (#27).
- **The phone signed you out every 15 minutes, in use or not** (#13). The window now slides
  with every request, survives a server restart and resumes on relaunch.
- **A sub-lead's card showed its own pane, not its team** (#20), and **a sub-lead was not
  nudged by its workers** — the most specific nudge setting now wins for a sub-lead, as it
  already did for a master (#22).
- **A cursor session read as working while idle** (#18): its busy pattern matched any glyph
  where cursor's spinner is braille.
- **A conversation sent to the background vanished from the fleet.** Claude Code's
  `/background` (or ← into its agent view) carries a conversation on under a new session id,
  in a process its daemon started earlier with *another* session's environment. The fleet
  kept showing the old conversation, frozen, on the grid, in `fleet-read` and on the phone,
  while the live one's rows went to whichever fleet had started the daemon. The new id now
  takes the slot its old transcript hands it (`continued-in`). The readers follow that line
  too, and a backgrounded session nobody hands off claims no slot at all. The hook now logs
  each silent exit and each record it removes to `<fleet dir>/hook-debug.log`.
- **Hibernation slept a backgrounded conversation on its predecessor's clock, then woke the
  predecessor.** The pane of a conversation sent to the background still says it is in the
  *old* id. So `fleet-hibernate` and the governor dated the slot by a transcript that had stopped
  two days earlier, slept it as idle while the live conversation was six hours old, killed
  the background process running it (its daemon is a child of the pane), and wrote the old id
  into the asleep marker, so the wake resumed a two-day-old conversation. The idle clock,
  the marker and `fleet-restart`'s resume now follow `continued-in` to the newest
  conversation. A conversation a live background process is running is never slept
  (the governor's log says so). A wake from a marker written before this resumes the
  successor. Every dry run had also been deleting the live id's record, which is what removed
  the record the readers above had to learn to read around.
- **Notifications had never been turned on**, because nothing asked. After an unlock the
  installed app now offers *Turn on notifications* with one tap, and `fleet-phone` reports
  `notifications: not set up` until a subscription exists.
- **Apple refused real pushes with HTTP 403.** The VAPID subject defaulted to
  `mailto:ghostfleet@<host>.local`; it is now the server's https origin, and a push service's
  refusal reason is logged instead of discarded. Restart `fleet-serve` to pick it up.
- **A lead could approve a worker's tool call.** `fleet-answer` and the `fleet_answer` MCP
  tool pressed any key into any pane, a permission dialog included. Now, when the pane is
  showing one (claude, codex or opencode), an approving key is refused unless
  `--human-approved` is passed — a flag the MCP tool cannot set — and the refusal prints the
  dialog: the tool and the exact command. Declining still works. Jarvis's question quotes
  the same dialog, and its owner's yes is what lets the approval through; the phone, where
  the owner taps the answer, is unaffected. Needs a **new** Claude session to reach the MCP
  server (see CLAUDE.md, "Deploying a change").
- **A worker could merge its own PR.** `gh pr merge` (and the GitHub MCP merge tool) from a
  session in a linked worktree is now refused by the PreToolUse guard; the lead merges.
  Re-run `./install.sh` to widen the guard's matcher to Bash.
- Both of the above are **settings**, off by default: *workers can merge* and *agents can
  approve tool calls*. Turn either on for a project (`fleet-project set <project>
  workers-merge on`, or the grid's `,` page) or for one worker that is the sub-master of
  its task (`--session <worker>`); its siblings stay blocked, `fleet-rename` carries the
  override and `fleet-stop` clears it. A worker cannot turn them on for itself, and Jarvis
  ignores both. Every refusal names the setting that would allow it.
- **A phone answer could land as a chat message.** The phone answered the prompt it had
  drawn from its last pane poll; if that prompt was answered at the desk or timed out in
  between, "1" and Enter went into the composer as a turn. The answer now carries the
  prompt's fingerprint (kind, tool, command, options, from `/api/pane`), and
  `fleet-answer --expect` re-captures just before sending and refuses "the prompt changed"
  otherwise. An answer with no prompt on screen is refused. The phone's answer sheet shows
  the prompt it is answering. **Relaunch the installed app** (client v47): an older one
  sends no fingerprint, and its answers are refused with a message saying to reload.

### Changed

- **Jarvis and `fleet-shots` are experimental, and off unless you turn them on**
  (docs/jarvis.md "The switch"). `fleet-experimental list | enable <f> | disable <f>`, or the
  Experimental section of the settings page; `fleet-jarvis enable|disable` are aliases. A
  machine that already uses `fleet-shots` (its `<fleet dir>/shots` exists) resolves to on;
  off, every `fleet-shots` subcommand refuses and says how to enable it (`--help` still works).
  For Jarvis, a machine where it is already set up resolves to on and keeps working with no
  action; a new install is off. Off means gone: no band, screen or talk button on the phone (the play button and
  Kokoro stay), every `/api/jarvis*` route a 404, no card for its project, no wakes, its
  guards no-ops, and its session stopped with its conversation kept — enable resumes that
  same conversation. `install.sh` asks about whisper only once Jarvis is on.

## 0.4.0 — 2026-09-24

**This release is about sessions that outlive their process.** A session used to be exactly
as durable as the process running it: type `exit` and the card went with it, update Claude
Code and you had no way onto the new binary that did not lose the fleet, rename one and its
conversation could no longer be found, and forty idle sessions held the memory of forty busy
ones. Each of those now ends the *process* and keeps the *conversation*, and the card stays
on screen saying so — asleep, exited, or back. The phone client was rebuilt screen by screen
alongside it, and a first install on a machine with nothing on it now either works or says
exactly what is missing.

Nothing in a config file changes shape: the projects file is read exactly as before, and
every new field has a default that means "what happened before". A handful of commands do
behave differently by default, and those are listed under **Changed** rather than buried.
Hibernation, the biggest new thing here, is **off** until you switch it on.

This entry also covers three changes that reached `main` after the 0.3.0 package was
published and so were in no release until now. They are cited by commit subject, as is
everything from before the repository was recreated; PR numbers below are the new
repository's.

### If you install one thing from this release

**`fleet-restart --all`, once, after you upgrade.** Nothing in this release reaches a
session that was already running: the hooks, the launch contract, the task queue, the
rename fix and the exit handling are all read when a session starts. This relaunches every fleet session onto
the current binary, each one resuming **its own** conversation by recorded id — never
`--continue`, which in a checkout with twelve sessions opens the newest conversation in the
folder for all twelve. A session that was mid-turn is told to continue; an idle one is not
prompted, because starting work nobody asked for is worse than a stale binary; one that was
waiting on you is relaunched, listed by name, and **not** prompted, since the question it
asked lives in the pane and not in the conversation. It writes a snapshot before the first
kill, restarts the session you ran it from last, and `--dry-run` prints the plan. It is also
the answer to every future "I updated Claude Code with the fleet running". ("Twelve sessions
in one checkout, and --continue could reach one of them")

### Upgrading

- **The phone client goes `ghostfleet-v24` → `ghostfleet-v45`.** (v24 is what the 0.3.0
  package actually shipped; its notes said v23.) Same caveat as every release: swipe the app
  away and relaunch, because reopening from the app switcher is a resume, not a navigation.
  The settings sheet shows which client is running. v25 is the first client with a build
  step, and a phone that somehow kept a pre-v25 shell does not degrade, it fails to start —
  relaunching is what fixes it.
- **An installed home-screen icon must be removed and added again, once.** The status bar
  is now opaque (`black`) instead of `black-translucent`, and iOS stores that style inside
  the web clip when you add it, so an existing icon keeps the old bar — and with it the
  unpainted band under the composer — however many times it relaunches. Re-adding it is a
  new client as far as the passkey is concerned, so it asks for an enrolment: run
  `fleet-serve enroll <client> --add` on the desk first. The same applies to a Chrome
  home-screen shortcut. (#11)
- **Hibernation is off by default.** `touch ~/.claude/fleet/hibernate.enabled` to switch it
  on; until then `fleet-hibernate` is a dry run that prints what it *would* sleep and
  `--apply` refuses.
- **Restart the fleet.** `fleet-restart --all`, above. Until a session restarts it runs the
  old hooks and the old contract — so a second task sent to it can still replace the first,
  which is the bug #15 fixes.

### New

- **A second task sent to a busy agent is queued as its own turn, not folded into the
  first.** Claude Code merges a message submitted mid-turn *into* the running turn, and the
  agent reads it as a change of direction — so task A was silently dropped for task B, while
  `fleet-send` said the prompt "will queue after this turn". It now really queues: traffic for
  a working Claude session waits in a per-session queue, and the turn-ending hook delivers the
  next one as its own turn once the composer is empty, carrying any `--reply-to` with it. A
  prompt you type by hand mid-turn is labelled to the agent as queued work rather than a
  replacement. The card says `queued: N` on the desk and on the phone. `codex` and `opencode`
  targets are unchanged, because nothing drains a queue for them. (#15)
- **Hibernation: give the memory back without losing the conversation.** Parking a session
  stopped its tokens and left its process exactly where it was — measured at ~350 MB each
  whether it is thinking or has sat at a prompt for weeks, and 64 of them held 21.75 GB on
  a machine 39.6 of 40 GB into swap while `fleet-pause` reported "idle, zero consumption".
  `fleet-hibernate` ends the process of a session idle past a threshold (48h by default) and
  keeps its conversation; opening its card wakes it by resume-by-id, to a ready prompt in
  about 0.6s at any transcript size. The governor can do it under memory pressure, oldest
  idle first. It vetoes anything it cannot prove is safe — unsent text in the composer, a
  folder with no trust record, a session whose live conversation it cannot establish — and
  it never sleeps a lead (`master`) on a rule: only `fleet-hibernate --apply master -s
  <fleet>` does. A slept session is a card that says `☾ asleep` with `⏎ wakes`, on the desk
  and on the phone, and the new-session screen lists the checkout's asleep and exited
  sessions so you can reopen one from there. (#2, #3, #5, #8, #10, #14)
- **Typing `exit` no longer takes the card with it.** The pane is held, the card stays and
  says `✗ exited` with `⏎ resumes`, and entering the session brings the conversation back.
  `fleet-restart --reopen <session>` does the same from anywhere. ("Typing exit took the
  card with it, and the conversation had nowhere to be seen")
- **`ghostfleet demo` works on a machine that is not the one it was recorded on.**
  `fleet-demo` builds the profile the README opens with — three throwaway repos under
  `~/gf-demo`, named `acme-api`, `acme-web` and `toolbox`, so the fleet you get is the one in
  the pictures. On the phone the demo is hidden as soon as you have real projects, and shown
  in full while it is all there is. ("A first run that shows the product instead of an empty
  screen", "Hide the demo fleet from a real phone, and give the phone client a route into
  it")
- **One install for everything `^N` needs.** The installer (`npx ghostfleet-cli` and
  `./install.sh`) offers Claude Code and Neovim + LazyVim beside tmux and jq; both are
  optional, and `--yes` takes everything. `^N` on a machine with no editor now says so and
  how to fix it, instead of `returned 1`. And `c` on the `+ add project` card, in the folder
  browser and on the first-run screen clones a repo (a URL or `owner/repo`) and registers it
  as a project. (#9)
- **Workers are disposable.** A new task is a new session: `fleet-inbox` lists finished
  workers whose sessions are still live, each with the `fleet-stop --reclaim` that retires
  it, and `--reclaim` now works straight after a squash merge instead of calling the branch
  unpushed for up to ten minutes. (#16)
- **The phone's cards stopped being a picture of a card.** They were the TUI's box art at a
  measured font size — ~210px to state three facts, and the branch lost characters the
  moment a card had a PR. They are native cards now, the agent's last line is readable, and
  the grid's footer of key-letter verbs became a `⋯` sheet in the header, so at 390px the
  grid shows five of nine sessions where it showed three. Verbs that act on one card live in that card's sheet,
  which names the session before it offers anything destructive. Screen changes slide in the
  direction you went, behind `prefers-reduced-motion`. ("The card stops being a picture of a
  card", "The title of a card was the one place a tap did nothing", "The grid spent a third
  of the screen on controls and showed three of nine cards", #6)

### Changed

- **`fleet-send` to a working Claude session queues instead of pasting.** `--now` keeps the
  old paste-into-the-running-turn behaviour. The queue moves with `fleet-rename` and is
  cleared by `fleet-stop`. (#15)
- **`fleet-send` refuses a worker whose task has shipped**, and points at `fleet-spawn`.
  Shipped means a linked worktree that finished a turn since it started, with no open PR,
  and either a merged PR or a clean tree even with `origin/HEAD`. `--anyway` (MCP:
  `anyway: true`) sends it regardless; a same-PR follow-up, a session that has not finished
  a turn, a `--reply-to` question and the master always go through. (#16)
- **`fleet-spawn` refuses to reuse a worktree whose session is busy**, rather than starting
  `<name>~2` next to it — which is what `--reuse` already did. (#16)
- **`interrupted` is yellow, not red.** Red is reserved for `need-you`, the one status that
  means a human must act now. ("interrupted is a warning, not a failure")
- **A session's state record follows its current name.** The hook reads the pane's session
  name on every event instead of the name it was launched with, and records gain a `pane`
  field. Additive; nothing reads it that did not before. (#13)
- **`--json` gains `asleep` and `exited`** beside the status, and `queued` with the count of
  waiting prompts. `STATUSES` is still the same nine. (#8, #15)
- **The installer arms the repo's pre-push hook** when run from a clone, by setting
  `core.hooksPath`. A `hooksPath` already pointing somewhere else is reported and left
  alone. ("The guard was one forgotten command away from being decorative")
- **Building the phone client from a clone needs node 20.19 or newer** (vite's floor), and
  the installer says so before it starts instead of failing inside vite. The published
  package ships the built client and still runs on node 18. `cf-sync` prefers pnpm and falls
  back to npm. (#12, "A rewrite would spend the debugging; one screen at a time does not",
  "Two scars from the build work, and pnpm without making npm a trap")

### Fixed

- **A first install on a bare machine reported success and installed nothing.** On a fresh
  Ubuntu 24.04, `./install.sh --yes` exited 0 having linked zero commands, with a false
  `✓ claude installed` and a list of next steps that did not exist. It now installs node, jq
  and tmux, stops on the one thing it cannot, and names every missing prerequisite in one
  block with one command. (#12)
- **A renamed session lost its conversation.** The name was captured at launch, so after a
  rename `fleet-read` said "no transcript yet", the phone's chat said "No messages yet", and
  hibernation vetoed it for having no conversation id. `fleet-rename` now moves everything
  keyed by the name — the record, the markers, the tabs, pending reply-to markers — from the
  CLI, MCP and the phone alike, not only from the grid. (#13)
- **The phone's bottom band.** On iOS 26 an installed web app with a translucent status bar
  is drawn under the bar but sized to the screen *minus* it, so the bottom strip was outside
  the web view and no CSS could reach it (WebKit bug 301108). The bar is opaque now; the
  colours are unchanged. This is the change that needs the icon re-added, above. (#6, #7,
  #11)
- **Face ID asked twice.** The prompt is an app switch, so the page came back before the
  token it produced had arrived and re-locked itself; and separately, a deployed update
  waited for the app to *unlock* before reloading, which is exactly the transition that
  costs a passkey. Both are fixed. ("Returning from the Face ID sheet locked the app that was
  unlocking", "A Face ID that bought one second of app, and an inset paid for twice")
- **The phone scrolled back to the top every five seconds**, because the grid rebuilt its
  scrolling container on every poll. It keeps the container now. ("The grid rebuilt its
  scrolling container, so the reader had to be rescued")
- **iOS zoomed the page when you tapped the message box**, which read as the chat
  overflowing sideways; nothing overflowed. ("iOS zoomed the page when you tapped the message
  box")
- **The chat had a 1.4px gutter**, and the session header wrapped to three rows at 390px.
  ("The chat had 1.4 pixels of gutter and a column of nothing opposite", "A row that may wrap
  will wrap, and this one wrapped three times")
- **A wake that had worked was about to report failure** and leave the asleep marker over a
  running session, because readiness was read from a footer phrase that permission bypass
  changes. It is read from the composer box now. (#5)
- **`fleet-shots serve` crashed on a stranger's `manifest.json`** in the directory it
  served, instead of skipping it. ("One stranger's file must not take the whole review server
  down")
- **`fleet-send --reply-to` promised a direct reply that could not arrive** across two
  profiles, so the asker waited instead of draining its inbox. It now says which path the
  answer will take. ("A reply that cannot arrive must not be promised")

### Safety

- **The name guards read who a commit is from**, not only what it says: author and committer
  in the pre-push hook, every commit in the suite's sweep, and a CI job that reads a PR's
  title and body before GitHub composes them into history. ("Check who a commit is from, not
  only what it says", "The PR body is the one piece of text that reaches history unread")
- **An image in the docs showed a real fleet**, past every guard, because every guard skipped
  binaries. ("A figure nobody looked at, showing a real fleet, in the docs the whole time")
- **A worktree's `node_modules` link could be committed**, because `node_modules/` matches
  directories and git records a symlink as a file. ("A trailing slash let a worktree's
  node_modules link into history")

### Known

- **The phone client carries a diagnostic beacon**, on by default: a handful of requests
  under `/__diag/…` to your own `fleet-serve`, which logs their paths. Nothing leaves your
  machine. It exists to settle which of two stories the request log tells about a re-lock,
  and comes out once it has; turn it off with `localStorage['gf.diag'] = '0'`. (#1, #4)

## 0.3.0 — 2026-09-18

**This release is about proof.** 0.2.0 taught the phone to survive a real device; this one
is mostly about not having to take an agent's word for anything — what it changed, whether
the page it built actually renders, whether a second model agrees, and whether a name that
should never have left this machine is about to.

Nothing here is breaking. No config file changes shape, and every new field has a default
that means "what happened before". The phone client goes `ghostfleet-v21` → **`ghostfleet-v23`**,
and the same caveat as last time applies: swipe the app away and relaunch, because reopening
from the app switcher is a resume, not a navigation.

### If you install one thing from this release

**`git config core.hooksPath .githooks`.** One command, per clone. It arms a pre-push hook
that refuses to publish a withheld project or client name — from the tree, from a *file
name*, from a commit message, from the branch name, or from a blob added and deleted inside
the same push. It exists because the sweep that was supposed to prevent this reads the files
git tracks, which is the tree you happen to be standing in: 37 branches were live on a public
remote carrying names that were on neither integration branch, with every suite run green
throughout. (#134)

### New

- **`fleet-shots` — photograph a flow and review it one step at a time.** Give it a flow
  file (`goto`, `fill`, `click`, `waitFor`, `expect`) and it drives real Chrome, screenshots
  each step, records the requests the page actually made, and writes a run you open in a
  local server. The review is a **stepper**, not a scrolling list, because a list of five
  screenshots gets skimmed: approve, changes or skip, one at a time, with a rail to go back
  to the one you were unsure about. `changes` deliberately does not advance — the step you
  are rejecting is the one worth writing a note on. A step the run itself flagged clears
  only with a verdict **and** a reason, so a click cannot launder a measured failure, and
  `fleet-shots --check <dir>` exits non-zero until it is genuinely reviewed. (#132, #133)
- **`fleet-review` — ask a different model to read the diff.** A session grading its own
  work is the author marking their own paper. This hands the diff to an installed CLI that
  is *not* the one running, names which model answered, and **refuses rather than faking it**
  when no other agent ships a non-interactive review — an agent with none says so and exits
  non-zero, because prose that looks like a review is worse than no review. (#129)
- **Your own terminal and editor belong on the stack.** `Ctrl-t` and `Ctrl-n` are now one
  per folder rather than one per press, and both are stackable beside the agent. Tabs are
  sessions, so they appear on the stack screen grouped under the session they came from.
  (#128, #130)
- **A worktree gets a teardown**, since it already had a setup hook. (#125)
- **The agent column cycles**, and now says so — a ring drawn as a radio button reads as a
  dead key, so it shows its position. (#127)

### Fixed

- **The phone lost your place in a conversation.** Restoring a scroll position re-read
  `scrollTop` after assigning it so the DOM's clamp would win — right once layout has
  settled, wrong while it is still happening. A rebuilt list measures shorter for a frame,
  the request clamps to 0, and writing that back destroyed the only record of where you
  were reading. One short frame and the place was gone for good, which is why it read as
  "sometimes forgets". It had also been failing its own test one run in three for weeks,
  and `prepublishOnly` runs the suite — so it was quietly killing a third of all releases.
  (#139)
- **`fleet-look` left a headless Chrome behind on every call.** Closing the browser kills one
  of its ten processes; it is now asked to close. (#118)
- **A tab could beget tabs**, because a tab is a session and the origin was only resolved
  conditionally. (#128)
- **A `+` session name is tmux target syntax, not a name** — `has-session` says yes while
  `display-message` answers for a different session entirely. Every reader targets a bare
  name now, and tab names start with `_` so they cannot be read as an expression. (#120)
- **The projects card named the configured agent as though it were the running one.** (#126)
- **The stack screen had mouse tracking on and never read an event.** (#123)
- **An apostrophe truncated the contract to a fifth of itself** and typed a word into every
  session it reached. (#108)
- **The composer grew with the reader's text until send was under the keyboard.** (#98)
- **A `grep` that matched could read as a failure** under `pipefail`, on one runner only:
  `grep -q` closes its input on the first match, the writer takes SIGPIPE, and 141 becomes
  the pipeline's status. The suite now sweeps itself for the shape. (#111)
- **A daemon is parked before the machine dies, not just before the budget does**, and a
  daemon that cannot be reached is reaped rather than left holding a port. (#133)

### Safety

- **Nothing ships that has not been looked at.** `prepublishOnly` ran the suite, but the
  suite read `git ls-files` while `npm pack` reads the working directory — so an untracked
  file inside a published directory reached the registry unswept. The release now asks npm
  what it will ship and reads *that*, including file names and anything shipping that git
  does not track. (#134)
- **A real tailnet address and a live link were in a fixture.** (#103)
- **A subagent is refused where a fleet exists**, not only where the session is already in
  one. (#122)

## 0.2.0 — 2026-08-27

**The phone client stopped being a viewer.** In 0.1.0 it showed you the fleet and let you
answer a prompt. It now tells you when something needs you, reads a message aloud properly,
renders what an agent actually wrote, and takes a photo from your camera roll to a worker.
Most of the rest of this release is the phone learning to survive a real device — a real
text size, a real keyboard, a real rotation.

Nothing here is breaking. The TUI is unchanged except where noted, no config file changes
shape, and every new field has a default that means "what happened before".

### If you install one thing from this release

**The phone must refetch to get any of it.** The shell is served cache-first, so a phone
that already has the app paints the client it cached and revalidates behind it — which is
indistinguishable from an upgrade that did nothing. On iOS, reopening from the app switcher
is a *resume*, not a navigation: swipe the app away and relaunch it. The settings sheet
shows the running client version, which is the fastest way to tell whether you got it:
0.1.0 shipped `ghostfleet-v4` and this one ships **`ghostfleet-v21`**.

### New

- **Push notifications to the phone** for the two events worth interrupting you: a session
  that needs you, and a session that has an answer. A bell, not a feed — one notification
  per burst, and nothing at all while you are looking at the phone. The payload carries a
  state and a name and never transcript text, and `fleet-serve push --detail anonymous`
  reduces it to a count, because a project name is a client name and a lock screen is
  readable by whoever is holding the phone. Setup is in
  [docs/OPERATIONS.md](docs/OPERATIONS.md). (#83)
- **Send a photo from the phone.** A camera beside the composer; the path the photo lands at
  appears in the box before you send, so what reaches the agent is an ordinary prompt that
  names a file. `claude` and `codex` both read images from a path — measured — and the
  composer warns you when you aim one at an `opencode` worker, whose answer depends on its
  model. The original bytes are uploaded and converted **here**, so an iPhone's HEIC is not
  a problem the browser has to solve. (#86, research in #73)
- **Any message can be played aloud**, not just the newest. Tap a bubble to reveal a play
  control; tap another and it moves. A voice picker and a speaking rate live in settings.
  (#78, #82)
- **The Projects screen is tabbed by profile** — `all`, then one per profile, derived from
  your projects file rather than hardcoded, with a `need you` count on a tab that has one.
  Card numbers are unchanged by the tab you are on, because that number is the same one
  `Ctrl-f` counts. (#76)
- **A thinking indicator.** Three dots while a session is working, so the gap between your
  prompt and the answer stops looking like a send that failed. (#80)
- **Pick a project's agent from a screen.** Its master can run `codex` or `opencode`
  instead of `claude` — the plumbing existed and the only way to reach it was editing
  `~/.config/ghostfleet/projects` by hand. It is now a picker on the phone (both for a new
  project and for one that exists) and an `AGENT` column on the TUI's `,` page. Only agents
  actually installed are offered, and each option says what choosing it costs: there is a
  measured capability matrix in
  [docs/multi-agent-sessions.md](docs/multi-agent-sessions.md). (#88)
- **`codex` and `opencode` sessions get the `fleet_*` tools.** The installer registers the
  fleet's MCP server for all three agents now, so a non-Claude master can list the fleet,
  send to a sibling and spawn a worker from a tool call rather than only by running
  `fleet-*` in its own shell. Two things that does *not* buy, both measured rather than
  assumed: **MCP gives tools, hooks give push events** — a codex session can call the fleet
  and still cannot tell it anything, so no inbox row and no master woken — and codex starts
  its MCP server with a **scrubbed environment**, so from codex every call has to name the
  project (`fleet_list(project: …)`) where the identical call from opencode resolves its own
  fleet. `fleet-agent caveat` prints both, and the pickers show it beside the option. (#89)
- **A tablet gets more than one column**, and rotation is no longer pinned to portrait. The
  card is a fixed block of characters, so a wider viewport gets more cards — the same
  arithmetic the TUI does. Phones are one column at every text size, unchanged. (#78)

### Changed behaviour

- **The read-aloud names identifiers instead of spelling them.** A 40-character sha used to
  take about fifty seconds to read out one character at a time; it is now "a commit". Counts,
  PR numbers, versions, percentages and durations survive untouched, because those are the
  numbers you act on. (#72)
- **An assistant's message is rendered, not shown as its source.** Bold, code, links, lists
  and headings were arriving as literal `**` and backticks. Card preview lines are stripped
  rather than rendered — a card is one truncated line, and half a bold inside an ellipsis is
  worse than plain text. (#72, #86)
- **The speaker moved off the composer** and onto whichever message you tapped. The number
  of visible play controls is the same — one — but it is now attached to the message you
  want rather than always the newest. (#78)
- **`fleet-serve` accepts a larger body on one route only.** The photo endpoint takes 9 MB;
  everything else still takes 1 MB. A photo over 6 MB is refused with a message that says
  6 MB. (#86)

### Fixed — bugs you may have hit

- **The phone scrolled sideways and clipped its own controls.** At larger Dynamic Type sizes
  the session bar grew past the width of the screen, and once the page could scroll
  horizontally *every* screen showed a clipped right edge — the send button rendering
  `senc`, the `⋯` half off the edge, the whole app displaced when a sheet opened. The chrome
  is sized in pixels now and the page is forbidden to scroll sideways at all. (#79)
- **Every list lost your place on the 5s poll.** The pane and the chat remembered where you
  were; the projects and grid card lists did not, so a poll landing while you were scrolled
  down threw you back to the top. (#72)
- **"Load 20 older" threw you to the top of the conversation** — the exact thing it exists to
  prevent. (#72)
- **The composer did not grow with the text.** A three-line message showed one line and a
  sliver of the second, because the box was rebuilt from your draft on every poll and never
  re-measured. (#79)
- **A worker's "I am done" nudge could be silently dropped.** The hook looked for the input
  box by scanning the whole pane for a `❯`, which matches every submitted message still on
  screen — and answered "safe to paste" for a pane with no input box at all, such as a shell
  tab. A refusal now defers and re-checks instead of vanishing, and anything undelivered
  leaves a marker. (#77)
- **The iOS keyboard still pans the page**, and that is now deliberate rather than
  unexamined. When you focus the composer, Safari scrolls the page to reveal it, because the
  keyboard is not part of the dynamic viewport. An attempt to hold the layout still against
  that landed and was reverted inside this release — **it never reached a published version,
  so you cannot have hit it** — but it is recorded because of how it failed: on a real
  iPhone it pinned the composer to the *top* of the screen with the transcript black
  beneath it, while passing a completely green suite. No desktop engine pans the way Safari
  does, so the tests were measuring the client's reaction to a fake. The reasoning is kept in
  [docs/mobile.md](docs/mobile.md) so the next person to try does not repeat it. (#81, #85)

### For contributors

- **A support stance, issue forms and `CONTRIBUTING.md`** — one person, no SLA, features
  often declined, said plainly so a later "no" is cheap to say and fair to receive. The bug
  form asks for your OS and `tmux -V` before it asks what broke, because nearly every
  expensive bug here has been environmental. (#74)
- **The suite refuses a client version that is not above `main`'s.** Three merges in one day
  numbered in parallel and `main`'s client version went *backwards*, which on a cache-first
  shell means every phone that already has the app silently ignores the update. (#87)
- The suite also measures the phone's layout in a real headless browser now — no sideways
  overflow on any screen, at two widths and six text sizes. (#79)
- **The comments stopped naming real projects, and the published tarball is what makes
  that a release note.** Fifty-six comment lines across thirteen files cited the case that
  produced a fix by naming the project it happened in, and **twenty-four of those were in
  `bin/`, `hooks/` and `mcp/`** — the directories npm actually ships, so every install
  carried them. They cite the failure now and use `web/fixtures`' own demo names, which a
  reader can open; every measurement in them survived, because what the comment teaches is
  the shape rather than the label. This stops future distribution and recalls nothing: the
  0.1.0 tarball is unchanged, and history is deliberately untouched because #75 measured
  that rewriting it would not remove the blobs anyway — GitHub still serves them from PR
  head refs, and there is a live fork. A rule in `CLAUDE.md` and a check over every tracked
  file keep it that way, and the check stores its list as salted one-way digests: a helper
  holding the names would publish exactly what it exists to remove, in the worst form —
  one machine-readable roster. (#90, #75)
- **The phone harness reproduces its own CI failures on a fast machine.** `main` was red on
  macOS and green on ubuntu for the same commit; the cause was a test firing *half* a
  gesture — a `pointerdown` with no `pointerup`, which is a long-press in the making — which
  armed a confirmation half a second later on a screen the test had already left, where it
  showed up as somebody else's failure three sections away. `GF_SLOW_MS=<n>` adds latency to
  every fetch in the harness and reproduces it in twenty seconds; inert when unset. No
  production code changed, and the app's behaviour was correct throughout. (#92)

## 0.1.0 — 2026-08-22

First published release. The fleet, the TUI, the stack view, the MCP server and the phone
client as a viewer.
