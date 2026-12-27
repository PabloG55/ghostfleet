// web/src/sw.js — enough offline to show the last state rather than a blank page. The source:
// what is served is web/sw.js, which the build writes from this file (see the next block).
//
// Two strategies, because the two kinds of request fail differently:
//
//   the app itself (html/css/js/icons/fixtures) — CACHE FIRST. It changes when
//     fleet-serve is redeployed, never between one glance and the next, and it must
//     paint on a train. Revalidated in the background so the next open is current.
//
//   /api/* — THE NETWORK'S, AND NOTHING OF IT IS KEPT. It used to be network first with the
//     last good answer kept in Cache Storage as a fallback, a choice made before the app had a
//     lock: every list, grid and transcript the phone had read sat there in plain text, readable
//     on a locked phone until the next version. What survives a launch now is the last project
//     list, sealed under a key only a live session is given (web/src/listcache.js); what an open
//     screen keeps while the network is gone is kept in memory (web/ui usePoll), and says so.

// ── THE VERSION IS STAMPED BY THE BUILD, AND NOBODY BUMPS IT BY HAND ANY MORE ──────────
// `const VERSION` below is a placeholder. scripts/build-client.mjs writes web/sw.js from this
// file with the placeholder replaced by `ghostfleet-v` and the first 12 hex of a sha256 over
// this file and the bytes of every other file in SHELL (lib/client-build.mjs stampOf). So:
//   - a deploy whose client bytes changed ships a worker whose bytes changed, and a phone takes
//     the new client exactly as it took a bumped one: install() fills a cache of a new name and
//     activate() drops the old one;
//   - a deploy that changed nothing ships identical bytes, and no phone refetches anything;
//   - a change to this file's own logic edits this file, and the stamp moves with it.
// WHY IT STOPPED BEING HAND-WRITTEN. Up to v168 every client change edited this line, re-pinned
// a CLIENT-HASH comment, and committed the rebuilt phone.js, phone.css and preact.js. Any two
// branches that touched the client therefore edited the same lines of the same files, and the
// second to land always conflicted: a rebase, a rebuild, a re-pin and another CI round, 30 to
// 70 minutes each, and two branches once took the same number within the hour. The build
// already ran wherever the client leaves the repo (cf-sync, and prepublishOnly before a
// publish), so the committed copies were a third build whose only product was the conflict.
//   THE NAME IS NEW. `ghostfleet-v` + hex was never a name before (v1 to v168 were all digits),
// so the first stamped deploy moves every phone off its v16x cache; push.js finds the cache by
// that same prefix.
// The history below is kept as history: what each hand-numbered version changed, and why a
// version that did not move was a deploy that did not land.

