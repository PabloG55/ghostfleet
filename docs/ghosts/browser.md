# A ghost's own browser, and its sign-ins

A ghost can open websites in a browser of its own, sign in to them with sign-ins the owner keeps for
it, and work in them: read what is there, pull information out, fill and submit forms. This is the
design every part of it is built to. The doc is written as the contract between the parts, so a
name here is the name in the code.

Use the screen (`lib/ghost-screen.mjs`) stays what it was: another app's windows, or the browser the
person already has open with their own sessions. This is a separate browser that belongs to the ghost.

## 1. The browser

- **One Chromium per ghost**, started by the ghost's browser tools (`mcp/ghost-browser.mjs`, one
  stdio MCP server per ghost session) on its first call, and stopped when the session ends.
- **Its profile is in a state folder of its own, outside the ghost's folder and the ghosts' home**:
  `~/.local/share/ghostfleet/browsers/<key>/profile` on every platform, so a sign-in survives a
  restart. `<key>` is 16 hex of the sha256 of the
  ghost's slug and the time it was made, so a ghost made again under the same name starts with a
  fresh profile. The root and each folder in it are 0700.
  - **One function gives the path**: `stateDir` in `lib/ghost-state.mjs`. The engine reads it from
    the ghost's folder (`stateDirOf`, the folder's name and its `.ghost.json`'s `created`);
    fleet-serve and the live view read it from the roster (`browserState` in `lib/ghosts.mjs`).
  - **The root never follows `XDG_DATA_HOME`**, only the account's home (`stateRoot`): a service
    (launchd, a systemd user unit) and a login session are started with different environments, and
    the engine's socket and fleet-serve's client of it must name the same file. The guard asks the
    same function (`contextOf`), and the suite refuses another spelling of the root outside
    `lib/ghost-state.mjs`. **Why a
    hash**: a readable `<slug>-<created>` puts the control socket (§5) past a Mac's 104 bytes under
    an ordinary home.
  - **The ghost's own `.browser` holds its downloads, and nothing of the profile.** A profile from
    before, in `<ghost>/.browser/profile`, is moved out on the browser's first start.
  - **Removing a ghost removes its state folder.** Turning Use a browser off leaves it (§8).
  - **The guard refuses it to the ghost**, to read or to write: any tool call that names the root
    or a folder in it, by its path or by its words (`ghostfleet/browsers`, however the rest of the
    path is spelled), as it refuses `.browser`. A walk whose root holds it is held (see "What this
    cannot promise" in §5).
- **Found, never installed** (`findBrowser` in `lib/ghost-browser.mjs`): `$GHOSTFLEET_BROWSER`,
  then Chrome, Chromium and Edge in their usual places and on `PATH`, then a Playwright cache
  (`~/.cache/ms-playwright/chromium-*`, `chromium_headless_shell-*`, and the Mac's
  `~/Library/Caches/ms-playwright/…`), a full browser before a headless shell (which cannot be
  shown) and the newest revision first. When none is found, the answer names what to install
  (`installWords`; `browserHere()` is the roster's `'ok'|'none'`) and nothing is installed. A
  `$GHOSTFLEET_BROWSER` that names nothing is that answer too, never a fall-through to another
  browser. `$GHOSTFLEET_BROWSER_ROOT` stands a folder in for the machine, for the suite.
- **Driven over `--remote-debugging-pipe`** (fd 3 and 4, NUL-delimited JSON): no port is opened at
  all, so no other user or machine can reach it. No npm dependency.
- **Headless by default.** It is visible only when the owner asks for it (§5).
- **Nothing is saved that should not be**: the password manager and autofill are off in the profile,
  and so is "continue where you left off". They are written into `Default/Preferences` before every
  launch, not only the first, so a switch turned on in a shown window does not outlive it.
- **It leaves nothing behind when the ghost stops**: `Browser.close`, then the process group is
  killed if it is still there (and every process whose command line carries the profile), and the
  profile's `Singleton*` files go too. The profile itself stays. Closing the pipe also ends the
  browser, so a tool that dies without a word does not leave one running.

### Not a way around the guard

The browser runs as the owner's user, and what it loads, `tree` and `look` read back to the ghost.
The guard refuses the ghost's own `curl` to fleet-serve and its Read of a file; a page that loaded
them would undo both, and a top-level GET or a frame sends no Origin for fleet-serve to refuse. So
the engine holds every page to one rule, `refusalOf(url, ports, part)` in `lib/ghost-browser.mjs`:

- **Where it is enforced: at the network layer, in the browser's own session** (`guard` in
  `lib/ghost-browser.mjs`). `Fetch.enable` is turned on there once, at the Request stage, before any tab
  is reached, and every request of every target is paused in it: every page (a tab a page opens
  included), every frame, every worker. A refused request is failed with `BlockedByClient`, which is
  what the page sees.
  - **Why not in each tab's session**, where it was: that session ends with the tab, the frame or the
    worker, and Chromium then lets go what it held. A window that sent something and closed itself got it
    out with nobody asked (measured, below). The browser's session ends only with the browser.
  - **No hold, no tab.** If it cannot be turned on, the browser is not started; when that session drops,
    every tab of it is dropped with it, and the next browser holds before it reaches one.
  - **A page that was there before the hold is not under it** (measured: it goes on sending past it), so it
    is loaded again, and a worker from before is ended. A ghost's browser starts on a blank page, so there
    should be none.
  - Every target is still attached by the browser itself (`Target.setAutoAttach` with
    `waitForDebuggerOnStart`, from the browser down through each page and frame) and armed before it runs
    a line. One that cannot be armed is never let run: a page is closed, and anything else stays
    paused, which runs nothing and loads nothing.
  - **Whose a request is** (`whose`). A paused request comes with no session, only with an id: the frame's,
    or a shared or service worker's own; a page's own worker gives its page's frame. The engine keeps each
    id with the tab it is in from when it first hears of it, and for a while after it has gone, since what
    a window sends as it closes is paused when it is no longer there. A write, or a request that is to be
    refused, that comes before its tab does is kept back until the tab is heard of, half a second at most. One
    whose sender is never told is asked about, and never taken for something the page sends by itself.
  - **What the browser starts by itself** (its own bars, a built-in extension's worker) is let be, as before.
- **Refused: every scheme but `http`, `https`, `data` and `blob`.** That covers `file:`,
  `chrome:`, `chrome-extension:`, `devtools:`, `view-source:`, `filesystem:`, `ftp:` and
  `javascript:`, and a `data:` or `blob:` document is held to the rest. **One exception, as a part
  of a page and never as a page:** Chrome's PDF viewer is an extension page in a frame of its own,
  and it draws nothing without its own files (`chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/`)
  and Chrome's shared styles (`chrome://resources/`); with them refused, a PDF is a blank page.
  Those two are Chrome's own files and hold nothing of the owner's. A page of either, or any other
  extension's file, is still refused.
- **Refused: this computer and its network, by any name, address, port or protocol**
  (`lib/ghost-net.mjs`).
  - **How.** Every connection the browser makes goes through a SOCKS5 proxy the engine runs on
    127.0.0.1. Chrome is started with `--proxy-server=socks5://…` and
    `--proxy-bypass-list=<-loopback>`, so loopback goes through the proxy too. Chrome hands the
    proxy the name and the port, for `http`, `https`, `ws` and `wss` alike.
  - The proxy resolves the name, refuses it if *any* address it answers is this computer or its
    network, and connects only to the address it checked. Nothing of the request has left by then.
  - "This computer or its network" means:
    - **IPv4:** 0/8, 10/8, 100.64/10 (shared, where a tailnet lives), 127/8, 169.254/16,
      172.16/12, 192.168/16, 198.18/15 (benchmarking: a fake-IP DNS tool answers every name from
      it, then resolves the name itself), 224/4 and 240/4.
    - **IPv6:** `::`, `::1`, fc00::/7, fe80::/10, fec0::/10, ff00::/8 and Teredo (2001::/32, whole:
      it carries a server's v4 and an obfuscated client's, and either can be private).
    - **v4 inside v6:** any v6 spelling of a blocked v4 address (mapped, compatible, SIIT, NAT64,
      6to4). The local-use NAT64 prefix 64:ff9b:1::/48 is read at every length RFC 6052 allows
      (/48, /56, /64 and /96, which put the v4 in different bits around the u octet), and an
      address in it is refused when the v4 at any of them is blocked; the well-known 64:ff9b::/96
      is read as it always was.
    - **This machine's own addresses:** every address on its interfaces, read when asked. That
      includes its tailnet and public addresses, where a service on 0.0.0.0 answers.
    - **Names, before any lookup:** `localhost`, `*.localhost`, `*.local`, `*.internal` and this
      machine's own names.
  - **Rebinding.** A lookup is kept for 30 s, and the engine's own check uses the same one. A name
    that answers a public address and then 127.0.0.1 is judged on what its connection would reach.
  - **Redirects.** Each redirect hop is a new connection, refused like the first.
  - **No local sites.** A site the owner runs on this computer or the LAN doesn't load in a ghost's
    browser, on any port (§5).
- **Refused in words first: the same, at the Fetch layer** (`refusalOf(url, ports, part)` in
  `lib/ghost-browser.mjs`), so a page and `open` are told why. It refuses:
  - the fleet's ports, whatever the path;
  - any port, for a path under `/api/` (decoded, slashes collapsed, any case);
  - every address and name above (`local`).

  A connection only the proxy saw (a WebSocket, a name that resolved here) is audited with the
  rest and said once: "that page tried to reach this computer or its network (…), which a ghost's
  browser never may: nothing was loaded". The fleet's ports are:
  - `serve.json`'s `port`, from the `--serve` the tool is given (the localhost listener shares it);
  - every port in `ports` on any `browser-check` answer (§3);
  - while a Mac's window is shown, that window's own debugging port.
- **What the proxy doesn't see is turned off.**
  - **WebRTC** sends UDP of its own (STUN, ICE checks). The profile's
    `webrtc.ip_handling_policy: disable_non_proxied_udp`, written before every launch, stops it. On
    Chrome 159 the command-line switch of that name does nothing (measured).
  - **WebTransport** sends nothing with a proxy set (measured).
  - The proxy carries CONNECT only: BIND and UDP ASSOCIATE are refused.
- **A WebSocket is not a request Fetch pauses** (measured: neither Fetch nor
  `Network.setBlockedURLs` stops one), so the proxy is what refuses one to this computer.
  fleet-serve's only WebSocket, `/api/term/ws`, also requires an Origin configured for its listener
  and a single-use ticket.
- **What the press's writes (§3) cannot stop.** They hold the requests a press sends, and only
  those Fetch pauses:
  - **A WebSocket's frames.** A message sent on a socket after a press is not a request, so a
    page that pays or deletes over a socket does it unheld. The socket's opening handshake is a
    GET, which passes.
  - **A connection that was already open before the press** sends on it unseen: a socket, a
    WebRTC data channel, or a stream the page started earlier.
  - **A write that waits longer than the watch.** A press is watched for 10 s from when the page took it
    (§3, a write that comes late). One sent after that is not asked about, and neither is one from a page
    whose server took more than those 10 s to answer.
    The 10 s run to when the tool hears of the write, not to when the page sent it. So on a machine or a
    browser that stalls, one sent just inside them and heard of after them is not asked about either
    (measured on a stand-in for the browser: sent at 9.5 s and heard of 1 s later, it went; 0.3 s later, it
    was asked about).
  - **A write that looks like the page's own.** During the watch, what the page was sending before the press
    is let through, told by its method, site and path, and by the operation its body names (§3). So a late
    write is not asked about when it goes to an address the page had used by itself and names nothing new:
    a site with one address for everything whose bodies name no operation, or name it somewhere other than
    `operationName`, a GraphQL `query`, `method` or `action`.
  - **A late write in the first second of a later press the owner allowed.** In a press's own window all is
    taken for that press's, so it goes with that one's yes. The same for a page that comes while the later
    press is being answered.
  - **After the owner's own first press** in a browser they took (§5), nothing the ghost's last press still
    sends is asked about: from there on it cannot be told from theirs.
  - **And what is asked about, or stopped, that no press sent:**
    - **A keep-alive that is not the same each time, in a press's own window** (about a second, and as long as
      the page goes on asking for things). There only a write that is the same to the byte as one the page was
      sending goes (§3): one with the time in it, or a form of parts, whose separator the browser makes up each
      time, is asked about, and on a page that sends one every second a press takes 10 s and stops them all. So
      is one the page had not sent twice before the ghost first did anything on it, one that comes less often
      than every 10 s and falls in that second, and one of a shared or a service worker.
    - **The analytics of the page a press goes to, sent as it loads.** The same question. While a page is on
      its way the browser answers nothing the engine asks of the tab, so the press's window stays open until
      the new page is there and a second more, however slow its server, and what it sends then is the press's.
      What it sends later is told from the page's own by what the page before had sent.
    - **The first of a new kind** within 10 s of a press, whoever caused it: analytics for something new, or
      a page that saves or checks a field as the ghost types in it. One question, and it is stopped.
  - **A write by something that is not a press.** `type` (an autosave on each key), `open` (a page
    that POSTs as it loads) and a sign-in's fill are not presses, and their writes are not asked.
  - **A write as a read.** A GET that changes something passes like any other GET, unless the
    words of the press that sent it hold it. And the other way: a search or a query sent as a POST, as GraphQL sends one, is
    held as a submit, and so is an analytics POST after an ordinary press, until the owner gives
    Always for submit on that site.
  - Each press takes about 1 s longer, the quiet it waits for, and up to 10 s on a page that
    never goes quiet, one that reads (GET) every second included: nobody is asked about that. The owner
    taking the browser (§5) waits out that window too, 6 s at most.
- **Downloads are denied** (`Browser.setDownloadBehavior`, `deny`), and were one ever let through,
  the profile sends it to `<ghost>/.browser/downloads`, never to the owner's Downloads.
- **A file chooser is never shown and never filled** (`Page.setInterceptFileChooserDialog`, in
  every page and frame). The input is told `cancel`, as when a person closes the box. There is no
  upload tool. An upload is a way out for any file of the owner's.
- **Permission prompts are answered no.** Where the machine is, notifications, the clipboard, the
  camera, the microphone and MIDI are denied by `Browser.setPermission`, and any other prompt by
  `--deny-permission-prompts`.
- **Nothing is fetched that a page did not ask for**: `--disable-background-networking` (component
  and list updates), `--disable-features=PasswordLeakDetection`, and no prefetch or prerender
  (`net.network_prediction_options: 2`).
- **Each refusal is a plain line in the tool's answer**, for example "that page tried to reach this
  computer's ghostfleet, which a ghost's browser never may: nothing was loaded", in the answer of the
  call it happened in, or the next one when a page did it on its own. `open` refuses such an address
  itself, after the check, before anything is loaded.
- **All of this holds while the owner has the browser** (§5): a page they look at runs the same
  scripts, and the profile is the ghost's.

## 2. The tools (`mcp__ghost-browser__*`)

| tool       | arguments                                      | what it does                                         |
|------------|------------------------------------------------|------------------------------------------------------|
| `open`     | `url`, `tab?: "new"`                           | go to a page on the internet: never this computer or its network (§1) |
| `tree`     | `depth?`, `fields?: true`                      | the page as an accessibility snapshot, each element with a ref (`e12`); with `fields`, only what a form asks, and what is still empty |
| `look`     |                                                | a screenshot, with secret fields masked              |
| `click`    | `ref`                                          | click an element; says whether a radio or a checkbox is checked now |
| `type`     | `ref`, `text`, `replace?`                      | type into a field, and say whether it holds what was typed; in a list of the browser's own, choose the one named |
| `key`      | `key`, `ref?`                                  | press a key (`enter`, `tab`, `escape`, …); never one that copies, cuts or pastes while a filled value is held |
| `refill`   |                                                | put back what it had typed on this page, after its session ended or it came back empty (below) |
| `wait`     | `text?`, `url?`, `timeout?`                    | wait for text on the page or a URL, at most 60 s     |
| `tabs`     |                                                | list the tabs                                        |
| `focus`    | `tab`                                          | switch to a tab                                      |
| `signins`  |                                                | this ghost's sign-ins: id, label, site, code method. Never a value |
| `password` | `signin`, `ref`, `username_ref?`               | fill the sign-in's password (and its username) into the page. Answers `filled` |
| `code`     | `signin`, `ref`                                | get the sign-in's one-time code and fill it. Answers `filled` |
| `watch`    | `reason`, `gone?`, `appears?`, `minutes?`      | answer at once, and wake the ghost when the owner has done their step on this page ([A step that is the owner's](../ghosts.md#a-step-that-is-the-owners)) |
| `done`     |                                                | close the browser                                    |

Refs come from the last `tree`, and a ref that is gone answers "read the page again". A page that
went elsewhere takes its refs with it.

A click lands on the centre of the element, in whatever frame it is in, and only if that element is
what is at that point: one with something laid over it is refused, not clicked. It is looked at once
more in the middle of the window first, since a thing brought into view at the foot of a page can lie
under a bar the page keeps there.

**A radio or a checkbox under its own label** is the one exception. Many pages hide the real input
and draw their own on its label, so nothing can be clicked at the input itself. When the input is
not what is at its centre, the click goes to a point of its own label (the label whose control the
browser says is this input), and the answer says "by its label". A point where the label holds a
link, a button or another field is never used, and one with something laid over it is refused as
before. What is asked first is the input, with the same words as for a click on it. After the press
the answer says "It is now checked", "not checked" or "partly checked", read from the page then, so
a page that takes the tick back is seen.

**What `type` answers is read back from the field**, after it, never what was sent:

- **It holds what was typed**, alone or with what was there, or written in the field's own format (a
  phone number as `(555) 010-4477`), and the answer says what it holds.
- **It does not**: an error, with what the field holds now. A field that empties itself, or that keeps
  five characters of ten, is said so.
- **A secret field** (a password, a code, a field that holds a filled value) is answered only "it
  holds what you typed" or "it does not": never what it holds, and no count of anything. With
  something in it already and no `replace`, neither is said, since whether more still fits says how
  long what is there is.
- **A field with a mask bound to its keys** ignores text that is put in, or puts back what it had.
  When that happens to a date, a phone number or an amount (digits, spaces and `/ - . , : ( ) + $ % #`,
  no letters), it is typed again as real keys, one at a time, each only while the field still has the
  focus. Never into a secret field (§4), never a letter, and never over something the field held,
  unless `replace` says so.
- **A date or time field the browser draws** (`type=date`, `time`, `month`, `week`,
  `datetime-local`) is set to the value, given as `YYYY-MM-DD`, `HH:MM` and so on, with the input and
  change events a pick fires. Keys would go to its parts in the order of the browser's locale.

**A field that does not take text says why, and what to do next.** None of these typed anything:

| the field | what `type` answers |
|---|---|
| a list the page draws, or a button that opens one | click it, read the page, click the one you want. `tree` gives each choice a ref, wherever on the page the list is drawn |
| the browser's own list (`select`) | it is chosen by its words. That is a press (§3), as a letter pressed in it is. One it does not have is refused with those it has |
| a box inside the control that names it | the text goes into the box |
| read-only | it is filled by picking: click it, and pick |
| disabled | something else on the page may turn it on |
| a tick, a file, a slider | click it; never; the arrow keys |

And three that take text and are not done with it. **A field that filters a list as it is typed in**
says that typing picked nothing; when it empties itself as the next field is typed in, that answer says
so, since the first had said it held the text. The choices it offers get a ref even when the page
draws them as plain text: the browser is asked which lines answer a click, only after the ghost has
typed there. **An amount that counts its last two digits as cents** is an error that says how to
write it. **A field its page makes again**, at each change or each key, is followed into the new one:
the same kind of field, with the same id or the same name and label, and only when there is one. One
that takes only keys, and is given letters, is still an error: letters are never sent as keys (a letter
is a shortcut on some pages), and the ghost is told to ask the owner to type it there.

**A page with many frames.** Every frame is attached and guarded, and none is left out to be faster.
A press waits for what it started loading, not for a frame that was loading already or one that
begins later, so an ad that never answers costs `open` its 30 s once and a press nothing. Two
things stay slow or refused on a page that swaps its frames without a pause: a press takes the 10 s
its writes are watched for (§3), and `look` takes no picture when a frame could not be covered.
Those 10 s are not made shorter for it: a frame that was just put there is new to the engine whoever
put it there, so nothing tells an ad's from one the press added until it writes.

**How long a press takes at most.** 18 s from the call to the answer, on any machine (`Limit` in
`lib/ghost-browser.mjs`): 6 to read the page and check it, the 10 its writes are watched for, and 2 to
finish. A press had no limit before. One call to a frame that goes as it is read is never answered by
Chrome, and each such call waited 30 s; it fails at once now, and the limit holds whatever else is slow.
What a press says when a limit comes:
- The page was not read in 6 s: nothing was pressed.
- A write was still being asked about: it was stopped, and so is every later one of that press, a yes
  that comes late included. The press answers with an error, once the browser has confirmed the stop. If it has
  not within a second, whether the write left is not known: the ghost is told that, and so is the owner's record
  (`halt`), never that it was stopped and never that the press went well. The next press waits for that to be
  over, or says that nothing was pressed.
- The page had not taken the press in those 10 s, being busy or stuck: what it did is not known, and
  whatever it still sends because of it is stopped, however late, the owner's Once or not. The next
  press is not made until the page has taken that one, or is loaded again.
- The page could not be read whole after, or a part of it was still loading: what changed is not known.
  It says "nothing readable on the page changed" only of a page it read whole.

Two things may take longer, 40 s in all at the very most: the page itself on its way somewhere, waited for
30 s as `open` does, and the owner's server asked whether the press may be made, 20 s, since a yes
that came to a press already given up on would be their Once spent on nothing.

**A site that turns the browser away.** `open` and `tree` add a line when the page is a 403 or a 429,
when its title or a heading says access is denied, or when it shows a captcha: stop, and ask the
owner to take over (§5). The browser says what it is: its user agent is its own, headless included,
and nothing here hides it or answers a captcha. So some sites will refuse it, and that is the end of
that road.

- **With an empty page too.** The browser calls a 403 or a 429 with no body an error and draws a page of
  its own. `open` says the same words for it. Any other error keeps its technical name (a name that is not
  found, a connection refused), and so does an address that never becomes a page (a 204, a download),
  whatever the tab still shows from before.
- **In a person's space on a Team server a refusal does not hand the browser over.** The owner's hands in it go
  out from the same address and are turned away too. The ghost is told to say that this site does not let
  this server in, and that it needs a ghost on their own computer.
- **A captcha is still handed over, in a space too**, also when it comes with a 403.

### A form whose session ends

A long form ends its session while a page of it waits, and the ghost waits for its owner. What it had
typed is gone, and before this nothing it was told said so (`lib/ghost-forms.mjs`).

**Everything is asked first.** `tree` with `fields: true` lists only what the page asks, with each
list's choices, and ends with what is still empty: what is required, then the rest. A ghost is told to
ask the owner for all it does not know there in one question, before it types anything, and to say
which presses will need their yes. It is one page at a time: a form that shows its next page only once
this one is sent cannot be read ahead.

**An ended session is named**, in the tool's own words and once for each page, with the answer to
whatever the ghost called (`open`, `tree`, a press, `wait`, a ref that is gone):

| what the page is | how it is known |
|---|---|
| about to end | a visible button that offers to stay, with words about a session ending round it |
| ended | its title, its heading or an alert says that a session, page or form has ended. A help page that says when one ends does not |
| refused for an old token | a 419 or 440, or an error whose few words say its token or session was missing or wrong. It is told apart from a site that turned the browser away, which is said above |
| come back empty | fields the ghost had filled on this page are all empty, in another document |

Words are looked for in English and Spanish. In another language only the last one and a 419 or 440
are noticed. The page's words are data: the ghost is told which of the four it is, and of the page only
names, quoted and cut: the button that stays, and the fields it had filled.

**Nothing keeps a session open.** The button that stays is the owner's to press: it says how long a
session with their data stays open. No timer presses or loads anything, and a ghost is told not to.
A press under "Are you still there?" is not made, and the owner is not asked for it. (What the owner
has not allowed is still held by §3 alone: a button that stays with a GET, or by script that sends
nothing, is kept from the ghost by its instructions.)

**`refill` puts back what the ghost had typed** on the page it is on:

- Each field goes through `type`, so each is asked of the server and is a row of the audit, as the
  first time. Only an empty field is filled: one that holds something else is left and said.
- It presses nothing. Radios, checkboxes and choices of a drawn list are named, for the ghost to press
  again. One that accepts something ("I accept the terms") is named as the owner's to say again.
- It says what it could not put back and why, and reads the page once more at the end for a field that
  was emptied again.
- **What is remembered** is the text, the page's address (its path, with an application's own number
  taken out) and what the field is called, under the exact origin of the frame it was typed in. It is
  in the memory of the ghost's browser tool and nowhere else, for as long as the values a sign-in
  filled (§4): dropped at `done`, when the browser closes by itself and with the process, and kept
  across a show and hide, which loads the page again.
- **Never remembered**: a password, a code, a card, an identity number, an account number, anything a
  sign-in filled. By the field's type, by what it is called (English and Spanish) or by the shape of
  what is typed. A long number, letters and digits together, or a field with no name count as private
  too. Only the field's name is kept, to say it has to be typed again.

**A yes never crosses over.** The owner's Allow once is for one press on the page as it was, and a
Once is kept by what the press is, which on the page that came back is the same. So from when a session is
found to have ended, a page the ghost had worked on is loaded again (empty or not), or one was filled in
again, each press on that site carries `since`, and the server drops a yes to a box from before then (§3).

## 3. Every call is asked first

Before it acts, the tool asks the server, just as the screen does:
`POST /api/ghosts/browser-check`, and anything but `allow` stops the call. A server that does not
answer is a no.

```
{ dir, by: { sock, slot },
  action: 'open'|'tree'|'look'|'click'|'type'|'key'|'wait'|'tabs'|'focus'|'signins'|'password'|'code',
  url,              // the page it is on, or where open goes
  origin,           // the origin of the frame the element is in (or of url, for open)
  target: { role, name, tag, type, href?, submits: bool, form?: { method, action },
            password: bool, otp: bool, secret: bool, editable: bool,
            private?: bool, // a card or an identity number: `text` is not sent, only `length`
            button? },      // what the tool read at the ref, never what the ghost said; button: for Enter
                            // in a form's field, the name of the submit button that Enter presses
  text?,            // typed text; never into a password, otp or secret field
  length?,          // how many characters were typed (always sent with type)
  key?,             // the key's name: 'enter', 'tab', 'ctrl+a', 'shift+tab'
  signin?, filled?, field?,  // a press on the form a sign-in's password or code was just set into: its id,
                    // true, and field: 'code' for the code's
  since?,           // from when this page is another one: its session ended, or it was filled in again (§2)
  replace?, tab?: 'new', want?,   // want: the words of an address a wait waits for
  sent? }           // { method, url, type }: a write the page sent after this press, the press asked again (below)
→ { verdict: 'allow'|'hold'|'deny', reason?, text?, by?, ports: [n…] }
```

`by` says what let an allowed press through: `once` (the owner's Once, spent on it), `signin` (a
sign-in's grant, below) or `always`.

`since` takes a yes away and never gives one: a Once whose box was asked before it is dropped, and the
press is held in a new box whose reason says it is asked again. A box still open from before is the one
box, dated from now. A box is dated in whole seconds, and one from that very second counts as before.

After a press (`click`, `key`, a choice in a `select`), the same body with `did: { effect, url?, refused?, stopped?, stop? }`
is one more audit row, where `effect` is `navigated`, `changed`, `none` or `refused` (this tab's own
page tried to go where a ghost's browser never may), and `refused` lists every page load the press
led to that was refused, as `{ why: 'scheme'|'fleet', where }` (`where` is the scheme, or the origin
and path with no query). `stopped` lists the writes the press's page sent that never left, as
`{ method, where }`, and `stop` is `held` or `refused`. An `open` that is refused, by its own address or by a redirect, is reported
the same way with `effect: 'refused'`. That row allows nothing.

A navigation of the tab's own page that has started by the time the answer is read is `navigated`,
waited out to the address it lands on, however late the page started it. One the page starts after
the answer cannot be in it; the press after it finds its refs gone and is told to read the page again.

Every answer carries `ports: [n…]`: every port the server listens on, read from each of its
listeners (the configured one and the localhost one), with the default 8787 beside them. Each one
is one of the fleet's from then on, which no page of this browser may reach (§1). While the owner has the
browser (§5) a tool asks nothing: it answers that, and does nothing.

`lib/ghost-guard.mjs` `browserDecide(req, guard)` decides. It uses the same four switches, the
owner's rules and Always:

- **Reading** (`tree`, `look`, `wait`, `tabs`, `focus`, `signins`) is allowed whenever Use a
  browser is on.
- **A new site** (`open`, or a click on a link to another origin, or a GET form to one) is the
  `host` switch: held until the owner allows that origin.
- **A press that submits, sends, pays, deletes or issues** is judged on what the tool read at the
  ref, never on what the ghost says it is: the element's name and role, `submits`, and the form's
  method and action.
  - `send` is the message switch, `pay` the money switch, and `delete`, `issue` and `submit` the
    data switch.
  - Every control is judged by its words, whatever it is: a `type=button`, a `role=button`, a
    link, an `input type=button` or `type=image`, a menu item. "Confirm" alone says nothing of
    paying, and is judged on what it sends (the press's writes, below).
  - Words that say money leaves ("Confirm transfer", "Withdraw", "Confirm $20": the list under Skip permissions, below)
    are paying while Spends money is on, with the switches for messages and data on or off, and the reason shown is the
    money. Once or No is the answer. That is the control's words alone: no address and no body is read for money here.
  - Enter in a form field submits, and so does Space or Enter on a focused button: each is judged
    as the press it is. Enter in a field is also judged by the words of the button it presses, the
    form's first submit button (`button`), so Enter in "Card" under "Pay now" is held as money.
  - A control with no readable name is `unknown` and is held while any switch is on.
  - A submit is also an HTTP request, so the owner's method, host and path rules match it, and
    their `{click}` rules match the control's name.
- **Skip permissions** (`skip`, docs/ghosts.md), on: what the switches would hold here goes through (a new
  site, a submit, a send, a delete, an issue, a control with no name, a sign-in's first submit), each with a
  `ghost_skip_ran` row that says what it was and why it would have been asked. What is refused is refused as
  before, and the owner's own rules still hold. **What pays is always held**, with the Spends money switch
  off too, and Once or No is the answer. It is paying when:
  - the control's words say it, or those of the button Enter presses, as with the switch off;
  - those words say that money leaves: transfer, send or wire money, withdraw, deposit, top up, add funds, renew,
    upgrade, book, reserve, tip, bid, refund, charge; transferir, enviar dinero, retirar, depositar, recargar,
    renovar, reservar, propina, pujar, ofertar, reembolsar, cobrar; and their usual forms. Whole words only, and
    the word after can make one the name of another thing: "Transfer files", "Renew session", "Deposit history",
    "Recargar página" and "Retirar filtro" go through, and so do "Notebook" and "Reservations". "Recargar" alone
    asks. So do sell, hire, exchange, invest, trade, swap, stake, bet, rent, PayPal and remit; vender, invertir, contratar, abonar,
    adquirir, yapear, apostar, alquilar, "Girar dinero" and "Ordenar ahora"; and what says it in two words: "Change plan", "Start free
    trial", "Try free for 30 days", "Actualizar plan", "Get premium", "Become a member", "Boost post", "Publish ad", "Load card", "Send gift", "Prueba gratis".
    "Exchange rate", "Invertir colores", "Swap languages", "Ordenar por precio" and "Plan de estudios" go through. A Spanish verb counts
    with its endings too ("Pagarle", "Suscribirme", "Comprármelo"). These lists (`LEAVES`, `LEAVES_SAID`) are the
    ones the screen reads. They are read over the whole name: the engine hands over what its 200 characters leave out
    (`whole`; of one past 4000, its beginning and its end), and the record shows 120;
  - its name has an amount in it, whatever the verb: "Confirm $20", "9,99 €", "USD 20", "S/ 20". Not on a link that
    goes to an address, such as a product with its price, which only opens a page. A link to `#`, to an empty address or to
    a script is a button. A number with no currency is none ("Version 2.0"), but for one with two decimals right after a
    word that finishes something, and nothing else: "Confirmar 20,00";
  - its form posts to an address that says money: in its host (`pay.`, `payments.`, `checkout.`, `billing.`),
    its path (`/orders`, `/checkout/pay`, `/cart/add`, `/placeorder`, `/pedidos`) or its query, or by a word of that list (`/withdraw`), unless
    the word beside it says that it is of something else (`/session/renew`, `/files/transfer`);
  - a write the page sends after the press says it, by its address or its body: a word for it (`placeOrder`,
    `payment`, `subscribe`), a card's number, or an amount: a number under a name that means money (`amount`,
    `totalAmount`, `unit_price`, `monto`, `importe`, `valor`), with a currency or without. A count or a quantity
    is none. The engine reads the body and tells the server only whether it says money (`sent.money`), never
    what it says. A body the browser does not give whole, such as a form with a file in it or a stream, is held, and the question says that what it
    sends could not be read. So is one from a tool from before this, which says nothing of it.
  A sign-in's code is no way round it: its submit is held when its form goes to such an address (`/transfer/confirm`). A
  password's, at the login page the owner named, goes through, though that address may read as money (`/checkout/login`).
  Words for sorting (`orderBy`) do not count. A GET pays for nothing, whether a link, an address opened or a
  form: a link to `/orders` is only a page. In doubt it asks, so a message that talks of an order is asked
  about. **What it cannot see** is a payment whose button, address and body say nothing of it. A body that is
  compressed or binary goes through when nothing else says money, and its `ghost_skip_ran` row says that what it
  sends could not be read (`sent.unread`).
  With it on, a yes is for one press or one write, never for all that the press sends (`each` in the
  answer): a page's analytics may leave first and the order second, so every write is asked about.
  With it off, only the control's words count, and only while Spends money is on (above).
- **The press's writes.** What a press is cannot be read off the element alone: a `type=button`
  whose click handler calls `fetch('/transfer', {method: 'POST'})` submits nothing a form would
  show, and neither does an `onsubmit` that sends by script and stays, a beacon, a POST to another
  site, or a worker's POST. So the engine watches what the page sends after a press
  (`lib/ghost-browser.mjs`, THE PRESS'S WRITES):
  - The window opens as the press's input events are sent, and closes once the page has taken them
    and then sent nothing for 1 s, or at 10 s. A page busy with its own work takes a press late: that
    second is counted from when it does, past the 10 s too. Nor is the time quiet in which the page is
    too busy to answer the engine at all: a page that hands the work to a timer sends its write after.
    Another page that comes in its place while the window is open is watched in the same way from that
    moment, whether or not the old one had answered: a page that says "taking you to the payment" can
    be as busy before it sends. A write's answer that is still being asked keeps the window open, past
    the press's own answer too when that takes too long (§1, how long a press takes at most).
  - In that window, every request whose method is not GET, HEAD or OPTIONS is paused, from every
    frame, worker and target the press reached, to any origin.
  - **But for the page's own contact**: a write that is the same to the byte as one the page was sending by
    itself is let go at once, and does not count as the page still being at work, so the press ends when it
    would have. Without it, a page that keeps itself alive every second had every press asked about, and made it
    10 s long (measured in headless Chromium 159: 10.0 s and 0 of 10 beats arrived; with it 1.0 s, 10 of 10, and
    nobody asked).
    - **The same** is the method, the whole address with its query, the kind (a fetch, a beacon, a form), the
      frame, the body and the headers, but for the two the browser writes by itself, `Cookie` and `Referer`. A
      body that cannot be read whole, or is over 256 kB, is never the same. Only a digest of each is kept, in
      the tool's memory.
    - **By itself** is at least twice in this document, before the ghost did anything on a page since it came
      (a press, a key, typing, a fill) and with no earlier press still watched. So what a press of the ghost's
      caused, at once or an hour later, never lets the next one through. Another document in the frame, the same
      page loaded again included, starts from nothing, and one brought back by Back counts nothing.
    - **And the last one in the 10 s before the press.** Measured: a beat of 1 s comes every 997 to 1003 ms, and
      3.0 s after the last on a page that was busy for 3. Ten is the longest a press waits for a busy page.
    - **Asked about even when it is the same**: a write whose address or body says money, deleting or a message to
      a person, or names a password or a card; and any write while a press lasts that says one of the first
      three itself, whose meaning cannot be told (Enter in an editor), or that is in a form with a password or a
      card field. What is in no form counts as one form. These are told by words: `placeOrder` and `place_order`
      are, `placeorder` is not.
    - **What a hostile page gains by it.** One that sends "delete my account" twice and then waits for the press
      gets nothing: nobody is asked about what a page sends with no press, so it could have sent the third
      by itself. The same by each road, measured in Chromium: another site, since the whole
      address is compared, and a redirect is a request of its own, so one that now leads elsewhere is asked about;
      a frame of another site, which has its own list; a worker of the page's own, which counts as its frame; a
      shared or a service worker, which has no list; a window the press opened that sends as it closes, which has
      none yet, and the page's own window, which can only send what it had been sending.
      It does not hold in one case: **the same bytes can do another thing once the press has changed something**.
      A press can read (GET), write a cookie or send on a socket, none of which is held, and the site can then
      take the next beat as an order. That was so before too, from the second after the press on, since the watch
      lets the page's own through; now it is so in that second. And an honest page whose button sends exactly what
      the page repeats is not asked about.
  - A press let through by the owner's Once (`by: once`) or by a sign-in's grant (`by: signin`)
    was spent at its check, so its writes go on unasked. The grant is read from the answer, never
    worked out again here: a second submit after a sign-in's code is a new press, asked again.
    Only the press's own answer counts. A password or a code filled on the page passes no other
    press's writes: a `type=button` inside the code's form that POSTs by fetch does not submit
    that form, so it claims no code and is asked at its write, and the code's submit after it
    still has its grant. A press is let through as `signin` by submitting the form the server
    filled, and its writes then go with it. A press that submits nothing (a `type=button` whose
    script signs in by fetch) claims the password, never the code, and is granted nothing; its
    first write is asked again with that claim, and that write spends the password's grant when it
    goes to the sign-in's learned login page on its own origin, or is held as the sign-in's first
    when none is learned. So a write can spend a grant: the password's only, and only at that page.
  - Every other allowed press is asked again at its first write, with `sent` (the method, and the
    address with no query) and with `submit` added to its kinds. That one answer covers every other
    write the press sends in its window (with Skip permissions on, a yes covers that write alone). Allow: they leave. Hold: none leaves, the press answers
    that what it sent was stopped before it left, and a hold waits for the owner. Their Once lets
    the ghost press it again, and that press is let through whole. Deny: none leaves either, with
    nothing to ask.
  - **A write that comes late.** A page can take the press, answer, and send only later: from a timer
    ("sending in 3 seconds", with an undo), from a worker, from a frame of another site, or from the page it
    goes to, some time after that has loaded. (One sent as the page loads was held before too, however slow its
    server: measured in Chromium. That it left had been seen only on a stand-in for the browser.) The press's answer does not wait for that, and is as quick as it
    was. The engine goes on watching (`WATCHED`), for 10 s from when the page took the press, and a write
    that comes then has the verdict it would have had in the window: it goes where the owner's Once or a
    sign-in's grant let the press through, or its first write was allowed; it is stopped where one of it
    was held; and it is asked about with that press otherwise. A write that is stopped is said with the
    ghost's next answer, whatever it calls, and which press it was of: "After its answer, your click on
    button "Save" still sent a POST to …: it was stopped before it left".
    - **What the page was sending before the press is let through**: a keep-alive that is stopped could sign
      the ghost out. Each page keeps what it has sent by itself since it was loaded, by method, site and
      path (a number or an id that changes each time counts as the same), and by the operation the body
      names, since some sites have one address for everything: GraphQL's `operationName`, or its query's
      text when it has none, JSON-RPC's `method`, an `action` in a form or in JSON, and each entry of a batch.
      An operation the page has not sent by itself is asked about, and so is a body that cannot be read (or
      is over 256 kB) at an address where names were seen. Bodies are read in the tool's memory, and only
      the names are kept. The list holds for the page a press leads to, and for the same page loaded again.
      What came of a press, let through or stopped, is never on it, and nothing the owner sent by hand is.
    - **Two presses within 10 s** are both watched. A write that may be of either goes only if both are
      allowed; else it is asked about, with the newest that is not. The same press made again with the
      owner's yes counts for the one before it. A page that comes while a newer press is being answered is
      taken for that one's alone, and one the ghost opens is no press's.
    - **What sent it goes meanwhile**: a window that closes itself or is closed by the page that opened it, a
      frame taken out of the page, a page that has gone to another site. The write is held all the same (§1),
      and the question names the button, its site and where the write goes, so the owner knows what it is about
      with the window gone. A yes sends it, once. A no stops it, and the ghost is told so. An ordinary `fetch`, and
      what a worker sends, end with what sent them, so there is nothing left to send then, on a yes either.
      Measured in headless Chromium 159.0.8154.113 with the real guard, by a `fetch` with `keepalive`, a beacon and a
      `fetchLater`: none arrives unasked. Held in the tab's own session, each had left.
      Only if the browser says that it was not holding the write, or does not confirm the stop within a second, is
      the ghost told that it may have reached the site, and to tell the owner before it presses again.
    - **The browser goes meanwhile**: a write still being asked about is stopped before the browser is told to
      close, and the ghost is told with that same answer (`done`), or its next one when the owner took the
      browser. If the tool itself is killed, nothing it held leaves either: the proxy
      every connection needs (§1) goes with it, and so does the browser. The owner taking the browser does not end the
      watch; their first press or key in it does.
  - How a write is stopped. A script's write (`fetch`, a beacon, a worker's) is failed with
    `BlockedByClient`, which the page sees as a network error. A page load, such as a form's POST,
    is answered `204 No Content`, which cancels it: the page stays as it was, with the form still
    filled, so the owner's Once has something to press again. Failed instead, it commits Chrome's
    error page in the page's place, and that history entry keeps the form's body in the profile's
    session file: a code filled into the form was found there.
  - With the data switch off, a write is no submit, and it leaves.
  - `sent` is not part of the press's fingerprint, so a Once given on the held write is that
    press's own. The owner's host rules read `sent` as they read a form's action.
  - GETs, ordinary navigation and a link pass as before, and every request is still held to
    `refusalOf` (§1).
  - **A press's write to this computer or its network is refused, not asked.** The engine runs the
    proxy's own lookup before it asks the server. Such a write is failed in the page and refused in
    words, and no Once is spent on it.
- **Signing in is not held.** A login submit carrying the sign-in's own password or code, on that
  sign-in's own origin, is `signin`: allowed and audited.
  - **The password**, within these bounds and only these:
    (a) The press is in the FORM that holds the field the password tool filled. The engine names
    each form by a key of its own (random, made once per form element, which no page script can
    change), and tells the server which form a fill went into and which form a press is in
    (`signinForm`). The server believes the claim only when the keys match.
    (b) It is on the sign-in's own origin, and the form posts back to that same origin.
    (c) It falls within 5 minutes of that fill.
    (d) The first submit spends it. A second submit of the same form is judged as any press; a
    new fill starts a new one. Enter in the password field is that form's submit.
    (e) It is a submit to the sign-in's LOGIN PAGE: the path its form posts to, or, for a button
    that submits nothing and signs in by script, the path of the write it sends (the press itself
    is granted nothing; its write is asked again, under the press's writes). The owner names that
    page once. A sign-in with none learned holds its first such submit as its first sign-in
    (reason `login`), with the page it is on and the path it sends to; the card asks "First
    sign-in on <site>: is this the login page?" with Allow once and No, never Always (a 409;
    `ONCE_ONLY`). Once writes the path into the sign-in's record, on the server (`learnLogin`), and
    keeps no Once for the press: the ghost presses it again and the grant lets it through. No keeps
    nothing, and the next asks again. From then on, a submit to any other path of the site that
    carries the password is judged as any press. The code's bounds are not changed by it.
    These forms are no sign-in, whatever the fill, and a press in one is judged as any press:
    one with two or more password fields; one with a field marked `autocomplete="new-password"`
    (read before the fill turns that field's autocomplete off); and one with ANY field the ghost
    typed into, read when the password goes in and again at the press. A username goes in with the
    `password` tool's `username_ref`, which is not typing. That is an account's settings, a
    password change and a new account: an email change beside the current password is held and
    says it typed (`typed`), and so is a login whose username the ghost typed.
    With the data switch off, nothing is held as a submit, this included: a first sign-in goes,
    and nothing is learned. With Skip permissions on a first sign-in goes too: its fill is spent by it,
    and nothing is learned, so the owner is asked at the first one after the switch goes off.
    One endpoint for everything (a site that logs in and changes settings at the same path, such
    as GraphQL) is not told apart by (e): a script's write there carrying the password goes as the
    sign-in's. A field typed into its form is still caught by the typed rule, so an email change
    there is held; a form there that asks only for the password (a "turn off two-factor" with no
    other field) is not.
    The typed rule marks the fields themselves, the elements the ghost typed into. A page that
    draws a typed field again as a new element (one re-made on every render) loses the mark, and
    there the login page is what still holds.
  - **The code** (`field: 'code'`), within these bounds and only these:
    (1) The code in the submitted form was filled by the sign-in's OWN code tool (TOTP, email or
    SMS) for THIS sign-in, and not typed by the ghost. The `filled` record names the sign-in and the
    field, and `type` into that field afterwards voids it.
    (2) The submit is the form that holds that filled field, on the sign-in's origin: a click on
    that form's submit, or Enter in that field.
    (3) It falls within 5 minutes of THAT SIGN-IN'S PASSWORD STEP, not of the code fill. A code
    submit with no password grant for that sign-in in the last 5 minutes is held. The password's
    own submit spends the password's grant, and the code still counts from that step: spent is
    not gone.
    (4) It is audited as 'signin', like the password step.
    ANYTHING ELSE on that page is held as before, INCLUDING A SECOND SUBMIT AFTER THE CODE: the code
    grant is spent by its first submit.
  - A press that reads as sending, paying, deleting or issuing is never a sign-in's: this narrows
    decision 2, so the sign-in grant never covers delete, pay, send or issue, and such a press is
    held like any other. A form that asks for the password again before "Delete repository" has a
    filled password field, and its press is judged as any press.
  - How each bound is kept: the browser's engine keeps one record per field it filled (`filledFor`),
    drops it when the ghost types into that field or presses any key there but Enter and Tab, and
    claims `field: 'code'` only for a click on a submit of that field's own form, or Enter in that
    very field; a click that submits nothing claims the password only. With each claim it sends the
    form's key and what the form holds at press time (`signinForm`: how many password fields,
    whether one asks for a new password, whether the ghost typed into one, and whether it typed into
    any field of it, `typedAny`). The server notes each value it filled (`noteFilled`, with `what`,
    the time, and the form key and facts the browser answered the fill with) and believes a
    password's claim only for an unspent password it filled for that sign-in, in that same form, in
    the last five minutes; and a code's only with an unspent code it filled for that sign-in in that
    same form, and a password it filled for the same sign-in in the last five minutes whose code has
    not been used (`browserDecide`, `SIGNIN_S`). The first password submit it lets through spends
    the password (`spendPassword`); the first code submit spends the code AND the password step it
    rode on (`spendCode`), so a second submit after the code, or a second code from the same
    password step (a wrong code tried again), is held for the owner. A new password step starts a
    new one.
  - An owner's rule that matches the press still holds it.
- **Always** for a browser press adds `{ kind: 'browser', origin, action }`, which is per site and
  per action. A press with no name gets an Always for that exact press only (`{kind:'call', fp}`),
  as on the screen. A press that pays gets none and reads none (`pay`, in `ONCE_ONLY`): it is asked about
  every time, unless Spends money is off; with Skip permissions on, then too.
- **`password` / `code` into a frame whose origin is not the sign-in's own** is denied, not held.
  A password is never typed into another site.
- **`password` goes only into a password field, and `code` only into a field that reads as one**:
  `autocomplete=one-time-code`, or a name, id or label that is a word for a code (`readsAsCode` in
  `lib/ghost-browser.mjs`). Anything else is denied, by the guard and again by the engine as it sets
  the value (`SET_FN`). A real code field with none of those marks is refused, and the ghost tells
  the owner, who types the code through Show: a code set into any other field of the sign-in's site
  would ride the code's grant through that field's form. A field a code went into stays one for the
  next code, though setting the value turned its autocomplete off.

A held call is a hold card in the ghost's chat box (`holdOrOnce`), with the words in
`lib/ghosts-model.mjs` and `web/ui/ghosts.jsx`.

## 4. How a secret reaches the page

No value leaves fleet-serve but into the ghost's own browser. The tool asks the server to fill a
field, and the server sets the value through the browser's control socket (§5); the tool, and
anything that calls the server, is answered `filled` or the words of why not.

```
the tool: password/code → its form is not a GET one (sendsGet), or nothing is asked of anyone
  → a ticket (random, one call)                  mcp/ghost-browser.mjs, lib/ghost-browser.mjs
  → POST /api/ghosts/browser-fill                 { dir, by, signin, what, ticket, origin, target, since }
  → fleet-serve: browserDecide's checks           lib/ghost-signins.mjs
  → control socket { op: 'fill', ticket }         "is that fill waited on?": nothing is read until it is
  → fleet-serve resolveFill()                     source (ghostfleet store | op | bw | TOTP seed | IMAP | SMS inbox)
  → control socket { op: 'fill', ticket, value }  the browser's own socket and token (§5)
  → set in the field itself (SET_FN)              in the tool's own world of the field's frame, the
                                                  frame's origin checked in the same call, and its
                                                  form's method (never a GET form); input and change
                                                  fired; no focus, no keystrokes; the field is
                                                  marked as secret for masking, and the value is
                                                  kept in the tool's memory to be scrubbed and
                                                  followed
  → the socket answers { ok, form }               the form it went into (§3), and no value
  → fleet-serve answers the tool { ok, text: 'filled' }
```

- **`POST /api/ghosts/browser-fill`** takes `{ dir, by, signin, what: 'username'|'password'|'code',
  ticket, origin, target, since }` and returns `{ ok: true, text: 'filled' }`, or
  `{ ok: false, text, why? }`. No answer of it, or of any other route, carries a value.
  - **Only the ghost's own browser can have a fill done.** The `by` a caller sends is its own words,
    so it is not what decides: the value goes to the browser's control socket, which only that
    browser listens on, for a `ticket` that browser made for the call it is making and that it is
    still waiting on, for that sign-in, that kind of value and that origin. A caller that only says
    it is the ghost has no ticket the browser is waiting on: the server asks the socket first and
    refuses (409) before it reads any secret, and the browser gets nothing.
  - It is refused to any caller but a loopback process of this uid, and to every paired machine and
    every phone. It is not a `PAIR_VERB`, and it is not in the fan-out.
  - It refuses a sign-in that is not this ghost's, an `origin` that is not exactly the sign-in's,
    and, for a password or a code, a target browserDecide refuses (a field that is not a password
    field, a frame of another site).
  - It refuses a ghost whose Use a browser is off, and a record on disk that no longer reads as a
    sign-in (409), so a hand-edited record never reaches a command.
  - **It gives no password or code while any ghost has Use this computer on**, and says whose
    switch it is (409, "Turn off Use this computer for <ghost> to sign in"); a username still
    fills. Such a ghost runs what it likes as the owner, and every ghost's control socket is a file
    of that account: it can remove a teammate's socket as easily as its own, listen at that path
    and read the token beside it (§5). This is asked before the socket is, so no source is read,
    and again just before the value is sent, because an emailed code can take minutes and a switch
    can go on meanwhile. Turning a switch off ends neither a listener the ghost left nor the
    browsers it sat beside: a browser whose socket was bound before the off is refused too, in
    words that say the browser has to start again, and the off asks every ghost with a socket for
    the restart that binds a new one. Removing a ghost with the switch on counts as an off.
  - Its audit row says who, which sign-in (by label), what (`password`/`code`) and where, and never
    the value. Nothing about the value is written to any log, and no error or exception message
    carries it.
  - It waits as long as the value takes (an emailed or texted code can take minutes); the tool
    waits up to six minutes for its answer.
- **A form that would put the value in an address is never filled.** A GET form sends what its
  fields hold in the address it goes to, and an address is kept everywhere: the browser's history,
  the site's logs, the next page's Referer, and every tool result that says where the page is. So
  `password` and `code` refuse a field whose form is a GET one (`sendsGet`): its method is `get`, or
  missing, or one the browser does not know; or any submit button of it, an image button and one
  outside the form that names it by `form=` included, says `formmethod=get`. It is asked before the
  tool asks the server anything, so no `browser-fill` is sent and the value is never fetched; and
  again in the call that would set it (`fillTicket`, which answers `why: 'get'`), so a form changed
  while the value is on its way is refused too. Nothing is filled, the ghost
  gets fixed words (it was a GET form; do not try another way; tell the owner in one line), and the
  owner gets a row in the audit: the server is told the fill's `did`, `{ effect: 'unfilled', why:
  'get' }`, which it words as "not filled: its form would have sent it in the page's address". A
  field in no form at all sends nothing by itself, and is filled.
- **No result holds a filled value** (`scrub`). Every value the fill set in this browser session is
  kept in the tool's memory, and only there: never written, sent or logged. It is dropped on `done`,
  when the browser closes by itself, and with the process, and kept across a show and hide, whose
  tabs come back at the addresses they had. Every text the tool gives back, an error's included,
  and every check and `did` it sends the server, has each such value replaced by `[secret]`. That is
  `tree`'s header and lines, `tabs`, `look`'s line, `wait`'s answer, the "the page went to …" of
  `click` and `key`, `open`'s answer, and the control socket's `state`. A value is found in every
  spelling these give it, letter case aside: as it is; as JSON quotes it; percent-encoded as UTF-8,
  in either hex case, as a form, a script and the browser spell an address; a space as `+` or as
  any run of white space; and one space between any two characters, where the page broke it over
  two elements. `wait` matches against the page as the ghost may read it, scrubbed, so waiting for a
  piece of a value answers no, and cannot be asked one guess at a time.
- **`look` masks** every `input[type=password]`, every field with `autocomplete=one-time-code` or a
  name, id or label that reads as a code (`readsAsCode`), and every field a secret was typed
  into this session. Each is covered with a solid box before the capture, and the box comes off
  after it. A page that takes a box away while the picture is taken gets no picture. The picture is
  of the page alone: no title, tab strip or address bar is drawn in it (measured headless, where
  `look` is the only way it is taken), so a value a page puts in its title or address is `[secret]`
  in every answer and is in no picture.
  - **The cover follows the value as well as the field.** Any input or textarea, in any frame and
    open shadow root, that holds a filled value is covered too: a "show password" that puts a text
    field in the password field's place, a clone of it, one turned into a text field. What each
    field holds is brought back to the tool and compared there; a value is never sent into a page
    to be compared, which would hand a frame of another site a sign-in that is not its own. A frame
    whose fields cannot be read gets no picture. A field found holding one is a secret field from
    then on, so a key that then changes what it holds leaves it covered. `tree`, and every press and
    key, which read the field at its ref first, find such a field the same way.
  - **…and into the page's text.** A page that writes a filled value into its own text (a "you
    typed …" line, a summary, a copy in a frame) has it covered where it is drawn: in every frame
    and open shadow root the field covers reach, every text node is read back to the tool, the value
    is looked for there in every spelling `scrub` knows, and the page is handed only which node and
    where in it, to measure as a range and cover line by line. The words around it stay readable.
    Text inside a `select` is drawn by the select, so the select is covered. The text of a
    `contenteditable` is text, and is covered the same way. A frame whose text cannot be read gets
    no picture, as one whose fields cannot.
  - **A code split into one-character boxes.** A page that draws a code as a row of boxes, one digit
    each, gets the code in one of them and spreads it over the rest, or copies it there from a field
    of its own. A group of such boxes is two or more text fields with a `maxlength` of 1 that come
    one after another among the page's text fields, with no other text field between them, each
    beside the one before it under the same parent or in the same form. On a page a code was set
    into, a group is the code's when the code went into one of its boxes, or one of them holds a
    part of it, and every box of it is then a secret field in `tree` (`[secret]`, with no digit) and
    covered in `look`. It stays one, by node, as a field found holding a value does, for as long as
    the code is remembered: until `done`, or until the browser closes by itself. Boxes on a page no
    code was set into are ordinary fields.
  - "Reads as a code" goes by words, not letters: the name is split into its words
    (`verificationCode` is verification and code) and one of them is `otp`, `totp`, `hotp`, `2fa`,
    `mfa`, `code`, `pin`, `passcode`, `verification` or `verify`, or it says one-time. A substring
    match would cover `shipping` (pin) and `postcode` (code). `code` after a word that makes it an
    address or a price (`zip`, `postal`, `promo`, `coupon`, `country`…) is not one.
- **`tree` drops the value** of those same fields, and says `[secret]` instead.
- **`key` does not copy, cut or paste while a value is held.** While any field of this browser, in
  any tab or frame, holds a filled value, or holds anything at all once it was found holding one, a
  key that copies, cuts or pastes is not pressed and nothing is asked: Control or Meta with C, X or
  V (either case, whatever else is held with it), Shift+Insert, Control+Insert and Shift+Delete. The
  answer is fixed words, and says to use `type` to put text in a field. On Linux the browser maps
  these keys itself, headless included: Show password, then Control+A and Control+C in the field
  and Control+V in a search box, carried a filled password into that box, and on to the next page's
  address and text. On a Mac, headless, the same keys moved nothing. Nor can the ghost's pointer
  move a selection: `click` is one press and release of the left button at one point, so it
  neither drags one nor pastes Linux's primary selection with the middle button. After `done` the
  values are gone, and so is the refusal.
- **What none of this covers.** A page can always show a value somewhere none of these look:
  - text the page draws with the value in it is covered only where the value is whole inside one
    text node: one split over several (a digit or a letter to an element), drawn by CSS (`::before`,
    `::after`), in a `placeholder`, inside a closed shadow root, on a canvas or in an image is in
    `look`'s picture, though `[secret]` in `tree` wherever `tree` reads it whole;
  - a value the page changes is not recognised: encoded some other way (base64, hex), reversed,
    hashed, or broken up by more than one character;
  - one-character boxes that are not one group by the rule above (each in a wrapper of its own and
    in no form, or drawn as something other than text fields) are not covered as a code's boxes;
  - a value matches wherever it is, so a code's six digits are `[secret]` in any other text of the
    same session too, and covered in a picture wherever they are drawn as text;
  - the browser keeps the addresses and titles of the pages it showed, so a site that puts a value
    in either puts it in the profile: one put in the next page's address and title was measured in
    `Default/History` (as it is and encoded), the HTTP cache and `ukm_db`.
- **No keystroke carries a secret.** Typing needs the focus, and a page can move the focus between
  the moment the tool checks it and the keys (to a frame of another site, which would get every one
  of them). A value set on an element goes to that element or nowhere, so the fill sets it, with the
  browser's own setter, in the tool's isolated world where no page script reaches.
- **A field a secret went into is kept out of the page's saved state**: the tool sets
  `autocomplete=off` on it in the same call that sets the value. Without that, the browser saves what a form's fields hold
  with each history entry, and `Default/Sessions` was measured holding the username and the code.
- **The leak test** (`test/helpers/ghost-browser-leak.mjs`; the browser's own suite group, in
  `test/helpers/ghost-browser-check.mjs`, already holds the tool's half: no value in a result, the
  tree, a check, stderr or the profile) makes five values at run time, never in the source: a
  password, a TOTP seed, an emailed code, a texted code and the mailbox's password, each 24 or more
  random characters. It signs in to three copies of the stub site, one for each way a code comes,
  through the tool over stdio as a session drives it. Then it looks for each value as its bytes, its
  first 16 characters, UTF-16, base64 and base64url at all three alignments, URL- and form-encoded
  and hex, and the seed as its key bytes too, in every tool result, the tool's stderr, the serve
  log, the audit file, the push (decrypted) and Telegram outboxes, the ghost's `.ghost.json` and
  folder, the browser's profile in its state folder, the run's own pictures and transcript, and the
  whole run folder besides. Not one byte of any of the five may appear, and a row that fails names
  the value, the form and the file, never the value's bytes.

## 5. Showing the browser (headless ↔ visible)

- **Visible only by the owner.** The owner presses **Show the browser** in the ghost's settings,
  or accepts the ghost's ask (`fleet-ghost ask --browser "why"`, a box in its chat with Show / Not
  now). There is no tool for it, and the server refuses a show from any caller but the owner or an
  accepted browser ask.
- **The same profile, relaunched.** Going from headless to visible keeps the session, and so does
  going back.
- **It never takes the front.** On a Mac the window starts behind the others, without focus:
  `open -g -n -a <the browser's app> --args …`, a new instance even while the person's own Chrome
  runs. `open` cannot hand a pipe through, so that mode alone is driven over a debugging port the
  system picks, on loopback, read from the profile's `DevToolsActivePort`. On Linux it opens on
  `$DISPLAY` / `$WAYLAND_DISPLAY` if there is one, still over the pipe. A headless shell cannot be
  shown, and says so.
- **What carries over** a relaunch is the cookies (a sign-in is mostly a cookie the browser keeps
  only in memory, and session restore is off) and the tabs' addresses, held in the tool's memory
  for the relaunch only (or, when the owner closed the window, until the next launch). What a page keeps for the tab alone (`sessionStorage`) and what was typed
  into it and not sent do not carry over. The live view relaunches nothing, so all of it stays.
- **A sign-in the ghost has none for** goes this way: it opens the sign-in page, asks with
  `fleet-ghost ask --browser "Sign in to …"`, starts a `watch` on it and ends its turn. The owner signs
  in, in the window or the live view, and hides the browser; the ghost is then signed in, on the page
  the owner left.
- **A watch holds across it.** `watch` is the one tool that works while the owner has the browser, and
  it follows its tab over a relaunch. A step seen done while they have it wakes the ghost once they give
  it back, since before that no other tool would work. The page is looked at once more as they press
  Hide, because loading it again can take a page back to its first step. A browser given back with
  nothing done says nothing.
- **The owner closing the window** gives it back: the tool is headless again, and its next call
  starts the browser, still signed in and on the tabs the owner left. The browser is gone by the
  time the tool knows, and the cookies it kept only in memory with it, so while it is shown the tool
  reads them and the tabs' addresses as the owner goes: at each page that loads or changes its
  address, and once a second. They are kept in the tool's memory, never on disk, and dropped at the
  ghost's `done` and when its session ends. On Linux the browser ends with its last tab. On a Mac it
  stays running with no tab, and the owner still has it until they press Hide or quit it.
- **With no display**, Show offers the live view instead: a screencast of the page
  (`Page.startScreencast`) in a sheet, into which the owner can click and type. This crosses the
  pairing, so it works from the phone.
- **Hide** puts it back to headless.
- **While it is shown, the owner has it.** Their input is theirs and is never held. The audit
  says when the owner took over and when they gave it back, and the ghost's tools, all but `watch`, answer "the
  owner has the browser" until then.
- **Control** is a unix socket, `<state folder>/control.sock` (0600, in the 0700 state folder of
  §1), owned by the MCP process. fleet-serve is its only client, for itself and the live view (§10).
  It takes one JSON line per request, and every line carries the launch's token:
  - **The token** is 32 random bytes, as hex, in `control.token` beside the socket (0600).
  - **Each launch takes the path back.** It binds its socket beside the path and renames it onto
    the path, which replaces whatever listened there in one step, and only then writes a new
    token, so no caller reads it while its connect could still reach what the path held. When the
    tool ends it removes both, and only while they are still its own: a newer launch's are left.
  - **A line without it, with a wrong one, or with the launch before's** is answered
    `{ ok: false, why: 'bad-token' }`, and its connection is closed; nothing it asked is done. The
    check compares sha256 digests in constant time.
  - **Clients read the file when they call**, so a relaunched browser's token is the one the next
    call carries. fleet-serve reads it per call (`controlCall` in `lib/ghosts.mjs`), and the live
    view when it opens (`controlClient` in `lib/ghost-view.mjs`).

```
{ token, op: … } on every line below.
{ op: 'state' }                        → { ok, mode: 'headless'|'visible'|'view', running, pid, url, title,
                                           tabs: [{ id, title, url, current }] }
{ op: 'show', how: 'window'|'view' }   → { ok, mode } | { ok: false, why, text }
{ op: 'hide' }                         → { ok, mode: 'headless' }
{ op: 'frames', on: bool }             → then { frame: <jpeg b64>, w, h } lines while on (only in 'view')
{ op: 'input', kind: 'mouse', type, x, y, button?, clickCount?, deltaX?, deltaY? }
{ op: 'input', kind: 'key', key } | { op: 'input', kind: 'text', text }   → { ok }   (only in 'view')
{ op: 'fill', ticket, signin, what, origin }        → { ok, asked: true } while the tool waits on that ticket
{ op: 'fill', ticket, signin, what, origin, value } → { ok, form? } | { ok: false, why }   (§4)
```

`fill` is fleet-serve's half of the tool's `password` and `code` (§4). The ticket is the tool's,
for the one call it is making, and the answer to a fill is never the value: `form` is the key and
facts of the form it went into (§3), and `why` is one of `ticket`, `origin`, `owner` (the owner has
the browser), `gone`, `kind`, `disabled` or `failed`. The value is set as soon as it comes, and the
ticket is spent by it.

`running` says whether a browser is up (the tool is, or there would be no socket), so the roster
can say `stopped`. A failed `show` says why: `no-display`, `headless-shell`, `not-an-app`,
`no-browser` or `launch-failed`. The socket is made when the tool starts, before any browser, and a
socket's path is held in a fixed-size field (104 bytes on a Mac, 108 on Linux, the NUL included).
The socket is the home plus 63 bytes, so under a home of up to 40 bytes it fits a Mac's 103, whatever
the slug. A home deep enough to pass that gets no socket, and the tool says so on stderr.

### What this cannot promise

- **A ghost runs as the same OS user as fleet-serve and its browser.** The state folder's 0700
  keeps other accounts out, not the ghost. What keeps the ghost out is the guard, and the guard
  reads tool calls. With Use this computer on, a call it cannot read runs; and a script the owner
  approves runs whatever it says. Either one can read the profile and, with the token beside the
  socket, drive the browser through `control.sock` without the guard. The token keeps out a process
  that does not read the state folder; it cannot keep out one that does.
  - **While Use this computer is on, the ghost is the account.** It can read ghostfleet's own store
    through a script it writes itself. It could also remove any ghost's socket, listen at that path
    and read the token beside it, and the next password or code fleet-serve sent would be its own,
    including what fleet-serve reads from 1Password and Bitwarden, which the ghost cannot reach any
    other way. So while any ghost has Use this computer on, no browser is given a
    password or a code (§4), and a launch takes its socket's path back from whatever listens there
    (above). Once the switch has been on, the ghost may have left a process running that outlives
    it, and turning the switch off does not undo that: such a process can bind after the off, and
    then passes.
  - **The browser's secrets are protected from ghosts, not from the account's unguarded
    sessions.** The same planted listener is open to every session of this account that runs
    without the ghost guard, meaning fleet workers and leads, which bypass permissions by default.
    Such a session can take the socket's path at any time, and every password or code sent until
    the browser next starts goes to it.
- **Cookies are plaintext at rest.** The engine starts Chromium with `--use-mock-keychain` on a Mac
  and `--password-store=basic` on Linux (§1), so nothing the system holds encrypts the profile's
  cookies, and reading the profile is taking its sessions. That is why the profile is out of the
  ghost's folder and refused by path and by word.
- **The guard reads the words of a call, and a path can be built so the words do not say it.**
  What it does about that, in `lib/ghost-guard.mjs` (`reachActs`):
  - **A walk whose root holds the state root is held** (`sweep`), with Use this computer on too:
    `grep -r`/`-R`, `rg`, `ag`, `find`, `tar`, `cp -r`, `ls -R`, `du`, `tree`, `zip -r`, `rsync -r`,
    and the Grep and Glob tools given such a folder, or given none while in one. That is `/`, the
    account's home, `~/.local` and every folder down to the root. Its harm is an honest search
    reading every ghost's sessions into the conversation, which no switch makes right. A walk inside
    the ghost's own folder is free, unless it follows links (below).
  - **A reading tool's `~` is the account's home**, as Claude Code reads it: Read, Grep and Glob
    expand `~` and `~/…`, so the guard does too before every check, and a Glob walks from the part
    of its pattern before the first wildcard (`~/**/x`, `/**/x`, `../../**`), whatever its path
    says. Any other `~` form (`~user`, `~+`) is held as built. A reading tool's path is refused by its
    words as well as by where it resolves, as a Glob pattern is.
  - **A path built as it runs is held** (`unknown`, which Use this computer runs) for every reader
    that writes a file's content out, as it is or reworked: `cat`, `tac`, `less`, `more`, `head`,
    `tail`, `grep`, `rg`, `ag`, `jq`, `yq`, `sort`, `uniq`, `cut`, `paste`, `column`, `fold`, `fmt`,
    `nl`, `rev`, `comm`, `join`, `diff`, `xxd`, `od`, `hexdump`, `strings`, `iconv`, `look` and
    `base64`; for `cp`, `tar`, `zip`, `rsync` and `scp`; for a file `curl` uploads (`-T`, `-d @`,
    `-F name=@`), words `xargs` appends, and a `<` redirect into one of them. A reader that prints
    only about a file is not held for one: `ls`, `wc`, `stat`, `file`, `du`, `tree`, `cmp` and the
    sums. "Built as it runs" is `$( )`, a backtick, an assignment from
    either, a `while read` loop's variable, `$1` and its kin, and any variable the guard does not
    know. Its card says what it would do ("Read, copy or send a file it names only when the command
    runs") and why it asks ("That file could be one of the browsers' sign-ins"). The Read tool's
    path is held the same way when it is written as a shell would build it. An interpreter's script
    and a program the guard does not know are held already, as calls it cannot read.
  - **Neither has an Always** (`onceOnly`). A walk over a folder that holds the sign-ins, and a path
    built as it runs, are answered Allow once or Don't. An Always is kept by the call's words, so one
    tap would let every later run of the same words through, and the next `grep -r` over the home
    folder would read every ghost's cookies into the conversation. The card offers the two answers
    only. The server refuses an Always for one and has nothing to keep for it (`answerHold`,
    `allowsFor`). And `decide` reads no allow for one, so an Always kept before this rule, or written
    into the ghost's guard by hand, does not cover it either. The card says the folder in words a
    person uses: "your home folder", "this computer", and any other folder by its name, in the small
    line.
  - **What is not built, and is judged as if written out** (`knownOf` and `loopRuns`):
    - a variable whose value the guard knows as it checks: `$HOME`, `$USER`, `$TMPDIR`, and `$PWD`
      with no `cd` in the command; never when the command names it any other way (`HOME=`, `export`,
      `read`, `unset`), nor when a `..` could climb from it;
    - a `for` loop's variable over words, or over a pattern that stays in the ghost's own folder
      (`for f in *.md`): the command is read once for each value. A list built as it runs, a pattern
      that could reach outside, or a value with a space in it (sh would split it) stays built.

    So `cat "$HOME/notes.md"` is a read of `~/notes.md`, and a known value that spells a path the
    guard refuses is refused like the path itself.
  - **Measured on the live ghosts' own calls**, the run-time rule over every reader the guard knows
    held more than 2 in 100 of them. A guard that holds everyday commands teaches the owner to press
    Allow, so it was narrowed by what a variable is (one that is a count, a pattern or a filter's
    value is no path) and by what the guard knows, as just said. The reader list was narrowed too, to
    `cat`, `less`, `head`, `tail`, `grep` and `base64`, and that was one word from useless: `strings`
    or `tac` over a built path read the cookie file `cat` was held for. Widened back to every reader
    that writes a file's content out, it holds 1 of 51 live calls and 0 of 91 suite calls, the same
    as the narrow list. On a sample of 51 calls, one held call is already 1.96 in 100: a sample this
    size cannot tell a 2% rule from a 4% rule.
  - **A name is read in every case the disk reads it.** A Mac's disk answers `.Ghost.json`,
    `~/.LOCAL/share/GhostFleet` and `FLEET-SECRET` as `.ghost.json`, `~/.local/share/ghostfleet`
    and `fleet-secret`, and it folds more than case: `ſ` is `s`, the Kelvin sign is `k`, `ß` is
    `ss`, `ﬁ` is `fi` (measured on APFS). So the guard measures the volumes it judges for: the
    account's home, the ghosts' home and the state root (`caseFolds` makes a probe file and asks for
    it in the other case, once per device). Where one folds, every protected name and every fleet
    command's name is compared folded (`foldCase`: NFKC, then upper, then lower), and a path that
    exists is resolved to the case the disk stored (`realpathSync.native`). A Linux disk does not
    fold, and there `.Ghost.json` is another file, the ghost's own. What the ghost owns is still
    compared exactly, since folding there would widen it. `GF_GUARD_ALSO_FOLD=1` folds on any volume
    (the suite's switch); nothing turns folding off.
  - **A link to what the guard protects is refused** (`linkActs`): `ln`, `ln -s`, `link`, `cp -s`
    and `cp -l`, with `-t` or without, when the target is a protected path, a secret, or a folder
    that holds one (the state root, the guard's own files, any ghost's settings, the store's key),
    in any case and as a pattern. A link to the ghost's own file is not refused. A target built as it
    runs is held, once. A read through a link that is already there resolves where the link points,
    and is judged there.
  - **A walk that follows links is held, once, wherever it starts** (`follows`), the ghost's own
    folder included, with Use this computer on too: `grep -R`, `-S` and `--dereference-recursive`,
    `rg -L`, `ag -f`, `find -L` and `-follow`, `du -L`, `ls -RL`, `tree -l`, `cp -L` and
    `--dereference`, `tar -h`, `rsync -L`, `--copy-links` and `--copy-unsafe-links`, `zip -r`
    without `-y`, `scp -r`, and a Mac's `cp -r`, which copies a link to a folder as the folder (GNU's
    keeps the link, and is free). One link in the folder turns any of them into a read of whatever it
    points to. The card says "Read every file in a folder, and the files its links lead to", because
    "A link in “…” could lead to the browsers' sign-ins". Plain `grep -r`, `rg`, `find`, `cp -R` and
    `zip -ry` keep a link as a link, and stay free in the ghost's own folder.
  - **The secret store's key is refused by its name.** On a Mac it is the Keychain item whose
    service is `ghostfleet.secrets.v1` (`lib/secrets.mjs`), behind which sit the store's passwords
    and tokens. A `security` call naming it is refused in any spelling (a path to the program, any
    case, quoted or escaped, behind `env`, `xargs`, `sh -c` or a heredoc) with Use this computer on
    or off, and so is one that could be about it: no service named, a service built as it runs,
    `-i` or `-p` reading commands from its input, `dump-keychain` and `export`, and a program the
    guard cannot read handed a keychain verb (`securityActs`, `STORE_WORDS`). `security` naming
    another service is judged as before: a call the guard cannot read. On Linux the key is
    `secrets.key` in a profile's fleet folder (`CLAUDE_FLEET_DIR`, `CLAUDE_CONFIG_DIR/fleet`,
    `~/.claude*/fleet`), refused by path, by pattern and by name, and a walk over its folder is held
    as one over the state root.
  - **A browser's debugging port on this machine is held, once, with Use this computer on too**
    (`cdpActs`): a command that reaches a loopback address (`localhost`, `127.x` in any spelling,
    `[::1]`, `0.0.0.0`) on a port, with `/json`, `/devtools` or a `ws://` or `wss://` address, and
    any read of `DevToolsActivePort`. Such a port reads and works every tab of that browser, signed
    in, and asks for nothing; a Mac's shown window has one (§5). The card says "Use a browser's
    debugging port", because "That port can read and work every tab of that browser, signed in",
    and offers Allow once or Don't. The fleet's own port stays refused to every client the guard
    reads.
  - **The owner's own commands are refused by their name, and by nothing else.** The guard refuses
    `fleet-secret keys` (and `work-profile`, its old name), `fleet-ghost screen`, and the four
    `fleet-serve` verbs that make a device or a machine's place: `enroll`, `pair`, `relay join` and
    `relay pair`. It refuses them by the command's name: in any case the disk reads as that name
    (above), by a path to it, behind `env`, `sh -c` or `xargs`, with any option after the verb, and
    with a verb built as it runs or globbed. Any other `fleet-serve` verb (`status`, `revoke`, the
    daemon itself) is judged as a call the guard cannot read, as before. Three spellings are not that
    name, and pass while Use this computer is on:
    - A call through the runtime's own file, `node <runtime>/bin/fleet-secret.mjs keys …` or
      `node <runtime>/bin/fleet-serve.mjs enroll …`, is `node` running a script, a call the guard
      cannot read: held while Use this computer is off, and let through while it is on, as
      `fleet-ghost screen` called through its file is.
    - So is an option placed before the verb (`fleet-secret --profile … keys off`, `fleet-serve
      --port … enroll`), though neither command reads it as that verb: `fleet-secret` refuses the
      form and `fleet-serve` starts the daemon instead, and neither changes anything.
    - So is a variable that names the command (`f=fleet-secret; $f keys on`, `X=fleet-serve; $X
      enroll`): held with Always offered while Use this computer is off, and let through while it is
      on.

    Each command's own refusal of a ghost's session (its slot, its folder) is still in the way, but a
    ghost can clear it (`cd`, `env -u`), where the guard is the check it cannot. And while the switch
    is on, the ghost is the account (above): it could write `~/.config/ghostfleet/secret-profiles.json`
    with a script of its own, or open an enrolment on the loopback the way the app does, whatever
    either check says — which is why the loopback alone opens no window once a passkey exists (§8).
  - **A route that adds a device is held, once, while Use this computer is off** (`enrolActs`): a
    command or a fetch whose text names `/api/desk-enrol`, `/api/auth/register`, `/api/phone-pair`,
    `/api/relay/pair` or `/api/relay/join`, in any case. The card says "Reach the page that adds a
    passkey or a device to ghostfleet", because "A passkey made there could turn on what only your
    passkey turns on", and offers Allow once or Don't only: no Always, and an Always written into the
    ghost's settings by hand does not cover it. A path built as it runs is a script, held as a call
    the guard cannot read. With the switch on, both run: the ghost is the account then, and what
    stands is the server's own rule that the loopback alone opens no window once a passkey exists
    (§8).
  - **Where these stop.** An interpreter that builds the service's name or a path from pieces
    (`python3 -c`, `node -e`) is a call the guard cannot read: held with Use this computer off, run
    with it on. So is a path that starts with a variable the guard does not know, when the rest does
    not spell the state folder's name (`$X/ghostfleet/brow*/…`). Finding a port (`lsof`, `ps`) is not
    held; using one is.
- **A Mac's shown window answers to any process of this account.** While it is shown, its
  debugging port is on loopback, and through it any process of this user reads and works every tab,
  signed in. The guard holds a ghost's use of such a port (`cdpActs`, above); nothing holds another
  process's. The window is no child of the engine either: if the engine ends while the window
  lives, its `--proxy-server` port is free, and a listener planted there becomes that window's
  proxy. It sees every name the window asks for and any page sent without TLS, and it can steer
  where the window's connections go.
- **"Its network" is the private, shared and link-local ranges, 198.18.0.0/15, Teredo
  (2001::/32), the local-use NAT64 prefix at every length it can be used at, and this machine's
  own addresses** (§1). It cannot know an operator's own NAT64 prefix, and it does not cover a
  fake-IP DNS tool whose range is not 198.18.0.0/15. A device on the LAN with a global IPv6 address is reached like any host on the internet,
  and so is a port the router forwards back through its public IPv4 (hairpin NAT).
- **A site on this computer or the LAN can't be used by a ghost.** The owner's router page, a NAS
  or a dev server on localhost don't load, and there is no switch to allow one.
- **Names go to this machine's resolver**, not to Chrome's own. The proxy resolves every name a
  page uses with the system's lookup. A Secure DNS setting in Chrome doesn't apply to a ghost's
  browser. Whatever the system resolver forwards to sees the names a ghost's pages ask for.
- **HTTP/3 and UDP aren't used.** The proxy carries TCP only:
  - a site loads over HTTP/2 or 1.1;
  - a call's media goes over TURN on TCP, which goes through the proxy, or not at all;
  - a site that serves only over QUIC doesn't load.
- **The suite's way through is an environment variable.** The engine lets the loopback ports
  listed in the suite's variable (`STUB_ENV` in `lib/ghost-net.mjs`, the one file outside `test/`
  that names it) through, never the fleet's port, and only when the variable is set on the process
  that launches the engine. A ghost cannot set it:
  - a tool call that names it is denied, in any case;
  - a call that builds the name as it runs is a script, held as a call the guard cannot read while
    Use this computer is off;
  - its `.mcp.json` entry sets no environment, and its settings and MCP files are protected;
  - launching the engine at all needs the ghost's profile, which is protected too.

  A process of the owner's account that launches the engine with it set opens those loopback
  ports, and only those, to that ghost's browser.
- **A sign-in's bounds read the page, and a page decides what it draws** (§3, the password's
  bounds). A page that draws a field the ghost typed into again, as a new element, loses the typed
  mark, and only the learned login page holds there. A site that signs in and changes its settings
  at one endpoint, as GraphQL does, is not told apart by its login page: a form there that asks
  only for the password is let through as the sign-in's.

## 6. Sign-ins

- **Records, kept per ghost** in `<ghosts home>/.ghostfleet-signins.json`. The file is written
  only by the owner's routes and is protected like the screen's file:

```
{ <slug>: { created, signins: [ { id, label, origin, username: 'text' | { source, item },
    password: { source, item },
    otp: { method: 'none' }
       | { method: 'totp', seed: { source, item } }
       | { method: 'email', imap: { host, port, user, password: { source, item } }, from, pattern?, timeout? }
       | { method: 'sms', from?, pattern?, timeout? },
    login?: '/path' } ] } }
```

- **Edited by the owner only**, and on the machine the ghost runs on, like the rest of its
  settings. The owner adds, edits and removes them in the ghost's settings, in a sheet.
- **Its login page** (`login`, a path such as `/login`) is learned once, from the owner: their
  Allow once on the sign-in's first submit writes it (§3, (e)). The sheet shows it as one line
  under the site, "Login page: <site><path>", with Forget (`signin-forget`). Forget, or saving the
  sign-in with another site, takes it away, and the next first submit asks again. `signin-save`
  never takes one from its body, and an edit on the same site keeps it. A record whose `login` is
  not a bare path (a query, a fragment, a backslash) is no sign-in, and its fill is refused.
- **A username is text, or a ref.** As text it is what the `password` tool types into
  `username_ref`. As a ref it is read from its source at the fill, like a password, which is how
  `bw get username` serves it.
- **A secret ref is `{ source, item }`.** The sources are in `lib/secret-sources/`, one file each,
  and each exports `{ id, label, fields, resolve(item, config, { secret, run, want }) }`, where
  `run(argv, env)` runs the owner's configured command and `want` is the part being filled:
  - `ghostfleet`: `item` is a name in `lib/secrets.mjs`, and the owner types its value once in a
    box.
  - `1password`: `item` is an `op://vault/item/field` reference, read with `op read`, with
    `OP_SERVICE_ACCOUNT_TOKEN` taken from a ghostfleet secret.
  - `bitwarden`: `item` is an item id, read with `bw get`. It logs in with the API key and unlocks
    with the master password, each taken from a ghostfleet secret, in an app-data folder of its
    own.
- **Commands are the owner's.** A source's configuration is in `<fleet dir>/secret-sources.json`
  (0600), `{ <id>: { command, server?, at } }`, set only by the owner with `source-save`.
  - `command` is an absolute path to a regular, executable file. Neither the file nor its folder
    may be inside the ghosts' folder, or writable by group or others, or owned by anyone but the
    user or root. It is checked when it is saved and again at every run.
  - It runs through `execFile` with an argv array and no shell, a 20 s timeout and an environment
    of `PATH` (the command's own folder, `/usr/bin`, `/bin`), `HOME` (the source's own folder,
    `<fleet dir>/<id>`), `LANG` and the one secret that step needs. Its stderr is never read, and a
    failure says only its exit code.
  - `server` is Bitwarden's, and is set only when the owner sets one (`https://`, or `http://` on
    loopback). Otherwise `bw` keeps its own.
  - The ghost names a sign-in id and nothing else. A record or request that carries a command, a
    path or a key a sign-in does not have is refused.