// BUMPED WHEN THE CLIENT CHANGES — v20 can send a photo: a camera beside the composer,
// the original bytes up to the Mac, and the path it comes back with dropped into the box
// where you can see it before you send. An older client has no camera at all, so the
// feature is simply absent there rather than broken.
//   v19 STOPPED TRYING TO OUT-MANOEUVRE THE iOS KEYBOARD: the shell is 100dvh again and
// Safari pans as it likes. v18 put the client version back above the one already deployed.
// Neither left a line here, and this is that line — a gap in this block is
// indistinguishable from a version that changed nothing.
// v17 is the first client that can be NOTIFIED: it adds
// the push handler, the notification tap, the rotated-subscription repair and the settings
// section that turns it on. A phone on an older client has no push handler at all, so a
// subscription taken out by any means would deliver pushes to a worker that shows nothing —
// which on iOS is how a subscription gets revoked. This is therefore a bump where the OLD
// client is not merely stale but actively harmful, and the settings sheet says which one you
// are on.
//   v17 SKIPPED v16 BECAUSE THIS BRANCH ALREADY HELD IT, and this is the branch — so the
// numbers land out of order, which costs nothing: the value is a cache key, not a sequence.
// v16 made the shell follow the VISUAL viewport, so that opening the keyboard would not
// leave the browser scrolling the page around a composer it had covered. SUPERSEDED BY
// v19, which took it out again: on a real iPhone it pinned the composer to the top of the
// screen with the transcript black beneath it. Left here rather than deleted, because the
// next person to meet the iOS keyboard should find out that this was tried. Its other
// half — the bottom safe-area inset collapsing while the keyboard is up — is
// the kind you feel on every message you type.
// v15 drew the speaker icon instead of pasting an emoji of one (#82) and left no note here;
// this line is that note, because this block is the record of what each version changed and
// a gap in it is indistinguishable from a version that changed nothing. v14 says when a
// worker is thinking, so a sent prompt going quiet stops reading as a send that failed.
// v13 stops the phone clipping itself: the send button rendering "senc", the ⋯ half off
// the right edge, the page sliding sideways when the sheet opened, and a card grid whose
// track was a character wider than the screen. An old client keeps every one of them, and
// they are the kind you live with rather than report twice. v12 lets any message be played
// rather than only the newest, picks a voice, and unpins rotation so a tablet gets more
// than one column. (v12 and v13 both used to carry v13's sentence: a version comment
// rebased onto itself in #79 clobbered #78's line and left the duplicate behind. A history
// that describes the wrong release is worse than none, so it is corrected here — again,
// because the merge that brought v17 in restored the duplicate along with it.)
// v11 puts profile tabs on the Projects screen, so a
// phone on the old client cannot separate work from personal at all. v10 renders an
// assistant's markdown instead of showing
// its source, and adds a FILE (md.js) to the precache list, which is the version bump that
// matters most: an old shell has no md.js in its cache, so a phone that does not refetch is
// a phone whose chat cannot load. v9 stops the read-aloud spelling out shas, UUIDs,
// timestamps and paths, and stops every list losing the reader's place on the 5s poll: a
// phone that keeps the old client keeps the old voice AND keeps being thrown to the top of
// its own project list. v8 makes the running version VISIBLE on the device,
// because three rounds of "is the fix live?" were spent inferring it from a server log.
// If the settings sheet shows no `client` line at all, that IS the answer: the client is
// older than v8. v7 makes the client take a new one by itself: app.js
// reloads on `controllerchange`, so one cold open picks up a deploy instead of two. This
// is the last version anybody should have to install by hand. v6 stops the 5s poll while
// you are typing, and that was
// v14 adds the working indicator to the chat: a phone on v13 shows a sent prompt going
// quiet, which is the exact complaint, so an unbumped deploy of it is invisible.
// the bump that matters most so far: without it a phone keeps a client whose keyboard
// closes every five seconds, and the fix is invisible until the shell is refetched. v5
// renames every fixture: the demo data used to be real
// project and session names, which is fine in a private repo and not in a public one. v4
// rebuilt the session screen as a chat (a composer, a shell that owns the viewport,
// history-backed back, speech) and added two fixtures. v3 added the pane view, which was a
// new file (ansi.js) and a new default for that screen. The rule below is why the bump is not
// optional and why forgetting it is worse than shipping nothing. The shell is served
// CACHE-FIRST, so a phone that already has v1 paints the old app.js on the first open
// after a deploy and only revalidates behind it — which for the two fixes in this version
// (same-origin detection, and the enrolment code) means the first look after deploying
// still shows a fixture fleet with no way to enrol. That is indistinguishable from the fix
// not working. A new name means install() refetches the shell and activate() drops the old
// cache, so the next open runs the new code.
// (A CLIENT-HASH comment sat here up to v168, pinned by the suite to the bytes of everything
// precached, so that a client change could not ship without a bump. The stamp is that pin made
// by the build instead of pasted by a person: it cannot drift, so there is nothing left to pin.)
// v85 is one client for several machines: a project addressed `<name>@<host>` lives on a
// paired fleet-serve, its tab and its row say which machine, a machine that does not answer
// is a card saying since when, and the settings sheet lists the machines and unpairs one.
// v21 puts the project's agent on a screen: the 4th column of the projects list has been
// read by bin/ghostfleet for a while and nothing could WRITE it, so "the master cant be
// selected as open code or codex" had no answer that was not a text editor.
// v23 is the composer: its buttons no longer grow with the reader's text size (which had
// wrapped `send` onto a 148px line under the text box, where the keyboard covers it), a
// node the app has discarded can no longer write back into the draft it was cleared from,
// and the two renders that fired on timers now wait for the keyboard. Every one of those
// is invisible until it is on a phone, which is the case this bump exists for: the shell is
// cache-first, so a device that already has v22 goes on running it.
// v24 is the reader's place: restoring a scroll position re-read scrollTop after assigning
// it so the DOM's clamp would win, which is right once layout has settled and wrong while
// it is still happening — a rebuilt list measures shorter for a frame, the request clamps
// to 0, and writing that back destroyed the only record of where the reader was. It read as
// "sometimes forgets" because one short frame was enough to lose it for good.
// v32 HIDES THE DEMO FLEET. `ghostfleet demo` registers three throwaway projects in a
// `demo` profile, and the Projects screen is the only surface anywhere that merges
// profiles — so on a real phone they sat in the same list as real work. They are hidden
// now once there is real work to hide them from, and shown in full when they are all there
// is, which is the new user who followed the README. An older client DEGRADES rather than
// dies: it keeps mixing the demo into the list, which is precisely the complaint this
// version answers and is invisible from the server log, so the bump is what makes the fix
// reach a phone that already has the client before it.
//   THE NUMBER IS ONE ABOVE WHATEVER SHIPPED, and that is the whole rule — not a number
// chosen on a branch. This change has been rebased past three releases while it waited,
// and each time the bump it was carrying had already been spent by something else. Two
// branches that both bump the same number produce one name for two different clients,
// which is precisely the drift the pin exists to catch: the phone keeps the cache it has,
// and the only symptom is a fix that never arrives. So on every rebase this is re-derived
// from the version already on the branch below, never incremented again on top of itself.
// v28 IS THE SESSION HEADER: six controls that wrapped to three rows and 80px, the ⋯ alone
// on the last one, become one row of 43px. The fleet chip moved onto the detail line under
// the name, and the bar shrinks instead of wrapping — so the project is what gives and the
// name, the chat/pane toggle and the ⋯ keep their size. An older client keeps the three-row
// bar, which costs 37px of an 844px screen on every session you open.
// v27 FINISHES THE FOOTER AND ADDS THE GESTURE. The nine key-letter buttons became six
// named touch targets with icons — the letters were muscle memory borrowed from a keyboard
// the phone does not have — and the per-card verbs moved behind `more`, into the sheet that
// names the session before it offers anything destructive. A swipe across the transcript
// now walks to the previous/next session, which is the phone's j/k.
// v26 IS THE REDESIGN: the cards stopped being a picture of the TUI's cards. Box drawing
// out, a surface with a status rail and one chip in, and the agent's last line given two
// real lines instead of one clipped at 28 columns — which is the line the app is opened to
// read. The toast also stopped landing on top of the composer. No new FILES, so an older
// client is stale rather than broken here; what it keeps is the screen this version exists
// to replace, which is invisible from the server log and is exactly why this bump is not
// optional.
// v30 IS THE SCROLL FIX, and it renames a precached file. The sessions list used to jump
// back to the top every five seconds — the poll interval — because the grid screen rebuilt
// its scrolling container on every render and a fresh element starts at scrollTop 0. The
// grid is a Preact screen now, so the container outlives the render and the reader's
// position is simply never disturbed. That port put both card screens in one bundle, so
// projects.js became screens.js: A PHONE ON v29 HAS NO screens.js IN ITS CACHE, and the new
// app.js statically imports it, so this is another bump where the old client does not
// degrade but dies — same shape as v25 and v10. Reported from a real iPhone, which is where
// it was always going to be reported from: no headless run scrolls a list and then waits.
// v29 IS THE FACE ID FIX. Returning from the Face ID sheet locked the app that was
// unlocking: the prompt is a system sheet, so the page goes hidden when it opens and
// visible the instant the face matches — before the assertion has crossed the network —
// and the handler that reacts to the app coming back asked `!haveToken()`, which is
// unconditionally true for the width of that round trip. It called lock(), which clears
// the token and redraws the lock screen over an unlock still in flight. A phone on v28
// keeps that, and it is the bug that stops the app being usable at all, so this bump is
// the one that matters most since v25.
// v31 STOPS iOS ZOOMING THE PAGE WHEN YOU TAP THE MESSAGE BOX. Safari scales the VISUAL
// VIEWPORT when a text control smaller than 16px takes focus. Nothing overflows and no box
// changes size — the page is simply magnified and pannable — so the right-hand side goes
// off screen and the send button is cut in half. Reported as "when you send a message the
// scroll left to rigth is eanbled", then precisely: "the chats still gets overflown when
// press on the text space", with a photograph of `send` clipped. The composer was 15px and
// every sheet field inherited body's 14px. A phone on v30 keeps it on every tap into a box.
// v34 MAKES `interrupted` YELLOW. It is the one status whose glyph and colour disagreed:
// it already wore ⚠, the warning vocabulary, over a failure colour. Red is reserved for
// need-you — the single state that means a human must act now — and an interrupted turn is
// a transient (the machine slept, the API hiccuped, a governor parked something). Worth
// noticing, not worth alarming, which is what yellow already means here for starting, at
// limit and unknown.
//   An older client DEGRADES rather than dies: it keeps painting the old colour, which is
// invisible from the server log and is the entire content of this change, so the bump is
// what makes it arrive at all.
// v33 IS THE CHAT, GIVEN THE ROOM IT WAS MISSING. "ther is alot of empty spaces that is not
// being used that makes the app feel compacted." Measured at 390x844: the chat's chrome is
// only 14.6% of the viewport, so it was never short of room — but its side padding was
// `.1em`, which at body's 14px is 1.4 PIXELS, so every bubble sat against the glass while
// the column opposite it was 54pt of nothing. 12px of gutter, 16px text (the readable floor,
// and the size #14 raised the composer to), 1.55 leading, and a speaker change now earns
// more space than the next message from the same speaker. The toast is clamped to two lines
// as well: a photo's toast carries a file path, wrapped to four lines, and took that height
// out of the transcript for 4.2 seconds — "the toast will block the chat".
// v41 ALSO MOVES BETWEEN SCREENS, AND SHOWS THE WAIT. The screens are a stack, so a transition
// that slides in from the right going deeper and from the left coming back says which way
// you went — which a static swap cannot. Directional and nothing else: no fades on cards,
// no stagger, transform and opacity only so it cannot cost a layout on a phone already
// polling every five seconds, and behind prefers-reduced-motion.
//   And a wait is now card-shaped. A skeleton rather than a spinner means nothing MOVES
// when the data lands: the placeholder already holds the final layout and the real cards
// swap into boxes the eye is resting on. Keyed on a NULL answer, never an empty one — an
// empty list is a real answer and belongs to the first-run path.
//   An older client is stale rather than broken here; no new files.
// v44 STOPS PAYING THE STATUS BAR BACK, AND MAKES THE BAR OPAQUE. v42 laid the shell out to
// 812 on an 812 screen and the device still showed the band — with the composer now cut off
// above it (sl812 cb775, and "there is still space but now it gets cut"). A box laid out and
// not painted is outside the web view: in iOS 26 standalone a black-translucent bar has the
// web view positioned at the top of the screen but sized to the screen MINUS the bar, so the
// bottom 53pt are not paintable by anything — WebKit bug 301108. The fix is the meta tag,
// not CSS: with an opaque bar iOS keeps its strip and the web view reaches the real bottom.
// The v42 rule is gone; the shell is still pinned. The device should now read sat0 with
// nothing under the composer — ONE LAUNCH LATE: iOS lays out from the bar style STORED in the
// web clip and stores the page's meta for next time (measured: the plist on disk is
// rewritten during a launch, and the layout follows on the next). So after this version
// paints, quit the app and open it again; or remove and re-add the icon.
//   Also: an empty chat printed fleet-read's terminal hint ("Send it work: fleet-send -s …")
// to a phone. It says "No messages yet — send one below" now.
// v42 ACTUALLY REACHES THE BOTTOM — IT DID NOT, see v44. v41 pinned the shell with position: fixed; inset: 0 and
// the device came back sl759 on an 812 screen — the same number dvh gave. Pinning did
// nothing: a fixed box with inset: 0 resolves against the initial containing block, which
// in iOS standalone IS the short layout viewport. The shell was never what was wrong; the
// viewport is short by exactly env(safe-area-inset-top), because the page is drawn from
// y=0 under a black-translucent bar while iOS still subtracts that bar from the height.
// So in standalone the box is told to be one status bar TALLER than the viewport.
//   Keyed on the media query AND on a class the client sets, because the probe's `sa1` is
// an OR of matchMedia and navigator.standalone and does not say which was true — iOS has
// honoured the legacy property while the query lagged, and a CSS-only rule would then
// match nothing and cost another launch to find out.
//   The composer keeps its inset-bottom + 8, so reaching the real bottom does not put it
// on the home indicator.
// v41 REACHES THE BOTTOM OF THE SCREEN, and stops standing on the home indicator. The
// device measured it: ih759 against a physical sh812, short by exactly the top inset of 53
// — with viewport-fit=cover and a black-translucent bar the page is drawn from y=0 under
// the status bar and iOS still subtracts it from the viewport, so 100dvh ended 53pt high.
// The shell is pinned to the screen now instead of sized by the viewport.
//   The same line carried the second half: gap8 against sab29, i.e. the composer padded
// 0 + 8 rather than inset + 8, because setProperty('--kb-inset', '') leaves a property
// behind instead of removing it and the fallback never applied. Harmless only while the
// shell stopped short; once it reaches the real bottom that is the composer ON the home
// indicator. Removed, not emptied, and the keyboard-open path still writes 0.
// v40 MEASURES THE SCREEN FROM THE DEVICE. "still it doesnt use the full screen", in the
// installed app. The suspicion is that the shell's `height: 100dvh` resolves shorter than
// the physical screen in iOS standalone with a black-translucent status bar — but no
// engine here can reproduce it: dvh on a desktop IS the window, and the home-screen app
// cannot be driven from this machine. So the phone reports its own numbers — viewport,
// screen, the shell's resolved bottom, the composer's, the band, and both safe-area
// insets — and the log settles it before anything is changed.
//   NO FIX IN THIS VERSION, deliberately. Two shaped-like-this guesses have already been
// shipped against this app; the number comes first now.
// v38 IS A PROBE, NOT A FIX. The unlock loop survived v37, and the log admits more than
// one story: a controlled page still fetches the whole shell (this worker revalidates
// behind the paint), so the request burst cannot tell a cold start from a swap, and the
// one number that decides it — whether a controller existed at load — is only knowable on
// the device. So this version adds a gated beacon that says it out loud: controller at
// load, registration states, every controllerchange, every lock and why, and the swap
// decision with its three inputs. It 404s; the log line IS the datum, and no server change
// is needed for any of it.
//   IT COMES OUT AGAIN. A probe that ships twice is a feature nobody designed.
// v37 STOPS A CLIENT SWAP COSTING A FACE ID, and takes back a doubled safe-area inset.
// The swap: a pending service worker was held back by pollPaused(), which counts S.locked
// as paused — so it waited for the unlock and spent itself one second after the passkey,
// reloading the page and dropping the in-memory token. One Face ID to unlock, a second to
// stay. It waits for a live session to end now, and a lock spends it.
//   The inset: #app already ends in the bottom inset and box-sizing is border-box, so the
// card list was adding it a second time — 22px + 2 x inset of scrollable nothing after the
// last card.
//   THIS BUMP IS THE FIX FOR ANYBODY ALREADY LOOPING, and also the last loop they are
// asked to sit through: taking this version is itself one more swap, so it costs the
// second Face ID one final time and every deploy after it is free.
// v35 MOVES THE GRID'S FOOTER INTO A ⋯ IN THE HEADER. Six icon+label buttons wrapped to
// two rows, plus a three-line hint under them, cost 179 of 844 points at 390x844 — 21% of
// the screen. Measured: chrome was 292pt (34.6%) and the card list got 536, which fits
// THREE of nine sessions. The verbs are the same verbs with the same words, reached from
// one control the session screen has had since v27. An older client keeps the footer, and
// with it six of the nine cards it could have shown.
// v36 KEEPS THE CARD WHEN A SESSION EXITS. Typing `exit` ended the agent, ended the
// pane's command, and tmux took the session — and the card — down with it, leaving the
// conversation on disk with nothing on screen pointing at it: "i use parallel session and
// if i type exit the session is completely remove it and i cant reopen it easily". The
// pane is held now, the card stays, and it says so instead of showing whatever the agent
// happened to be doing when it stopped. An older client shows the card with a stale
// status and no way back.
// v25 is the first client with a BUILD STEP in it. The Projects screen is Preact now, which
// means two files the shell has never had before — projects.js (the screen) and preact.js
// (its dependency chunk) — and app.js statically imports the first of them. THIS IS A
// VERSION WHERE THE OLD CLIENT DOES NOT DEGRADE, IT DIES: a phone still holding v24 has
// neither file in its cache, so the moment it paints the new app.js the import fails and
// the app does not start at all. Same shape as v10, which added md.js. Nothing else
// changed on screen — the port is meant to be invisible — so the only thing that says the
// deploy landed is the client line in the settings sheet.
// v45 draws `queued: N` on a card: prompts fleet-send is holding until that session's turn
// ends, instead of pasting them into it.
// v46 is Jarvis: a band at the top of Projects, the Jarvis screen with its proposals and
// conversation mode, and the one-tap "Turn on notifications" after an unlock — the offer
// push never had, which is why it had never been turned on. A tap on a notification from
// Jarvis opens Jarvis. An older client shows none of it and keeps working.
// v47 answers only the prompt it drew: the answer sheet reads the pane first, shows the
// prompt it is answering, and sends its fingerprint; the daemon refuses if that prompt is
// no longer on screen ("the prompt changed") and the sheet re-reads the pane. AN OLDER
// CLIENT SENDS NO FINGERPRINT, SO ITS ANSWERS ARE REFUSED — with a message saying to reload.
// v48 drops the __diag probes: the client no longer beacons its load, lifecycle or
// geometry to the daemon's log. Nothing else changes for an older client.
// v49 is nested leads: a sub-lead's card carries `N workers · M need you` and a tap opens
// its sub-grid (itself, then only its workers); back comes up to the top grid. An older
// client shows the sub-lead as an ordinary card and cannot see its workers at all.
// v50 offers agy: the new-worktree sheet's agent list comes from the daemon's installed-agent
// catalogue instead of a hardcoded three, so a phone still on v49 never shows the fourth.
// v51 copies one message: a copy button beside every bubble's timestamp writes that
// message's markdown source, and a markdown table renders as a table in its own scroller
// with the first column pinned. A phone still on v50 shows the table as pipes and has no
// button — nothing it does is wrong, it just cannot do either.
// v52 is the Mac's voice: a play button on every message, speak mode per session, and
// speech from Kokoro on the Mac when it has it (per-sentence English/Spanish), falling back
// to the device's voice. An older client keeps its tap-to-reveal button and device voice.
// v53 keeps the session: the token is stored on the device and tried at launch before Face
// ID, and its expiry slides with every request (X-Session-Expires). A phone still on v52
// keeps working against the new daemon — its polls slide the server's window too — but it
// still asks for Face ID at every relaunch, and still locks itself 15 minutes after an
// unlock, because its own copy of the expiry never moves.
// v55 adds cursor to the new-worktree sheet's fallback agent list, the one used when the
// daemon is too old to send its installed-agent catalogue.
// v56 says which voice the Mac reads with: the settings sheet names Kokoro as installed,
// missing or broken, with the one command that fixes it. A phone still on v55 reads aloud
// exactly the same — it just cannot tell you why the voice is the device's own.
// v57 draws a LOST card (a session a crash killed): tap reopens it with fleet_reopen, a long
// press forgets it. A phone still on v56 shows the same card as an ordinary idle one, and
// tapping it opens a session that is not there; a daemon from before fleet_reopen refuses
// the verb by name.
// v58 draws a sub-lead's card in its TEAM's status (`team_status`) with the lead's own state
// in the age slot, and says how many of its workers are working. A phone still on v57 reads
// the new field as absent and draws the lead's own status, which is what it always did.
// v59 says the running master switches agent too (after its current turn) instead of
// "takes effect on the NEXT master", which stopped being true with lib/agent-switch.sh.
// v60 takes Jarvis's switch from the daemon (`jarvis_enabled` on /api/projects): off, there
// is no Jarvis band, no Jarvis screen and no talk button, and the Mac's voice is read from
// `speak` there instead of from /api/jarvis, which now 404s. A phone still on v59 against a
// switched-off daemon draws no band either (the 404 leaves it nothing to draw) but keeps a
// talk button whose hearing is refused.
// v61 answers a claude question picker: the answer sheet draws the question and one button
// per option, follows the picker tab by tab to Submit, and types a free-text answer; a send
// held behind a question says so, with a button to answer it. A phone still on v60 against
// the new daemon draws a picker as a generic menu (or as nothing, when it is long) and its
// "1" + Enter answers two tabs at once — fleet-answer now drops that Enter, so it answers one.
// v62 unlocks on the first tap: the challenge is fetched before the tap so the passkey sheet
// is asked for inside it (WebKit refuses a get() that a network round trip separated from
// its tap), one ceremony at a time, one automatic attempt per open or resume, and a failure
// is drawn on the lock screen instead of vanishing. A phone still on v61 keeps fetching a
// challenge per tap and never reaching the sensor; the daemon no longer counts those
// challenges against its unlock limit, so they no longer lock it out on top.
// v63 takes several photos at once: the picker allows up to ten, each a removable tile
// above the box, and all of them go in one message. A phone still on v62 picks one photo
// at a time and pastes its path into the box, which the daemon still accepts.
// v64 keeps the session screen inside the visible area while the keyboard is up: the
// header stays put, the list shrinks, the composer sits on the keyboard. A phone still on
// v63 lays the shell out to the full screen and iOS scrolls the header away.
// v65 moves: a new message fades and rises in once (never again on a poll redraw), a sent
// bubble rises from the composer and settles in place when delivered, screens slide like
// iOS navigation, and the first frame of every load is the dark ground rather than white.
// A phone still on v64 swaps screens with the short wipe and can flash white going back.
// v66 locks on a cold launch: the session token lives in sessionStorage, which a kill from
// the app switcher empties and the app's own reload keeps, and the copy an older client left
// in localStorage is ended on the server at the first open. A phone still on v65 keeps
// walking back in after a kill, for as long as the server's idle window allows.
// v67 says when a send did not arrive, restoring the draft and the photos; a photos-only
// message no longer begins with `/`; and a compaction or a run of tool calls draws as a
// small folded card instead of the owner's own bubble. A phone still on v66 draws those two
// as plain left-hand bubbles (never as the owner's), and the daemon fronts its leading photo path.
// v69 keeps every queued message on screen and lets one be taken back to edit, interrupts
// a turn from the session menu, keeps a photo pick from being lost to a poll, and puts
// each photo's path where the caret was. A phone still on v68 shows one pending bubble.
// v70 waits in the shape of what it waits for: a session's chat, Jarvis's and the pane
// draw skeleton bubbles and lines until their first answer instead of a line of text. A
// phone still on v69 shows "reading the transcript…" until the transcript lands.
// v71 leaves the owner's music playing: no tap claims the audio session any more, only the
// speaker and `talk`, and the session is handed back when the voice or the conversation
// ends. A phone still on v70 pauses whatever is playing on its first tap.
// v72 waits through pauses in conversation mode (3.5 s of quiet, a setting, with the time
// left drawn on the band and a tap to send now), lets the owner talk over an answer to cut
// in with a follow-up, and reads a long reply to the end in chunks instead of stopping at
// 1200 characters. A phone still on v71 sends after a second of quiet and stops long replies.
// v73 says what a Claude account notice is (fleet-accounts): a profile that switched login,
// ran out, or needs /login. A phone still on v72 shows such a push as "a session has an answer".
// v74 keeps every session's talk button with Jarvis switched off: the Mac's ears are read
// from /api/voice and heard through /api/voice/hear, which answer either way. A phone still
// on v73 keeps hiding talk while Jarvis is off, and with it on goes on using /api/jarvis and
// /api/jarvis/hear, which still answer — so it only gets talk back once it is RELAUNCHED
// (swiped away, not resumed from the app switcher; CLAUDE.md, "an installed PWA").
// v75 shows what every master holds for the owner ("waiting on you", at the top of Projects,
// read from /api/waiting), answers one from a tap, and says what a `waiting` push is: a phone
// still on v74 has no section and shows such a push as "a session has an answer".
// v76 draws the Claude accounts line at the top of Projects, and the sheet of every account
// behind it (read from /api/usage): a phone still on v75 shows neither until it is relaunched.
// v77 keeps an open chat in step with the transcript: it goes on reading while the owner
// types, after "load older" and across a resume, one read at a time, honouring a 429's
// Retry-After and dropping an answer older than the one on screen — and asks with
// If-None-Match, so an idle chat's poll is a 304. It opens a chat every time (retrying the
// first page, and saying so), updates the list instead of rebuilding it (a scrolled table or
// code line stays scrolled) and loads older messages by scrolling up. A phone still on v76
// can hold a reply back until the chat is reopened; it reads the daemon's new answers unchanged.
// v78 is the desk: two panes from 1024px up with a mouse, the Mac grid's keys (a letter on
// the session screen now types into the composer instead of pausing or killing), ⏎ sends
// with a mouse and keyboard, and an image pasted or dropped into the conversation attaches;
// a mouse gets no phone gestures. It adds grid-search.js to the shell — a byte-for-byte copy
// of lib/grid-search.mjs, the desk's `/` matcher.
// A desktop still on v77 keeps the phone column. On the phone a finger keeps every
// gesture; what v78 adds there is an attached keyboard (the keys, ⏎ to send) and an image
// pasted from iOS's own Paste menu. And a draft is the session's, kept until it is sent:
// a phone still on v77 blanks the box whenever a chat is opened. With a keyboard, a chat
// opens with the box focused.
// v79 says what all-exhausted did to the workers: a project whose budget limit is ignored is
// not parked by the accounts engine, so the push and the accounts line say they keep running.
// A phone still on v78 says "workers paused" for those too.
// v80 moves what the masters hold for the owner off Projects onto a queue screen of its own:
// Projects keeps one `queue · n ›` row, the queue carries the conversation's `‹` to leave it
// by and opens in the right pane at a desk, and a tapped "waiting on you" notification opens
// it. A phone still on v79 goes on drawing the whole list at the top of Projects until it is
// relaunched.
// v81 stops at a failed wake: the tap used to open the session whatever the wake answered, so
// a wake that failed showed its reason and then an empty pane. A phone still on v80 does that.
// v82 adds the terminal: a real shell in a fleet tab, off per device, a passkey at each open.
// v83 names the device on the lock screen: a desktop Mac, which can now open the client at
// http://localhost, is offered "enrol this Mac" and "unlock with Touch ID"; every other device
// keeps the phone's words. A Mac still on v82 says "this phone" and "Face ID".
// v84 finds a project by typing its name: a field at the top of Projects on a phone, `/` at
// a desk, both through the grid's matcher. A phone still on v83 has no field.
// v86 adds the stack: several sessions, across projects, on screen at once — side by side at
// a desk, a swipe apart on a phone. A phone still on v85 has no `stack` behind its ⋯.
// v87 is the redesign: the same screens and the same colours, set in a UI face with the
// terminal's kept for names, data and the pane, on one spacing and radius scale. Stylesheet
// only — a phone still on v86 works exactly as before, it just looks like v86.
// v88 lets the grid's four count tiles wrap two by two below 375px, where four across cut
// `need you` and `working` to an ellipsis. Stylesheet only; a phone on v87 keeps the cut.
// v89 lands every login on Projects (a tapped notification still opens its screen on top of
// it), and touches the history only once a screen is painted, so a back swipe never previews
// the lock screen. A phone still on v88 reopens the last screen after Face ID, and can flash
// the lock screen on the first back swipe after a cold open.
// v90 gives every sheet and the confirm bar an X, closes a sheet on a tap beside it (keeping
// what was typed in it), makes a press outside the confirm bar cancel it, and adds the
// editor — the desk's Ctrl-n — beside the terminal. A phone on v89 has none of it.
// v91 makes the Projects search find sessions too, across every project and paired machine,
// and gives a project's grid its own "find a session" field. A phone still on v90 finds
// projects only, and its grid has no field.
// v93 lists a held wake in the queue: a lead whose input box has kept the fleet's wake out
// for ten minutes is a red `▲ wake held` card, and a tap opens that lead. A phone on v92
// shows the queue without it.
// v94 lets a photo go to another machine's session: the camera no longer refuses a project
// on a paired machine. A phone on v93 still says a photo does not cross.
// v95 adds Reviews: fleet-shots' runs, one card per branch, a run's video by chapter, its
// steps and requests, and the verdict saved to the Mac. A phone on v94 has no Reviews row,
// and `fleet-shots serve` — which used to be where reviews lived — is retired.
// v96 lists every paired machine's runs in Reviews, each card naming its machine, and opens,
// plays and judges one through this host — the verdict lands on the machine that recorded
// it. A phone on v95 lists this machine's runs only.
// v98 keeps a tab's place in its address: a reload lands where it was, each desk tab on its
// own, and a link (?screen=session&p=…&s=…) opens its screen after the unlock. The installed
// app still opens start_url and restores from the stored state. A phone on v97 ignores the
// query and reopens whatever the last tab stored.
// v100 adds Automations (experimental): a menu entry on Projects while the Mac's switch is
// on, and their screen. A phone on v99 has neither, and the Mac runs them all the same.
// v101 takes its keyboard rules from the shared UI (web/ui/keys.js, bundled into screens.js):
// the same keys doing the same things, from the file the team app reads too. A phone on v100
// has its own copy of the same rules, so nothing a person presses behaves differently.
// v102 is the same terminal, built by the file the team app's terminal uses too: term.js now
// builds the key row and picks the phone's opening font, and app.js hands it the socket. A
// phone on v101 runs its own copy of the same key row, so nothing a person presses differs.
// v103 adds pending MCP authorizations, including sessions reached through a paired host,
// and lets the same card finish Claude Code's own account sign-in on a paired host.
// v104 IS A DIFFERENT APP: the phone draws the team app's screens (web/ui, built into
// phone.js and phone.css) behind its passkey lock, and app.js, app.css, screens.js, place.js
// and grid-search.js are gone. A phone still on v103 goes on painting the old app from its
// cache, and keeps working, until the next real launch: the old files are still in ITS cache
// and fleet-serve's API did not change under them. That first launch fetches v104 behind the
// paint (cache-first), and the controllerchange reload swaps it in once nothing is being
// typed; on an installed iOS app, swipe it away and reopen it to be sure. Its stored screen
// and tab are not carried over (the new app keeps its place in the address), its passkey is.
// v108 words the accounts dialog for a choice by hand that holds until the account reaches
// the line (no "until <time>" any more) and for a login the fleet cannot identify. A phone on
// v107 prints "until undefined" in that one line until it is relaunched; nothing else differs.
// v109 keeps what waits on the person apart from what the agent owes: each question a turn
// ended on is its own card, numbered, with its options and an Explain sheet. A phone on v108
// lists the same items without the numbering or the Explain button until it is relaunched.
// v110 keeps arriving requests above the page alongside chat playback and speak mode.
// v111 gives terminal and editor the chat session's access and opens direct localhost
// without a lock once the server proves the request is local.
// v113 keeps the stack picker controls pinned and each tool inside its column.
// v115 folds the sidebar's devices and profile groups; both it and the stack picker's groups
// open and close with one chevron icon.
// v116 holds the phone's screen still (no zoom on a tap into a field, one size of composer
// button, no page to drag), takes a conversation to its end on every send, and floats the
// Assistant button 8px above the composer instead of over it.
// v117 brings a lead up from any state on either machine of a pairing: a project with no lead
// is started by name (fleet_lead_start), and a reopen or start that fails says why.
// v118 keeps the chat, the hint and the top bar in place around a keyboard: the Assistant
// button is not drawn while one is up, the touch hint is one line, a connected keyboard's bar
// pins the app like the on-screen one, and the box's text stays out of its inset.
// v119 draws every wait as the shape of what is coming, at its size (web/ui/skeleton.jsx): the
// session's header is its final height before its card lands, Settings and the Live map keep
// the height they had last time, and the menu no longer loses a link a moment after it opens.
// The app's own poll asks for the project list without its per-fleet rollup. A phone on v118
// works as before against this daemon; it only goes on paying for the rollup until relaunched.
// Bringing a lead up reads the grid fresh (`&fresh=1`), past the 2.5 s the daemon now keeps it.
// v121 puts a session's header on one row on a phone, 45 px instead of 145, so a conversation
// still shows above the composer with the on-screen keyboard up: the state's controls are icons,
// and the PR, the label and the schedule are at the top of More. The composer's box rests at one
// line, its buttons' 46 px instead of 67, and grows a line for each line typed, to four.
// v122 adds Details to a session's More, beside what v121 moved there: what it left listening,
// running or booted, read from the last scan (lib/ports.mjs) and never polled, with one new
// fixture. A phone on v121 has no Details entry until relaunched, and loses nothing else.
// v123 lets the owner's own browser on this machine stop one row of Details, behind a modal
// (TERM to the pid it showed; KILL only in a second modal, after a TERM left it running), and
// calls the session in the flag what its header chip does. The phone draws no stop at all: the
// daemon offers one only to a direct localhost request. Two fixtures: the demo's one personal
// project with a done session that left things listening.
// v124 puts a project's lead first on every list of its sessions (the project page, the session
// page's sidebar and the stack picker), above every group heading and whatever it is doing, and
// lets the sidebar scroll instead of squeezing its cards to slivers. A phone on v123 keeps the
// old order until relaunched, and loses nothing else. The attached picture's preview needs no
// new client: it was the daemon's policy that refused it.
// v125 wakes an asleep session before it opens it, from a card (the lead's too), a row of the tree
// or a boat on the board, and a wake that fails says why in a sheet instead of a toast. One new
// fixture (grid-asleep.json). A phone on v124 goes on opening an asleep session without waking it
// until it is relaunched, and loses nothing else.
// v126 lets the Send button be held (or right-clicked) for a sheet that asks when: now, into the
// running turn, or after this turn, held until it ends (fleet_send after_turn). A tap sends at
// once, and to a working session that is now into its turn, said in a toast. A phone on v125
// sends the same way and has no "after this turn" until relaunched.
// v127 is the phone that hears its replies: one audio element, unlocked in the tap, plays every
// sentence the machine speaks, and a play the device refuses hands the rest to its own voice
// instead of going by in silence. Speak mode and the assistant on a machine with no whisper.cpp
// open a sheet naming the machine, why, and the command, instead of switching to the browser's
// dictation without a word. A phone on v126 keeps the silent replies until it is relaunched.
// v128 moves a running session to another agent from its page: More > Switch agent opens a sheet
// (a bottom sheet on a phone, a dialog at a desk) listing each agent's models, and the header
// shows the agent it runs and a switch still waiting on its turn. One new fixture (models.json).
// A phone on an older client has no Switch agent entry until it is relaunched; the switch itself
// is fleet-model's, so it loses nothing else.
// v132 is Ghosts: a card after the lock asks which app this is, Ghostfleet or Ghosts, and the
// server keeps the answer; Ghosts-only is a roster, a chat and Settings, and any other address
// lands on the roster. Three new fixtures (ghosts.json, the principal's conversation, ui-mode.json).
// A phone on an older client opens Ghostfleet as before, with no chooser and no Ghosts page, until
// it is relaunched; the server answers both clients the same.
// v133 makes a ghost in its own chat: no form and no empty page. Opening Ghosts with none opens
// "Ghost" with its first question, and its name, colour and role are taps in its messages; the
// session starts with the last answer. A phone on v132 still has the old form, whose `new` the
// server still takes, so it loses nothing until it is relaunched; a ghost it made is not asked
// the questions, because it already has the answers.
// v134 hides the machinery in a ghost's chat (no tool rows, Pause, More or tab row; Stop beside
// Working), lists the ghosts in the drawer, and puts every question a ghost asks in one box with
// Send beside it. A phone on v133 keeps the old chat until it is relaunched; the server answers both.
// v135 draws a turn the owner did not type as one line in a ghost's chat ("Routine activated ·
// Every day at 08:00", "Ghost asked Today Reader to check the Today service") instead of their
// message with fleet-send's preamble in it, and shows a ghost's plain line under its name instead
// of its instructions. A phone on v134 draws those turns as before until it is relaunched.
// v136 draws a ghost's choices as buttons in its question box, a tap being the answer. A phone on
// v135 shows such a question with its box only, which still answers it, until it is relaunched.
// v137 puts a ghost's model in Edit, as Fast, Balanced and Smartest. A phone on v136 has no model
// control in Edit until it is relaunched.
// v138 splits Edit into Basics and Routines, and its "What it does" is the plain line, no longer
// the instructions. A phone on v137 still edits the instructions there until it is relaunched.
// v139 spans Edit's model control across the field, moves its "changes when it finishes" note
// beside Save, and writes routines in full day names ("Fridays at 17:30", never "On Fri").
// v132, on staging at the same time as the Ghosts v132 above, puts a sent message in the chat at the tap (web/ui/outbox.js): the box clears at once, the
// server's copy takes the message's place without a redraw, and a refused one stays, said not
// sent, with Retry. The agent at work is its ship at the foot of the chat; the box sits centred
// in its bar with the home indicator's inset counted once; a picture in the box is its thumbnail.
// The mic records a voice note, held like a messenger's: release sends it, up locks it, left
// throws it away, a tap says how. The machine hears it (/api/voice/hear) and its words go as an
// ordinary message; speak mode is More's "Voice mode" now.
// A phone on v131 waits for the server before it shows a send, and its mic is still speak mode,
// as before; it loses nothing else.
// v140 is the two together: a ghost's chat gets the send at the tap, the thinking ship and the
// voice note, and keeps its own rows (no tool rows, its question boxes, the one-line turns). A
// phone on either v139 or staging's v132 runs the half it has until it is relaunched.
// v134, on staging at the same time as the Ghosts v134 above: attaching puts a numbered marker
// where the caret was and keeps the reader's place; the session gets each file's path at that spot. A tap on the conversation drops the keyboard, a
// picture opens full screen over the chat, and the session header is one row, with the branch
// and what sat beside it in the menu. Things move, and never in the way of a tap: a phone's
// screen is pushed in from the right and back reverses it, a desk's chat settles in place,
// dialogs, sheets and the picture leave the way they came, and an answer takes over from the
// ship without the chat jumping. Only what leaves is pictured, so a tap made while anything
// moves lands on what it was aimed at. A desk's Settings is a page with an index beside it.
// A phone on v133 keeps the old composer and header and moves nothing until it is relaunched,
// and its messages arrive with their paths listed at the end.
// v145 is the two together again: staging's chat polish (the numbered markers, the one-row
// header, the picture viewer, the motion and the desk Settings page) on top of Ghosts. A phone on
// v144 or on staging's v134 runs the half it has until it is relaunched.
// v146 gives Ghosts' own screens that motion: a ghost's answer and its question box arrive as a
// message does and settle in place once answered, Edit, New ghost and every confirm open and
// close like the other dialogs, its tabs never jump in height, and on a phone Ghosts-only's bar
// moves with the page it belongs to. A phone on v145 still draws them standing still until it is
// relaunched.
// v135 knows an MCP server's sign-in prompt: its card says who may answer it (the owner at the
// desk, or the connected app's own switch) where the number keys were, and a digit typed at it
// answers nothing. A phone on v134 draws the keys, which fleet-answer now refuses with a reason,
// so it loses a tap and nothing else.
// v147 is staging's v135 on top of v146: the sign-in prompt's card from staging, Ghosts' motion
// from here. A phone on either runs the half it has until it is relaunched.
// v136 reads a long reply aloud without stopping between sentences: the whole reply is planned
// with the machine at the tap, as one plan, the next sentences' audio is fetched while one plays,
// and a stop tells the machine, so it stops making the rest. A phone on v135 still reads every
// reply, with the old gaps on a busy machine; the machine answers its requests as before.
// v148 is staging's v136 on top of v147: the unbroken read-aloud from staging, Ghosts and its
// motion from here. A phone on either runs the half it has until it is relaunched.
// v149: a helper's chat says which ghost set it up and the access that came with it ("Ghost set
// up Today Reader · with access to Today service"), and Edit marks an allow its maker handed it. A
// phone on v148 draws that set-up line without the access until it is relaunched.
// v137 puts a search field above a connected app's session picker. A phone on v136 lists them
// as before, without the field.
// v150 is staging's v137 on top of v149: the picker's search from staging, Ghosts' set-up line
// from here. A phone on either runs the half it has until it is relaunched.
// v148 (Ghosts for companies' branch): a server that offers Ghosts only names it (fixedMode) and keeps an admin's pages (extra.keep).
// v149 (Ghosts for companies' branch) is both v148s: the unbroken read-aloud from staging, and a server that offers Ghosts only.
// v150 (Ghosts for companies' branch) is both v149s: a helper's set-up line and its handed access, and a server that offers Ghosts only.
// v151 is both v150s: the picker's search, photos and voice notes from staging, and a server that offers Ghosts only.
// v153 is v151 and v152: ghosts limited by memory and one that dies coming back (#254), and a server that offers Ghosts only.
// v156 (Ghosts for companies' branch) is v153 and New ghost waiting on what the app says comes first (ghostGate): drawn blocked
// with why and opening where that is done, and a refusal the app already said is not toasted again. Solo has no gate.
// v138 paints the last list this phone saw right after the unlock (sealed, web/src/listcache.js) and
// reads every row's sessions in the list's one read: an unbumped deploy keeps the grid-per-project start.
// It also stops keeping /api answers in Cache Storage, and its activate is what deletes the copies
// an older version left there.
// v139 takes the floating Requests chip and assistant button off every page: both are rows in the
// menu, the menu button counts what waits on the owner, and the lock shows the server's address
// alone. A phone on v138 keeps the two over its lists and its chat; nothing it asks for changed.
// v140 opens on a sea of fleets instead of the list of projects, and moves the accounts line into
// the menu, an account's "!" on its button while no request waits; what Jarvis waits on a yes for
// still opens there by itself. A phone on v139 still draws the list, from the same reads.
// v157 is staging's v140 on top of v156: the sea of fleets, the menu's Requests, assistant and accounts
// rows and the sealed list from staging; Ghosts, Ghosts-only and its gate from here. Ghosts-only keeps
// none of the menu's assistant, Requests or accounts rows: it has none of those. A phone on either
// runs the half it has until it is relaunched.
// v158 puts Use this computer in a ghost's Edit, under Ask me first, on top of v157: a switch of its own
// that asks in a sheet before it is on, and a mark beside the ghost's name while it is. A phone on
// v157 has neither the switch nor the mark until it is relaunched, and nothing on it can turn the switch on.
// v159 puts both machines of a pairing on the Ghosts screen, on top of v158: a heading per machine with
// the room it has, a machine picker in New ghost, a peer ghost's chat, Start, Stop and held calls
// answered on its own machine, and a sheet in place of Edit for a ghost on the other machine, whose
// settings and Use this computer stay there. A phone on v158 sees this machine's ghosts only until
// it is relaunched.
// v160 puts Use the screen in a ghost's Edit, right under Use this computer, on top of v159: the same
// switch, asking in a sheet before it is on, shut where it cannot work (no Windows screen on the
// machine, Windows out of WSL's reach, or Use this computer off), where a tap says why in a sheet.
// A phone on v159 has no such switch until it is relaunched.
// v161 puts Share a copy in a ghost's Edit, on top of v160, for a Team server: a sheet to pick a
// teammate and see what goes, an offer that opens its own sheet on the Ghosts page, and a copy's Edit
// saying whom it came from. A phone on v160 neither sees an offer nor can send one until it is relaunched.
// v162 draws a ghost that cannot work because Claude is not signed in as Needs sign-in, on top of v161:
// a need-you that is not restarted, with what to do about it. A phone on v161 has no word for that
// status and draws the unknown one until it is relaunched.
// v141 says on a desk that the list on screen is last time's: "as of ..." beside the sidebar's
// "Projects" heading while the fresh read is out. A desk on v140 or older shows that list undated.
// v142 closes a popover (Voice options) when a Tab walks out of it, scrolls the desk sidebar's
// middle with the project search and the foot kept in view, and lets the pointer through a boat's
// card to the boat above it. A client on v141 keeps all three as they were.
// v145 draws the sea as water (depth, a surface that rocks, the moon's light on it, boats in it
// with a wake behind the working ones), zooms it with the wheel or a pinch and pans it with a drag,
// spaces a crowded fleet so no name touches another, and draws no flag without its name. A client
// before v145 still draws the chart, and its wheel pans the camera; the reads are the same.
// v147 lists a profile that runs on one sign-in in the Claude accounts sheet: one account, its 5h and
// 7d figures or a dash, and a note that it is not switched. A client on v146 or older leaves it out.
// v148 draws the sign-in switch of an app connected on a paired machine, and flips it there over the
// pairing; where that machine does not let this one act on it, the switch is dimmed and a tap says
// why and where to allow it. A setup link whose app never came up is answered with a sheet. A phone
// on v147 shows no switch on such a token, as before, and says nothing when a setup link opens nothing.
// v163 is staging's v148 on top of v162: the desk's "as of" line, the popover a Tab walks out of,
// the sidebar's one scroller and a boat card the pointer passes through, the sea as water, the
// one-sign-in profile in the accounts sheet, and a paired machine's sign-in switch and the
// setup-link sheet from staging; Ghosts, Ghosts-only and Needs sign-in from here. Ghosts-only's
// drawer takes the one scroller and keeps no project list, so no "as of" line either. A phone on
// either runs the half it has until it is relaunched.
// v149 changes no byte of the client: the server's policy now lets a data: image in, which the sea's
// water is drawn from. The shell is cache-first and a cached page keeps the policy header it was
// cached with, so a client that already held v148 drew the flat, blinking water on its next launch
// too (measured: the first launch after the fix still ran under the old header, the second did not).
// A new name makes install() refetch the shell with the new header and the page reload under it.
// v150 draws waves on the sea (rolling lines with a lit edge, a face and a shadow, and whitecaps
// that break and go) in place of the faint texture, the stars and the band of glints under the
// moon, and fits the whole sea with every flag whole, a boatless fleet's included. A client on v149
// still draws the texture, and can frame a sea with an outermost flag cut; the reads are the same.
// v164 is staging's v150 on top of v163: the policy that lets the sea's data: water in and the waves,
// whitecaps and whole-sea fit drawn on it from staging; Ghosts, Ghosts-only and Needs sign-in from
// here. A phone on either runs the half it has until it is relaunched.
// v165: a ghost that restarts on its own chat to load a change keeps its chat on screen and says so
// in one line where it was asked for. A client on v164 shows the not-running box for those seconds
// and no line; what it reads is the same.
// v166: the first open after a deploy asks for Face ID once, not twice: a 401 clears the token only
// if it is the one that request carried. A client on v165 can ask twice; the reads are the same.
// v167 draws every fleet's lead on the sea, asleep where none runs, and a tap starts it; a v166 phone shows a bare flag saying 0.
// v168 words the screen's new ask: a ghost that could not press something in the background asks
// for the person's mouse and keyboard ("needs your mouse and keyboard for a few seconds in …", and
// "press Ctrl+A in …" when it is only for a shortcut), and an Always on that reads "Use your mouse
// and keyboard in <program>". A client on v167 words that hold as a click on something with no
// name, and its reason as the bare key; the answers still work.
// v169 and on: no number. The build replaces this line, and only this line, with the stamp.
const VERSION = 'ghostfleet-unbuilt';
const SHELL = [
  './', './index.html', './api.js', './grid.js', './passkey.js', './fixtures/logins.json',
  './ansi.js', './md.js',
  // Built, not written: web/src/phone.jsx through vite — the whole app, which is why it is
  // phone.js and was screens.js up to v103. Stable filenames, no content hash, which is what
  // lets them sit in this hand-written list at all — see vite.config.mjs, where that is the
  // whole reason hashing is switched off.
  './phone.js', './phone.css', './preact.js',
  // The faces the app is drawn in, vendored with their licences (web/fonts): an installed app
  // that opens offline still has to draw its own name.
  './fonts/fonts.css', './fonts/inter-latin-wght-normal.woff2',
  './fonts/jetbrains-mono-latin-wght-normal.woff2', './fonts/silkscreen-latin-400-normal.woff2',
  // The terminal: web/term.js and the xterm.js it drives, vendored from npm with pinned
  // digests (scripts/vendor-xterm.sh). Precached like everything else even though most
  // opens never load them, because "every shipped file is precached" is what keeps an
  // offline open from half-working — and an installed app that cannot load its terminal
  // after a deploy until it happens to be online is that half.
  './term.js', './xterm.js', './xterm-fit.js', './xterm.css',
  './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
  './fixtures/projects.json', './fixtures/checkouts.json',
  './fixtures/grid-acme-api.json', './fixtures/grid-acme-api-sub-cache-keys.json', './fixtures/grid-degraded.json',
  './fixtures/grid-asleep.json', './fixtures/models.json',
  './fixtures/grid-free.json', './fixtures/grid-empty.json',
  './fixtures/settings-acme-api.json',
  './fixtures/session-acme-api-api-fix.json', './fixtures/session-acme-api-docs-pass.json',
  './fixtures/session-acme-api-master.json',
  './fixtures/pane-acme-api-api-fix.json', './fixtures/pane-acme-api-docs-pass.json',
  './fixtures/pane-acme-api-master.json', './fixtures/pane-acme-api-rate-limit.json', './fixtures/pane-ghosts-amber-otter.json',
  './fixtures/ports-acme-api-docs-pass.json',
  './fixtures/grid-scratch-leftovers.json', './fixtures/ports-scratch-playground.json', './fixtures/session-scratch-playground.json',
  './fixtures/jarvis.json', './fixtures/grid-jarvis.json', './fixtures/session-jarvis-master.json',
  './fixtures/waiting.json', './fixtures/since.json', './fixtures/asks.json',
  './fixtures/usage.json', './fixtures/status.json',
  './fixtures/ghosts.json', './fixtures/ghost-sessions.json', './fixtures/session-ghosts-steady-heron.json', './fixtures/ui-mode.json',
  './fixtures/paired.json',
  './fixtures/shots.json',
  './fixtures/connect-apps.json',
  './fixtures/ghost-logins.json',
  './fixtures/shots-run-2026-03-05_14-02-11.json', './fixtures/shots-run-2026-03-04_10-15-40.json',
  './fixtures/shots-run-sign-in-flow.json', './fixtures/shots-run-2026-03-05_09-30-00.json',
  './fixtures/shots-run-2026-03-03_16-45-12.json',
  './fixtures/shots-run-vm-2026-03-05_13-20-00.json', './fixtures/shots-run-vm-2026-03-02_08-10-00.json',
  './fixtures/browser-view.png',
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    // Individually, not addAll: one 404 in the list would reject the whole install and
    // leave the app with no offline copy at all, which is a silent failure — it looks
    // exactly like a browser that has not finished installing yet.
    await Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// WHICH CLIENT AM I RUNNING? Nothing in the app answered that, and a cache-first shell is
// exactly the app where you need to know: a phone can serve /api/ calls for hours on a
// client older than the deploy, and neither the person holding it nor the person reading
// the server log can tell. The worker is the authority — it is the thing that decides
// which bytes you got — so it answers, and the app prints what it says.
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'version' && e.ports && e.ports[0]) {
    e.ports[0].postMessage({ version: VERSION });
  }
});

// ── push: a bell, and one that ALWAYS rings ─────────────────────────────────
// iOS may revoke a subscription whose worker takes a push and shows no notification, so
// this handler has exactly one job and no discretion: show something. Every decision
// about whether Pablo should be disturbed was already made by the server, which knows
// when the phone last polled and can therefore tell "he is holding it" from "it is in a
// pocket" — see the suppression note in bin/fleet-serve.mjs. A worker that decides not
// to bother him costs the subscription, which is a far worse outcome than one buzz.
//
// THE PAYLOAD HAS NO PROSE IN IT. It carries a kind, a count, and at most four
// project/session identifiers, so every word below is written HERE, from an enum. A
// malformed or empty payload still shows a notification, because the alternative is
// silence plus a revoked subscription.
const PUSH_TAG = 'ghostfleet-attention';
function pushText(d) {
  // A PAYLOAD IT CANNOT READ STILL HAS TO RING, and it must not invent what it says. The
  // first draft rendered an empty payload as "1 sessions have answers" — a count and a
  // kind, both made up, from nothing. Say the true thing instead: something wants you and
  // this is not the surface that knows what.
  const usable = d && typeof d.n === 'number' && d.n > 0 && typeof d.kind === 'string';
  if (!usable) return { title: 'ghostfleet', body: 'something needs you — open to see which' };
  // Before the rest: it is sent once, so in a burst with others it is still what the line says.
  if (d.disk && typeof d.disk === 'object') return diskText(d.disk, d.n);
  if (d.kind === 'account' && d.account && typeof d.account === 'object') return accountText(d.account);
  const n = d.n;
  const named = Array.isArray(d.sessions) ? d.sessions.filter(x => x && x.project && x.session) : [];
  // A MASTER HOLDING AN ITEM FOR THE OWNER (fleet-serve waitingEvents): one event per project, so
  // `n` counts projects. Named by project, because "master" is every fleet's lead's name.
  // A PR watch that fired (lib/pr-watch.mjs): the number and what it came to, both from an enum.
  if (d.kind === 'watch' && d.watch && typeof d.watch === 'object') {
    const w = d.watch, pr = Number.isInteger(w.pr) && w.pr > 0 ? `PR #${w.pr}` : 'A pull request';
    const SAID = { merged: 'is merged', closed: 'was closed without merging', green: 'is green', red: 'went red' };
    const what = SAID[w.outcome] || 'changed';
    const asked = w.when && w.when !== w.outcome && !(w.when === 'closed' && w.outcome === 'merged') ? `you were waiting for ${w.when}` : 'that was the one you were waiting for';
    return { title: `${pr} ${what}`, body: typeof w.project === 'string' && w.project ? `${w.project} · ${asked}` : asked };
  }
  if (d.kind === 'waiting') {
    return n === 1
      ? { title: named.length === 1 ? `${named[0].project} is waiting on you` : 'a master is waiting on you', body: 'open to answer it' }
      : { title: `${n} projects are waiting on you`, body: named.length ? named.map(x => x.project).join(' · ') : 'open to answer them' };
  }
  // SINCE YOU LEFT (fleet-serve sincePush): the one push of an absence, sent when something now
  // waits on the owner. `n` is how many things wait; what happened is the card the app opens on.
  if (d.kind === 'since') {
    return { title: n === 1 ? '1 thing waits on you' : `${n} things wait on you`,
             body: 'while you were away — open ghostfleet to see what happened' };
  }
  // A PERMISSION DIALOG (fleet-serve, lib/permission-asks.mjs): a session waits for the owner to
  // approve a tool call. `tool` is a word from an enum, never Claude's label; the command itself is
  // on the card the tap opens, read over the authenticated API, and never in a payload.
  if (d.kind === 'permission') {
    const TOOL = { command: 'run a command', edit: 'edit a file', fetch: 'fetch from the web', mcp: 'use an MCP tool', tool: 'use a tool' };
    if (n === 1 && named.length === 1)
      return { title: `${named[0].session} asks to ${TOOL[named[0].tool] || TOOL.tool}`, body: `${named[0].project} · open to approve or deny` };
    return n === 1 ? { title: 'a session asks to use a tool', body: 'open ghostfleet to approve or deny' }
      : { title: `${n} sessions wait for your OK`, body: named.length ? named.map(x => `${x.project}/${x.session}`).join(' · ') : 'open ghostfleet to approve or deny' };
  }
  const kind = d.kind === 'needs-you' ? 'needs-you' : d.kind === 'mixed' ? 'mixed' : 'answer';
  const verb = kind === 'needs-you' ? 'needs you' : kind === 'mixed' ? 'needs you' : 'has an answer';
  if (n === 1) {
    if (named.length === 1 && named[0].server)
      return { title: `${named[0].server} needs authorization`, body: `${named[0].project}/${named[0].session} · open the fleet app` };
    // ONE, SO NOT "1 sessions". In anonymous mode there is no name to put in front of the
    // verb, and a count of one printed through the plural branch is the tell that a lock
    // screen line was assembled rather than written — measured by rendering every shape
    // this can take, which is how both of these were found.
    return named.length === 1
      ? { title: `${named[0].session} ${verb}`, body: named[0].project }
      : { title: `a session ${verb}`, body: 'open ghostfleet to see which' };
  }
  const what = kind === 'needs-you' ? 'need you' : kind === 'mixed' ? 'want you' : 'have answers';
  return { title: `${n} sessions ${what}`,
           // No names to list is the POINT of anonymous mode, not a degraded version of
           // the other one, so it says what to do instead of showing an empty list.
           body: named.length ? named.map(x => `${x.project}/${x.session}${x.server ? ` · ${x.server} needs authorization` : ''}`).join(' · ') : 'open ghostfleet to see which' };
}
// A machine's disk is filling up (lib/disk.mjs): what is free, and the largest things that could go.
// `n` counts what came in the same burst, the disk included. Sizes read as lib/disk.mjs size() does.
function diskText(d, n) {
  const size = (b) => (b >= 9.95e9 ? `${Math.round(b / 1e9)} GB` : b >= 0.9995e9 ? `${(b / 1e9).toFixed(1).replace(/\.0$/, '')} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : 'under 1 MB');
  const items = (Array.isArray(d.items) ? d.items : []).filter(i => i && i.project && i.name);
  const could = items.map(i => `${i.docker ? 'containers of ' : ''}${i.project}/${i.name} ${Number.isFinite(i.bytes) ? size(i.bytes) : '(not measured)'}`).join(', ');
  const more = Number(d.total) > items.length ? Number(d.total) - items.length : 0;
  const body = could ? `Could go: ${could}${more ? `, and ${more} more` : ''}` : more ? `${more === 1 ? '1 finished thing' : `${more} finished things`} could go — open to see` : 'Open to see it';
  return { title: `${d.host ? `${d.host}: ` : ''}the disk is filling up, ${size(Number(d.free) || 0)} free`, body: n > 1 ? `${body} · ${n - 1} more need${n === 2 ? 's' : ''} you` : body };
}
// A Claude account notice (fleet-accounts): which profile moved to which login, or ran out.
// Every word is here; the payload carries an event word, names (absent in anonymous mode),
// a limit, a percentage and an epoch second.
function accountText(a) {
  const p = a.profile || 'a profile';
  const at = (t) => { try { return new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  if (a.event === 'exhausted') {
    const nl = Array.isArray(a.needs_login) && a.needs_login.length ? ` · needs /login: ${a.needs_login.join(', ')}` : '';
    // A project whose budget limit is ignored is not parked (lib/accounts.mjs step 6).
    const w = a.workers === 'running' ? 'workers keep running (budget ignored)'
      : a.workers === 'mixed' ? 'workers paused, except where the budget is ignored' : 'workers paused';
    return a.until
      ? { title: `all ${p} accounts exhausted`, body: `until ${at(a.until)} — ${w}${a.workers === 'running' ? '' : ', they resume then'}${nl}` }
      : { title: `no ${p} account can run`, body: `${w}${nl || ' · open ghostfleet at the desk'}` };
  }
  if (a.event === 'needs-login') {
    const who = a.account ? `${p}/${a.account}` : 'a Claude account';
    return { title: `${who} needs /login`, body: a.account ? `run /login as it in a ${p} session, then: fleet-accounts add ${p} ${a.account}` : 'see the inbox at the desk' };
  }
  if (a.event === 'blocked') {
    const who = a.account ? `${p}/${a.account}` : 'a Claude account';
    return { title: `${who} is blocked`, body: 'its organization has turned off Claude Code for it — only that organization\'s admin can turn it back on; skipped until then' };
  }
  // Sessions of the profile are stopped on Claude Code's other-organization dialog (fleet-serve
  // orgEventsFrom): one notification for all of them, and the Queue lists which.
  if (a.event === 'org-stopped') {
    const n = Number.isInteger(a.stopped) && a.stopped > 0 ? a.stopped : 0;
    return { title: `${p}: ${n === 1 ? '1 session' : n ? `${n} sessions` : 'sessions'} stopped`,
             body: 'Claude Code asks whether they go on under another organization — open to see which, and what to pick' };
  }
  if (a.event === 'resumed') return { title: `${p}: resumed`, body: a.to ? `on ${a.to}` : 'an account has room again' };
  const why = a.cause === 'limit' && a.limit ? ` (${a.limit} at ${a.pct}%)` : a.cause === 'needs-login' ? ' (it needs /login)' : a.cause === 'blocked' ? ' (it is blocked by its organization)' : a.cause === 'by-hand' ? ' (by hand)' : '';
  return { title: `${p}: switched${a.to ? ' to ' + a.to : ' account'}`, body: `${a.from ? 'from ' + a.from : 'to another login'}${why}` };
}
self.addEventListener('push', e => {
  let d = null;
  try { d = e.data ? e.data.json() : null; } catch { d = null; }
  const t = pushText(d || {});
  e.waitUntil(self.registration.showNotification(t.title, {
    body: t.body,
    tag: PUSH_TAG,            // a second buzz replaces the first rather than stacking
    renotify: true,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    // WHICH SCREEN A TAP OPENS, from the payload's one-word enum (fleet-serve pushPayload).
    data: { at: (d && d.at) || 0, open: d && (d.open === 'jarvis' || d.open === 'waiting' || d.open === 'asks') ? d.open : '' },
  }));
});

// Tapping it opens the app — Home, not a deep link. The fleet is one tap from everywhere and
// a URL that named a session would be a second route to keep in step with the app's own
// navigation for no gain.
//   ONE EXCEPTION, AND IT IS A SCREEN, NOT A SESSION: an answer from Jarvis opens the
// assistant, because that is where the answer is. An open window is told by message; a cold
// start gets '#jarvis', which web/src/phone.jsx reads once and clears. Both land AFTER the
// unlock.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  // ...AND A SECOND: an item a master is waiting on opens the Queue, where the list is.
  const open = e.notification.data && e.notification.data.open;
  const to = open === 'jarvis' || open === 'waiting' || open === 'asks' ? open : '';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if ('focus' in c) {
      if (to) { try { c.postMessage({ open: to }); } catch {} }
      return c.focus();
    }
    return self.clients.openWindow(to ? `./#${to}` : './');
  })());
});