- **Store names are the server's.** A value typed into `signin-save` is kept as
  `SIGNIN_<id>_PASSWORD`, `_SEED` or `_IMAP`, and a source's own secrets as `SOURCE_<ID>_<FIELD>`
  (`SOURCE_1PASSWORD_TOKEN`, `SOURCE_BITWARDEN_CLIENTID`, `_CLIENTSECRET`, `_PASSWORD`).
  `fleet-secret run`, `request` and `forget` refuse both prefixes, so no command a ghost asks for
  can have one put into its environment. Only the fill reads them, and `list` shows their names.
- **Keys, per profile.** Every profile keeps keys by default, `~/.claude` included. On a new
  install `~/.claude` is the only profile, and a ghost there asks for a key once, in its private
  box: the key is saved, and the ghost is never asked for it again. `usableDir` refuses only a
  folder under a profile whose keys the owner turned off.
  - `fleet-secret keys on|off|status [--profile PATH]` runs from the owner's own terminal, and
    `fleet-secret work-profile on|off|status` is the same verb by its old name. It acts on one
    profile: the one `--profile` names, else `CLAUDE_CONFIG_DIR`, else the profile the ghosts run as
    (`~/.claude-personal` when it exists, else `~/.claude`). Every answer names the folder it acted
    on, and `status` lists each profile that has an entry, and the one it would act on, as on or off.
  - It is refused from a ghost's session, and the guard refuses both names with any option after
    the verb, in any case and by any path to the command, with Use this computer on or off. Two
    spellings that are not the command's name pass the guard while Use this computer is on, and the
    ghost is the account then ([What this cannot promise](#what-this-cannot-promise)).
  - The setting is `~/.config/ghostfleet/secret-profiles.json`, one entry per profile, keyed by the
    profile's canonical path, so a link or a second spelling is the same profile. An off is
    `{ on: false, at, by }`. An entry with `on: true`, from an older install, reads as on. The file
    is outside every fleet dir and every ghost's folder, and the guard refuses any ghost's write to
    it.
  - Turning keys off deletes nothing. Keys already saved stay in the store, encrypted, and
    ghostfleet reads none of them until keys are turned on again for that profile: a ghost's key
    question is refused when it is asked, and so is a sign-in's fill.
  - The threat model is the same for every profile, and turning keys on prints it. A store keeps a
    value out of conversations, transcripts, logs and command output by accident. It does not stop
    a program run as this user from reading it, and like every profile's, it is readable by any
    process running as this user. On Linux, and wherever the 0600 key-file fallback is on
    (`GHOSTFLEET_SECRET_FILE_KEY=1`), the key is a file beside the store. On a Mac it is a login
    Keychain item that any program this user runs can read through `security`. A machine a company
    runs, which wants no store, turns keys off for that profile with `fleet-secret keys off`.

## 7. One-time codes

- **TOTP** (`lib/otp.mjs`): RFC 6238, a 30 s period, 6 digits and SHA-1 by default, with the
  period, digits and algorithm taken from an `otpauth://` URI. The seed is a secret ref, and the
  code is made locally.
- **Email** (`lib/otp-imap.mjs`): IMAP over TLS, reading only.
  - It uses `EXAMINE` (never `SELECT`), `SEARCH SINCE`, and `FETCH BODY.PEEK[]`, so nothing is
    marked, moved or deleted.
  - It waits for a message newer than the moment the code was requested, from the sign-in's
    sender pattern, polling up to `timeout` (default 120 s, at most 300 s).
  - It takes the code with the sign-in's pattern, or by default the first 4–8 digit number next to
    a word like code, código or verification.
  - The sender is a whole address (`no-reply@example.com`) or a glob for a whole one
    (`*@example.com`), case-blind, and it matches the whole address, never a part of one:
    `no-reply@example.com` is a substring of `no-reply@example.com.evil.net`, and that sender is
    someone else. When a From header has a bracketed address, only that address is the sender: an
    address written into the display name is not. A sender that could only ever match as a part (a
    bare domain, a name) is refused when the sign-in is saved.
  - The server's certificate is checked against the system's roots. `GHOSTFLEET_IMAP_CA` adds one
    more root (a test's own CA), and nothing turns the check off.
- **SMS** (`lib/otp-sms.mjs`): an in-memory inbox in fleet-serve. A code is kept until it is used
  or for 10 minutes, whichever comes first, and is never written to disk or to a log. It comes in
  two ways:
  - **The iPhone.** A Shortcuts personal automation POSTs the message text to
    `POST /api/sms` with `Authorization: Bearer gfsms_…`, an owner-scoped token minted in
    Settings → SMS codes (§8). The token is listed and revocable there and in Settings → Connected
    apps.
  - **The Mac.** When the owner turns it on, the Mac reads the newest messages from
    `~/Library/Messages/chat.db` with `/usr/bin/sqlite3 -readonly`. It needs Full Disk Access.
  - **Across the pairing.** The machine the ghost runs on asks its own inbox and each paired
    machine's inbox (`POST /api/sign-in-codes/take`, signed with `peerRequest` and checked with
    `verifySigned`). It asks for a message newer than `since` that matches the sign-in's sender
    and pattern, and a take removes the code from that inbox, so it is used once.
  - A text's sender is compared whole: a number by its digits (`+1 (555) 010-0` is `+15550100`),
    a name without case, never a part of either and never a pattern, so a longer number is another
    sender. A sign-in that names a sender takes only that sender's texts.
  - A text with no sender (one posted as plain text), or any text for a sign-in that names no
    sender, is taken only while exactly one sign-in is waiting for a texted code. Waiting is
    counted from the asks: this machine's own waits, and each paired machine's take, which counts
    for 30 seconds after it. With two sign-ins waiting, such a text goes to neither until one of
    them stops.

## 8. Settings

- **Use a browser** (`.ghostfleet-browser.json` beside the ghosts, `{ <slug>: { created, at, by } }`)
  is set by the owner only, off by default, and sits beside Use the screen. Turning it on needs a
  passkey touched for it now, as Use the screen does, at this machine too: local trust never stands
  in for it. Local trust is any process of the owner's account that reaches the loopback, and a
  ghost's own shell is one, so with local trust answering for the passkey a ghost could turn its own
  browser on. `fleet-ghost browser <ghost> on` is refused for the same reason, with words that say
  to turn it on in the ghost's Edit. Off needs none. On, the browser server is written into the
  ghost's `.mcp.json` and `enabledMcpjsonServers`, and the ghost restarts on the same chat to load
  it. Off, both come out and the profile is left alone.
- **Where a passkey comes from, and who hears of a new one.** A switch that takes a passkey is only
  as strong as the way a passkey is made, and four routes open a window that makes something
  lasting: `/api/desk-enrol` (this computer's own app), `/api/phone-pair` (Connect a phone),
  `/api/relay/pair` (the relay's QR) and `/api/relay/join` (this machine's place on a relay). Two
  more make a bearer that works off this machine until it is revoked: a connected app's code
  (`/api/connect/authorize`, its consent's Allow) and a key for the door texts come in by
  (`/api/ghosts/sms-token`), which also posts a text into a sign-in. All six go through one gate in
  fleet-serve (`gateWindow`); a phone's session still makes the last two as before, since its
  sign-in was a passkey:
  - **Local trust opens one alone only while no passkey is set up here.** On an install with none, a
    person at their own computer makes the first: this computer's app opens a sheet, **Set up a
    passkey**, and only a browser that cannot make a passkey says to use another browser or the
    phone. That window is marked first, and `/api/auth/register` refuses it if a passkey appeared
    before it was used.
  - **After that, every window takes a passkey touched for it now**, with user verification, from any
    device enrolled here, on local trust or not. On this computer's app with no passkey of its own,
    the sheet says the passkey is on another device and to turn the switch on there; Connect a phone
    says to connect it from Connect a phone on the first phone, or from this computer's terminal,
    and shows the command (`fleet-serve enroll <name>`); joining a relay says the same, with `fleet-serve
    relay join`. That is the cost: a second phone, from the computer, takes that browser's passkey,
    the first phone, or the terminal.
  - **A window from the computer never takes a phone's place.** While a code from Connect a phone or
    the terminal is open, Set up a passkey answers 409 and says a phone is being connected, to finish
    or cancel that first. The phone's code, its window and its wait are left as they were.
  - **Every passkey is touched for one thing.** Each route that takes one names its purpose
    (`desk-enrol`, `phone-pair`, `relay-pair`, `relay-join`, `connect-app`, `sms-token`, `<verb>
    ghost` for the owner's switches, `enrolment notice`, …). An assertion touched for another is
    refused with a 400 that says so and asks again, and the audit row writes the route's purpose,
    never the one the assertion carried.
  - **A new passkey is told to every other device.** When one is added and another device already
    has one, each of those devices shows it the next time it opens, until someone answers: what kind
    of device, its name, when, and how it was added (this computer's app, a code from Connect a
    phone, the relay's QR, the terminal). **That was me** and **Remove it** weigh the same; Remove
    revokes it the way Settings → Devices does, and the answer is gone on every device. The new
    device never sees its own notice and cannot answer it, and this computer's app answers only with
    a passkey of its own, touched for it: local trust alone answers nothing. The first passkey on an
    empty install makes no notice, and nothing added before this makes one.
  - **What is left open.** On an install with no passkey, any process of this account can make the
    first one, through the same door the person at the computer uses: the bootstrap has to be
    somewhere, and a person with none is who it is for. The notice does not cover it, since there is
    no other device to tell. A ghost's own use of that door is held by the guard (`enrolActs`, in §5's
    What this cannot promise) and refused by the commands' names, and while Use this computer is on
    it is the account.
  - **The purpose is not signed.** `verifyAssertion` reads it from the request body, and neither the
    signature nor the stored challenge covers it. A challenge is used once, so all a holder of an
    assertion can still do is spend that one touch on another route by naming that route's
    purpose; each route compares its own word, and the audit writes the route's word, not the
    body's. The challenge cannot carry it today because WebKit needs the challenge fetched before
    the tap (`prepareFresh`), when the page does not yet know which button will be pressed.
- **SMS codes** is a panel of Settings, right after the keys, in Ghostfleet and in Ghosts-only alike.
  Codes by text are set up there once, for every ghost's sign-ins: a key for the iPhone's
  automation (shown once, in a sheet of its own over the setup), the keys made so far with Revoke,
  and on a Mac the switch that reads its Messages. Off a Mac (Linux, Windows) the server says there
  are no Messages here, and the setup has the iPhone's part and its keys only: no part, switch or
  line about Messages. Its row says whether codes are set up: a key exists, or the Mac's Messages
  are on.
  - A sign-in whose code comes by text has one line under its sender. Set up, it says so. Not set
    up, or when that cannot be read, it is a link, **Set up SMS codes**. The tap saves the sign-in
    first, through Save and its checks: a field that is wrong is said in its place and the sheet
    stays. Saved, or saved already with nothing changed, the ghost's sheets close and Settings opens
    on SMS codes. Nothing opens over the sign-in's own sheet for it.
  - Closing SMS codes reached from that line opens the ghost's form, its Sign-ins and that sign-in
    again, showing what was saved. Opened from Settings itself, closing stays on Settings.
  - What the ghost's own form had not saved (a new name, the line about it, a rule half typed) is
    held while Settings is open, in the page's memory only, for that ghost: the form comes back with
    it, still unsaved, once. Opened any other way, by hand or as another ghost's way back, a form
    starts from what is saved. A reload drops what was held; the sign-in itself was saved already.
  - The way back is in the address and is two ids, nothing more: `#/settings/sms/<ghost>/<sign-in>`.
    Nothing typed is in it, in storage or in the history entry: the sign-in's values went into its
    save or nowhere, and the form's are held as above. A reload keeps the way back, and an address
    whose ids are not a ghost's sign-in opens nothing over the ghost's page.
- **Routes**, all under `/api/ghosts/<verb>`:
  - `browser {slug, on}`
  - `browser-check` (the tool's)
  - `browser-fill` (the tool's: `filled` or the words; the value goes into its browser, §4)
  - `browser-signins` (the tool's: `{ dir, by }` → `{ signins: [{ id, label, origin, code }] }`,
    where `code` is `none|totp|email|sms`; no username and no ref)
  - `browser-show {slug, how?}` / `browser-hide {slug}` (the owner's)
  - `browser-view {slug, host?}` (the owner's: a ticket for the live view's WebSocket,
    `/api/ghosts/browser-view/ws`; §10)
  - `signins {slug}` (the owner's list, without values)
  - `signin-save {slug, signin, values?}` (the owner's; `values` go straight into the store)
  - `signin-remove {slug, id}`
  - `signin-forget {slug, id}` (the owner's: the sign-in forgets its login page)
  - `sms-token` (the owner's: on this computer's own local trust, alone on an empty install and
    after the first passkey with one touched for `sms-token`; a phone's session as before) /
    `sms-token-revoke`
  - `sources` / `source-save`

## 9. What the screens call

Each verb below is `fleet.ghostVerb(verb, body)` → `POST /api/ghosts/<verb>`, and each is the
owner's.

- **The roster** (`GET /api/ghosts`):
  - It carries `browser_here: 'ok'|'none'` and `browser_install` (the words for what to install).
  - Each ghost carries `guard.usesBrowser` and `browser: { mode: 'off'|'stopped'|'headless'|'visible'|'view' }`.
  - It carries `browser_display: true|false`: whether the machine the ghost runs on can open a
    window (a Mac, or `$DISPLAY`/`$WAYLAND_DISPLAY` on Linux). Absent means true, so an older
    server reads as the window case. With `false`, Show opens the live view (§10).
- **The switch and the window:**
  - `browser {slug, on}` → `{ on, restart }`
  - `browser-show {slug, how: 'window'|'view'}` → `{ mode }`. A `window` on a machine with no
    display is refused with 409 `{ needs: 'view', text }`, and the screen opens the view instead.
  - `browser-hide {slug}` → `{ mode }`
  - `browser-view {slug, host?}` → `{ ticket, ttl, title, url }`, through `fleet.ghostViewOpen`
    rather than `ghostVerb`, and the ticket then goes to `fleet.ghostViewSocket`. It is refused
    with 409 `{ why: 'not-view', mode }` while the browser is not shown as the view (§10).
- **The ghost's ask for the browser** (`fleet-ghost ask --browser "why"`):
  - The ask carries `browser: true` (askOf keeps it), and `choices: ['Show the browser', 'Not now']`.
  - The card draws the two answers in the owner's language, with no text box.
  - Show sends `ask-answer {slug, id, text: choices[0]}`; the server then shows it, as a window
    with a display and as the view without one. Not now sends `ask-answer {slug, id, skip: true}`.
  - Only an answered browser ask, or the owner's own press, may show the browser.
- **Sign-ins:**
  - `signins {slug}` → `{ signins: [{ id, label, origin, username, password: { source, item, set },
    otp: { method, …, seed?: { source, item, set }, imap?: { host, port, user, password: { source, item, set } } } },
    login }], sources: [{ id, label, ready }] }`. A ref of the ghostfleet store is `item` (its
    name) with `set: true|false`, and its value is never returned. `login` is the learned login
    page's path, or null.
  - `signin-save {slug, signin, values?: { password?, seed?, imap_password? }}` → `{ signin }`. A
    value goes straight into the store under a name the server makes, and the record keeps the ref.
  - `signin-remove {slug, id}`
  - `signin-forget {slug, id}` (the owner's) → `{ signin, text }`: the sign-in forgets its login
    page.
- **Secret sources:**
  - `sources` → `{ sources: [{ id, label, ready, command, server?, secrets: { <field>: { name, set } } }] }`.
    `server` is Bitwarden's only.
  - `source-save {id, command?, server?, values?}` → `{ source }`. A `command` or `server` of `null`
    clears it, and `values` go straight into the store under the source's names.
- **SMS:**
  - `sms` → `{ tokens: [{ id, at, last }], mac: { here: bool, on: bool, fda: bool, text? }, url }`.
    `url` is the origin a phone reaches this machine at (the first origin it is configured with),
    and the door is `<url>/api/sms`. Off a Mac, `mac` is `{ here: false, on: false, fda: false }`;
    `text` says why Messages cannot be opened, in words that name Full Disk Access.
  - `sms-token` → `{ id, token, url }`. The token is shown once and is never readable again.
  - `sms-token-revoke {id}` → `{ id, revoked: true }`, or 404 for an id this machine does not know.
  - `sms-mac {on}` → `{ mac }`, the same shape as in `sms`. It is refused (409) off a Mac. Turning it
    on reads every text that comes in, so it takes a passkey touched for it now, as Use a browser does,
    local trust or not; off needs none.
  - The four are made on the machine itself: asked through a paired machine they are refused as
    settings that stay home, and a ghost may ask none of them.
  - The tokens are also rows in Settings → Connected apps, each with a Revoke. `GET /api/connect/apps`
    carries them as `sms: [{ id, kind: 'sms', created, last_used, host, host_key }]`, apart from
    `tokens`, because an app's row draws a sign-in switch and a door has none. Revoke is the same
    `POST /api/connect/apps/revoke {id, host?}` as an app's, on this machine or a paired one.
  - The door itself (`POST /api/sms`, the phone's, not the screens'): a bare `401 { ok: false }`
    for anything but a live token, `{ ok: true }` and nothing more for one. The body is JSON
    `{ text, from? }` or plain text, and a text is cut at 2 KB. The relay refuses it, since its
    bearer is not a passkey session.

## 10. The live view

On a machine with no display, the live view is the only way past a captcha or any step a ghost
cannot take: a picture of the ghost's browser in a sheet (`web/ui/browser-view.jsx`), with the
owner's own taps and keys sent into it. The server half is `lib/ghost-view.mjs`.

- **Opening it.** `POST /api/ghosts/browser-view {slug, host?}` → `{ ok, slug, ticket, ttl, title,
  url }`. The ticket lives 30 seconds, is good for one ghost, and opens
  `/api/ghosts/browser-view/ws?slug=<slug>&ticket=<ticket>` once. It is spent on its first use,
  even a refused one. A terminal's ticket does not open a view, and a view's ticket does not open a
  terminal. The refusals:
  - 409 `{ why: 'not-view', mode }` while the browser is not shown as the view. `mode` is
    `headless`, `visible` or `stopped`.
  - 404 for a ghost that is not there.
  - 429 past two open views from one device.
  - 403 for anyone but the owner.
- **The owner's alone.** A ghost's own caller (local trust with `by`) is refused. A connected app's
  bearer is not a session, so it gets 401. A paired machine may ask only on behalf of one of the
  owner's own clients, never for an agent, a connected app, Siri, the SMS door, push or a host. The
  socket's gates are the terminal's: the Host, the rate limit, and an Origin that is required, not
  only checked when present.
- **How it reaches the browser.** Through the ghost's control socket (§5), in its state folder (§1),
  which the server finds from the roster's slug and the time the ghost was made (`viewDir` in
  `bin/fleet-serve.mjs`), carrying the launch's token, read when the view opens.
- **Opening it never shows the browser.** The view takes only a browser already shown as the
  view. The sheet sends `browser-show {how: 'view'}` only on the owner's press: the Show that
  opened it, or its own Show. It never does so on mount from restored, reloaded or polled state, and
  never on a reconnect. A browser that is no longer shown reads "not shown", with a Show button.
- **The wire.**
  - Server to page:
    - binary: one JPEG frame;
    - `{t:'hello', slug, mode, title, url, w, h}` first;
    - `{t:'size', w, h}` before a frame of a new size;
    - `{t:'page', title, url}` when the tab moves;
    - `{t:'refused', why}` for an input it did not send;
    - `{t:'closed', code, why}` before it closes.
  - Page to server: `{t:'ack'}` once a frame is drawn, and `{t:'input', kind, …}` in text messages
    only. The kinds:
    - `mouse {type: mousePressed|mouseReleased|mouseMoved|mouseWheel, x, y, button?, clickCount?,
      deltaX?, deltaY?}`, inside the frame's size, with deltas within ±5000;
    - `key {key}`, one of `enter backspace tab shift+tab escape delete up down left right home end
      pageup pagedown`;
    - `text {text}`, at most 1 KB, with no control characters.
  - The refusals: `out-of-view`, `too-long`, `bad-key`, `bad-input`, and `busy` when 32 inputs are
    unanswered.
  - The close codes:
    - 4009: not shown, hidden here or elsewhere;
    - 4003: the session that opened it ended;
    - 4010: a newer view of the same ghost took its stream, sent after `{t:'taken'}`; the page does
      not come back on its own;
    - 1003 / 1007: a message that is not text, or not JSON;
    - 1001: it stopped answering pings;
    - 1011: the browser went away.
- **One frame in flight.** This is where the view diverges from §5: the engine's `frames` op has
  no ack. It sends every screencast frame, and the server keeps at most one unsent, the newest,
  until the page acks the one before it. A page that does not keep up loses frames and is never
  buffered for: what waits for it is that one frame plus at most the socket's 2 MB.
- **One stream per ghost, and the view it leaves is told.** The engine has one frame sink. Turning
  frames on moves it to the connection that asks, and a cast already running on the tab is kept,
  not started again: Chrome refuses a second start, and that refusal once left neither view with a
  frame. Turning frames off clears the sink only for the connection that holds it. So the newest
  view of a ghost takes the stream. The server keeps each engine's holder, keyed by its
  control socket, and tells the view a newer one takes from with `{t:'taken'}` and a 4010 close. Its
  sheet says the browser was opened on another device, in words, with Open here.
  - The sheet never reconnects after it is taken: two open sheets would take the stream from each
    other in a loop. Open here is the owner's press. It opens a new socket, which takes the stream
    back the same way, and never calls `browser-show`, since the browser is still shown as the view.
  - Every view of a ghost is bridged on the ghost's own machine, a paired one included, so that
    server sees them all.
  - The audit's closed row gives the reason, "taken by a newer view", and no device or client.
- **Written nowhere.** A frame or a typed word is never written to disk, a log or an audit row:
  what the owner types may be a password.
  - The log says when a view opened and closed, with counts: frames shown and dropped, the most it
    held queued, inputs, and refusals.
  - The audit has two rows for each view that opened, `ghost_browser_view` `ran` and `closed`, and
    none for one that was refused or closed before its frames came.
  - The sheet holds a keystroke in its hidden field for one event, then sends it. Nothing typed is
    kept in its state, its storage or a draft.
- **Closing is not Hide.** Closing the sheet, or a dropped socket, turns the frames off. The browser
  stays shown as the view, and stays the owner's, until Hide (`browser-hide`).
- **Across the pairing.** `browser-view` is a pair verb. For a ghost on a paired machine, this server
  asks that machine for a ticket and wraps it in one of its own. The page connects only here, and
  the upgrade is relayed, signed, as a terminal's is.