// A ROTATED SUBSCRIPTION IS A DEAD ONE, silently. The browser can replace an endpoint
// (an OS update, a reinstall) and the server keeps posting to the old one, where 410
// prunes it and push simply stops with nothing on screen to say so.
//
// This worker cannot repair that on its own: uploading a subscription needs the session
// token, and the token deliberately lives in the page's memory rather than in storage, so
// there is nothing here to authenticate with while the app is closed. So it does the half
// it can — take out a new subscription with the key the page stashed, and leave it where
// the page will find it — and web/src/push.js does the upload on the next open. It also
// compares endpoints on EVERY open, which is what covers a rotation this event never
// fired for.
const PUSH_KEY_URL = './__push-key';        // stashed by web/src/push.js at subscribe time
const PUSH_PENDING_URL = './__push-pending';
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    try {
      const c = await caches.open(VERSION);
      let key = e.oldSubscription && e.oldSubscription.options && e.oldSubscription.options.applicationServerKey;
      if (!key) { const hit = await c.match(PUSH_KEY_URL); if (hit) key = await hit.text(); }
      if (!key) return;
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await c.put(PUSH_PENDING_URL, new Response(JSON.stringify(sub.toJSON ? sub.toJSON() : sub),
        { headers: { 'content-type': 'application/json' } }));
    } catch {}
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                    // never a verb
  const url = new URL(req.url);
  // The two push stash keys are cache entries, not files: nothing must go looking for
  // them on the network, and a 404 for one must not reach the shell fallback below.
  if (url.pathname.endsWith('/__push-key') || url.pathname.endsWith('/__push-pending')) {
    e.respondWith(caches.open(VERSION).then(c => c.match(req)).then(r => r || new Response('', { status: 404 })));
    return;
  }
  // A BYTE RANGE IS THE NETWORK'S, ALWAYS. A <video> asks for its file in ranges — one per
  // seek — and a range answers 206, which the Cache API refuses outright: c.put() of a
  // partial response throws, and the shell path below would turn that into a failed fetch,
  // which iOS shows as a player that never starts. A run's media is also ticketed and
  // per-run (/api/shots/media), so a cached copy would be a stale ticket's bytes kept for
  // nobody. Left to the browser, untouched.
  if (req.headers.has('range') || url.pathname === '/api/shots/media' || url.pathname.includes('/fixtures/shots/')) return;
  const isApi = url.pathname.startsWith('/api/');

  // Left to the browser: a failed fetch is api.js's OfflineError, as it always was underneath.
  if (isApi) return;

  // A PLACE IN THE ADDRESS IS THE PAGE'S, NOT THE SERVER'S. The app keeps its place in the hash
  // (v103 and before: in the query, `?screen=session&p=…`, which a v103 tab can still reload on);
  // every server answers any of them with the same index.html. Keyed by the
  // query, each address a tab had ever reloaded on was a cache miss — the cache-first shell
  // became network-first exactly for a reload — and then a copy of the shell of its own.
  // So a navigation is looked up, and kept, without its query.
  const key = req.mode === 'navigate' && url.search ? url.origin + url.pathname : req;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(key, { ignoreSearch: false });
    const net = fetch(req).then(r => { if (r.ok) c.put(key, r.clone()); return r; });
    if (hit) { net.catch(() => {}); return hit; }       // revalidate behind the paint
    try { return await net; }
    catch (err) {
      // A navigation with nothing cached for that exact URL still deserves the shell.
      if (req.mode === 'navigate') {
        const shell = await c.match('./index.html');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
