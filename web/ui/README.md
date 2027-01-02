# web/ui — the shared screens

The fleet's screens, written once: the board of what every session is doing, a project's
sessions and its tree, one session's chat and terminal, the live map, the frame they sit in,
the desk's keys, the words and the brand's pieces. Preact, MIT.

Two apps are built on it. The team app (`ee/team/`, under the Team License) wraps these
screens with its people: sign-in, roles, owners, the company AI account, usage caps and
admin. The phone (`web/src/phone.jsx`, built to `web/phone.js`) is these screens over
fleet-serve's API, behind its passkey lock. Both apps mount every shared page from one route
table (`app.jsx`), and `ee/team/test/one-base.test.mjs` fails when they drift apart. Neither the
screens nor anything else in this folder
may import from `ee/`: core never depends on the licensed half, and the licensed half
imports core by relative path.

**Why here and not a package of its own:** it sits beside `web/md.js` and `web/ansi.js`,
which are the same kind of thing (UI code the client ships), it ships in the npm package
through `files: web/` with no new entry, and both builds already reach it (the team app's
vite, and the root vite that builds `web/screens.js`).

| File | What it is |
| --- | --- |
| `adapter.jsx` | `FleetProvider`, `useFleet()`, `useSlot()`: how a screen reaches the fleet |
| `shell.jsx` | `Frame` and `Sidebar`: the sidebar (a drawer on a phone), the tab title, the routes |
| `home.jsx` | the first page: the board, and the Projects screen's keys |
| `since.jsx` | since you left: the one card the first page opens on after an absence (lib/since-you-left.mjs) |
| `asked.js` | what becomes of an answered permission request, and what a failed answer may say; no imports, so the phone app can take it too |
| `asks.jsx` | the permission dialogs every session is waiting on the owner for, each answered with the chat's own card (lib/permission-asks.mjs) |
| `board.jsx` | the board by state (needs you, working, ready, quiet) |
| `project.jsx` | a project's sessions, its tree of worktrees, the new-session dialog |
| `session.jsx` | one session: chat, the agent's screen (read only), composer, its actions |
| `switch.jsx` | a session's Switch agent sheet: another agent and model, with the thread handed over (`fleet-model`) |
| `terminal.jsx`, `terminal.css` | a project's tab bar (Sessions, Queue, Terminal, Editor) and its Terminal and Editor tabs, over the phone client's `../term.js` |
| `map.jsx` | the live map |
| `fleet.jsx`, `sprite.js`, `lights.js`, `icon.jsx` | the ships, the status lights, the icon set |
| `ui.jsx` | buttons, pills, `Modal`, `Confirm`, toasts, `usePoll`, `Markdown` |
| `skeleton.jsx` | `Skeleton`, `SkelLine`, `AsOf`: what a screen draws while it waits (below) |
| `order.js` | the order a project's sessions are listed in, framework-free: the lead first, then the rest as they came |
| `history.js` | one history for every way back, framework-free: `go`, `back`, each entry's scroll and state |
| `back.jsx` | `BackLink` (names where it goes), `useKept` (a screen's state, kept per history entry) |
| `keys.js` | the keyboard's rules, framework-free |
| `keyboard.jsx` | the keyboard for the Preact screens: one listener, each screen's keys |
| `transcript.js` | an open chat's reads: one at a time, the newest answer wins, and it converges without being reopened |
| `steps.js` | what a turn did, in words, framework-free: a ghost's in plain words (never a command, a path or a tool's input), a worker's and a lead's as the pane heads the call |
| `sent.js` | whether words are in a session already, asked before they are sent there again (a request's place, a chat's Try again, the Queue): a look that cannot tell sends nothing |
| `why.js` | why a read failed, in words, for a page that would print what was thrown |
| `unread.jsx` | that sentence on the page it was for, with a Try again button: every page that reads uses it |
| `late-read.jsx` | Settings shows in order, so no control moves under a finger: what stands under a panel still being read is not drawn, and one unanswered after 3 s keeps one line and unfolds when asked |
| `drafts.js` | a draft per session, kept through leaving it, a reload and a relaunch, until a send of it succeeds |
| `agent.js`, `assistant.jsx`, `tasks.jsx`, `resolve.js` | the one assistant: the home card, the panel, what it was asked and where it stands, and Jarvis's calls waiting on a yes |
| `voice.js`, `voices.jsx`, `speakable.js` | hearing and speaking, the voices to choose from, and what a reply sounds like |
| `accounts.jsx` | which Claude login each profile is spending, read only, at the top of the first page (an adapter with `usage`) |
| `queue.jsx`, `held.jsx`, `sign-ins.jsx`, `org-stopped.jsx`, `disk-low.jsx` | what the leads hold for the person (the Queue screen, and the Queue tab on a project's page: one list, one answer path; what an item is about sits under its question, cut on the card and whole in the Reply window), a held wake, the sign-ins waiting on someone, the sessions stopped on Claude Code's other-organization dialog, and a machine whose disk is filling up |
| `queue-filter.js` | the Queue's chips, framework-free: one per project (its address and its profile), what each counts, the choice kept on this device, and one project's share of it all for its own page |
| `ghost-waits.js` | what waits on the owner across every ghost, framework-free: one list, read by the Ghosts page's own page for it, the count on the way in, and the Queue |
| `ghost-links.jsx` | a session as a ghost: the sheet that makes one from a project's open session, its Edit, and what its chat says when that session is not open (an adapter with `ghostSessions`) |
| `status.jsx`, `status.css` | Status, `#/status`: one row per project with what needs the owner first, and `#/status/sources`, where each number comes from and how old it is (an adapter with `projectStatus`) |
| `reviews.jsx`, `stacks.jsx`, `search.jsx`, `automations.jsx` | recorded runs and their verdicts, several sessions at once, finding a project or a session, and automations |
| `phone-screen.jsx`, `phone-places.js` | the frame those screens share, and their names for the back link |
| `views.jsx` | Activity and Settings |
| `phonepair.jsx` | Settings' Connect a phone: the sheet with the QR, the code and the time left, over the tailnet or the relay, and the join-code field that puts the computer on a relay (an adapter with `phonePair`, its `relay` half included). An adapter that cannot do it from where it is open gives `{ onComputer }`, one line saying where it is done, in place of the part; `connect` takes the same |
| `passkey-setup.jsx` | the sheet that makes a passkey for this computer's own app, opened when an owner's switch (Use this computer, Use the screen, Use a browser, this Mac's Messages) is refused there for want of one; its last button turns the switch on again (an adapter with `passkeySetup`: `able`, `prepare`, `ready`, `make`) |
| `gate.jsx` | the card in front of the app: the team's sign-in and the phone's passkey lock look like one product |
| `late.jsx` | that card when a read the app cannot open without has no answer yet: the sentence and Try again |
| `select.jsx` | the app's own select and popover. No screen draws a native `<select>`: phone-check counts them on every page at both widths, and the team's `select.test.mjs` reads the source and the built bundle |
| `i18n.js`, `lang.js`, `words/` | the words in English and Spanish, `t()`, and which one the page shows |
| `ui.css`, `skin.css` | the shared rules, and the shared skin over them |

## The adapter

A shared screen never calls an `/api` of its own. An app wraps them once:

```jsx
<FleetProvider adapter={myAdapter}>…</FleetProvider>
```

and every screen reads `useFleet()`. The team app's adapter is `ee/team/web/src/adapter.js`;
the phone's is `web/src/adapter.js`, over fleet-serve. An adapter is a plain object:

| Member | Shape | What the screens use it for |
| --- | --- | --- |
| `grid(project)` | → `{ cards, free_worktrees }` | a project's sessions (the cards, in the fleet's order) and its unused worktrees; also how Ctrl-f's "card N" finds card N |
| `session(project, name, before?)` | → `{ messages, status, owner?, queued?, next_before? }` | a session's chat; passing `next_before` back as `before` reads the older page |
| `pane(project, name)` | → `{ pane, prompt?, here? }` | the terminal's text; `prompt` is an open question, with its `fingerprint`; `here` is who else has the session open, for the `presence` slot |
| `ports(project, name)` | optional, → `{ at, state, items, can_refresh, can_stop }` | the session's Details sheet: the last scan of what it left listening, running or booted (`lib/ports.mjs`), each item with how it was tied to the session; read once when the sheet opens, never polled. Without it there is no Details entry |
| `portsRefresh(project)` | optional, → `{ at }` | a scan now, offered only when the read said `can_refresh` (a direct localhost request); the phone never has it |
| `portsStop(project, name, want, kill)` | optional, → `{ result, text }` | stop ONE row, as the sheet showed it (`want`: kind plus pid, start and command, or container id, or UDID); offered only when the read said `can_stop` (a direct localhost request, not a work-profile project), always through a modal; `kill` only after a TERM left it running; the phone never has it |
| `models(project, name)` | optional, → `{ models: { <agent>: [{ id, name }] }, agent, model, switching, failed }` | the session's Switch agent sheet: each agent's models as `fleet-model --models` lists them, what the session runs now, a switch still waiting on its turn, and why the last one did not happen; read once when the sheet opens, never polled. The switch is `fleet_model` through `act`. Without it there is no Switch agent entry |
| `act(tool, args, opts?)` | → `{ text, queued? }` | every change (below); `queued` is `'question'` or truthy when it waits behind a turn. A thrown error with `unconfirmed` true means no answer came, so the call may have run |
| `attach(project, session, file)` | → `{ path }` | an upload; the composer cites the path |
| `attachPerMessage` | number | how many files one message may carry |
| `lead(project)` | → `{ started }` | start the project's lead session if it is not running; `started` says which it was |
| `presence(project, session, typing)` | optional | say who is looking; a single-user app leaves it out |
| `canTerm(project)` | optional | whether this person may type into the project; the Terminal and Editor tabs show only when it says so and `termOpen` and `termSocket` are there too |
| `termOpen(project, kind, size)` | optional, → `{ ticket, session }` | a ticket for the project's shell (`'term'`) or editor (`'edit'`); a refusal throws an `Error` carrying its HTTP `status` |
| `termSocket(ticket)` | optional, → `WebSocket` | the socket for one ticket, with `binaryType` `'arraybuffer'` |
| `termAccount()` | optional, → `{ mustChange }` or `null` | who is signed in now, to tell a temporary password from another refusal |
| `termWhy(project)` | optional, → string | why a project has no Terminal or Editor tab here, in one line under its header (the phone: another machine's project); `''` when it has them |
| `usage()` | optional, → `/api/usage` | which Claude login each profile is spending, for the accounts line on the first page; read only |
| `proposals()` | optional, → `[{ id, summary, granted? }]` | Jarvis's calls waiting on a yes, listed under the assistant; `[]` when Jarvis is off |
| `answerProposal(p, yes)` | optional | answer one; the phone asks for a fresh passkey before a yes, never before a no |
| `signIn()`, `changePassword()` | optional | the app's own sign-in and password screens, offered by a closed tab's notice |
| `go(to, { replace? })` | | navigate to a hash route (`'/p/acme-web'`); pass `history.js`'s `go`, which never pushes the screen you are on and keeps `from` on a replace |
| `place(route)` | optional | what an app's own route is called on a back link (`'/activity'` → "Activity"); the shared routes are named already |
| `slots` | object | the app's own pieces (below) |

A failed call throws an `Error` whose `message` is shown to the person as it is. If the
answer is that the session changed under the person (an answer to a question that has
already gone), the error carries `body.changed` and the screen reloads instead.

### act(): the vocabulary

The tool names are the fleet's own (the `fleet_*` MCP tools), plus three of the team
server's (`gfw_*`). `opts.confirm` says the person already confirmed it in a dialog.
`opts.owner` is the new session's owner, and is left undefined to mean "the person asking".

| Tool | `args` (beside `project`, and `session` for a session's) | `opts` |
| --- | --- | --- |
| `fleet_send` | `{ prompt }` | |
| `fleet_answer` | `{ text, no_enter, expect }` (`expect`: the question's fingerprint) | |
| `fleet_interrupt`, `fleet_wake`, `fleet_reopen`, `fleet_pause`, `fleet_resume` | none | |
| `fleet_stop` | `{ reclaim? }` | `confirm` |
| `fleet_rename` | `{ new_name }` | `confirm` |
| `fleet_spawn` | `{ name, prompt?, model?, branch?, from?, force_new? \| reuse? }` | `owner` |
| `fleet_worktree_remove` | `{ path }` | `confirm` |
| `gfw_schedule` | `{ at, msg? }` (`at` in epoch seconds) | |
| `gfw_unschedule` | none | |
| `gfw_label` | `{ text }` | |

**For phase 2:** fleet-serve does not serve a schedule or a label yet. `fleet_schedule` and
`fleet_label` are in its `NOT_YET` list, because the grid owns those marker files. So an
adapter over fleet-serve must either answer the two `gfw_*` tools with a clear error, which
the screen shows as a toast, or wait for fleet-serve to grow them. It must not map them to a
path the grid does not read.

### Slots

A slot puts something of the app's own into a shared screen without the screen knowing what
it is. Each one is a plain function that returns markup or `null`. It is not a component,
so it must not call hooks. All of them are optional, and a screen with no slot draws nothing
there, which is exactly what a single-user app is.

| Slot | Called as | Where |
| --- | --- | --- |
| `ownerName` | `(session) → string \| null` | the board and the map: whose session it is, in words |
| `ownerBadge` | `(session, size) → markup` | the board and the map: their avatar |
| `cardFoot` | `(card) → markup` | the foot of a session's card |
| `treeOwner` | `(card) → markup` | a row of the project tree |
| `filterCards` | `(cards, filter) → cards` | which cards a filter keeps (default: all) |
| `filterChips` | `({ cards, filter, setFilter }) → markup` | the filter chips above the cards |
| `spawnOwner` | `({ value, onChange }) → markup` | the owner field in the new-session dialog |
| `ownerPicker` | `({ project, name, owner, onChanged }) → markup` | the session header's owner |
| `presence` | `(here) → markup` | who else has this session open (`here` is the pane's list) |
| `author` | `(message) → markup` | who sent a message in the chat |

## The frame and the routes

`Frame` is the page around every screen. What belongs to the app comes in through props
(`shell.jsx` lists them): the wordmark, the tab title, extra nav links, a banner, what
floats over the page, and `settings`, the route `,` opens. The frame also mounts the keyboard.

The routes are `#/` (home), `#/map`, `#/p/<project>` and `#/p/<project>/s/<session>`, and
`sharedRoute(hash)` parses them. Either of the last two followed by `/term` or `/edit` is the
project's Terminal or Editor tab, and `#/p/<project>/queue` is its Queue tab: what waits on the
person in that project alone, on every project page of an adapter with `waiting()`. The page is
the first project of its name, as the server resolves it, so an item of the same name in another
profile is not in it. The tab's count is its cards, and that project's chip on `#/queue`; opening
it leaves the chip chosen there alone. Beside them every app mounts the same pages from `app.jsx`'s
table: `#/ghosts` and `#/ghosts/<slug>`, `#/automations`, `#/reviews`, `#/stack-picker` and
`#/stack/…`, `#/queue`, `#/held`, `#/sign-ins`, `#/search?q=…`, `#/activity` and `#/settings`. A
page the server behind an app does not have (`offers(view)` false, or an adapter without the
`member` the page needs) has no link, and its address says so. The team app adds its own:
`#/admin/…`.

Above the routes sits the app the person uses (`mode.jsx`, docs/ghosts.md): Ghosts until they switch
(`lib/ui-mode.mjs`). The adapter's `uiMode()` answers `{ mode, chosen }`. While that answer is out
nothing is drawn; a read that fails, or five seconds with no answer, opens the app this browser showed
last for `uiModeFor()`, else Ghosts, as a guess (`guess: true`) that the answer then settles. On a
guess nothing is written, no first ghost is made and the address is left as it was asked for. In
Ghosts-only (`mode: 'ghosts'`) the sidebar has the ghosts, the way to the projects for somebody who
has any (`ToFleet`) and Settings, and `ghostsOnlyRoute` sends every other address to `#/ghosts`.

## Back and the history

Back goes to the screen the person came from, as it was. A session opened from the live map
goes back to the map, scrolled where it was and with "Show projects with no sessions" still
ticked. It used to go to a fixed parent, the session's project page, while the browser's back
went to the map: two backs, two answers. Now there is one history, the browser's, and every way
back walks it: the back link, the browser's button, a phone's back swipe, and the keys
(`` ` `` and Ctrl-a g/d on a session, q and `` ` `` on an automation).

- **What an entry knows.** `history.js` stamps each entry in `history.state.gfEntry` with
  `{ id, from }`, where `from` is the route before it. The phone client keeps its own depth in
  `history.state.gf`, a different key, so neither reads the other's.
- **`back(parent)`** steps back one entry when there is one to step back to, which is exactly
  what the browser's back does. Opened by a link in a new tab or a pasted address, there is
  none, and back *replaces* the entry with `parent`, the screen's logical parent: a session's
  is its project's sessions. Replaced, not pushed, so the browser's back from there leaves the
  app instead of landing on the session again. A reload keeps `from`, because
  `history.state` survives one.
- **`go(to)`** pushes an entry, and does nothing when `to` is the screen already showing, so
  back never takes two presses. `{ replace: true }` is for a screen that is gone or was only a
  step on the way (a renamed session; the project page Ctrl-f passes through to reach a card),
  and it keeps the entry's `from`.
- **As it was.** Each entry keeps the scroll of `.main` and of every element marked
  `data-keep-scroll="<name>"` (the chat, the map's ticker), in memory and in sessionStorage
  for a reload. A screen keeps its own state with `useKept(key, initial)` in place of
  `useState`: the map's boxes, a project's filter chip, the board's quiet list, the team app's
  Activity filter. A new entry starts at the top with `initial`; an entry gone back to gets
  what it had. A screen that stays mounted from one entry to the next takes the new entry's
  value when it changes. The sidebar's search term keeps itself, because the sidebar never
  unmounts.
- **The link says where.** `<BackLink parent=… />` reads "← Live map", "← acme-web" or
  "← api-fix", from `placeName(route)`, with the app's `place(route)` for its own routes
  ("← Automations"). Its aria-label is "Back to …". It is a real link, so a middle click opens
  the destination in a new tab, and a plain click is `back()`. On a phone it carries a
  thumb-sized box round its small words, without moving anything.

## Waiting

A screen that waits on a read draws the **shape** of what is coming, where it will be, and the
data replaces it in place. There is one component for it (`skeleton.jsx`); no screen writes
"Loading…" where a shape fits, and none draws a spinner.

```jsx
{!data && !error ? <Skeleton shape="cards" box="cards" n={3} /> : null}   // cards | rows | fleets | lines | toggle
<p class="muted">{g ? counts : <SkelLine w="14em" />}</p>                 // one line, inside its own element
```

- `box` is the class of the container the data will use, so the skeleton is laid out by the same
  grid. A grid the screen draws empty before its data must take no room (`.extra-grid:empty`).
- It takes its space from the first frame and is invisible for 180 ms (`.sk` in `ui.css`), so a
  read that answers quickly never flashes one. The pulse is off under `prefers-reduced-motion`.
- `usePoll(fn, ms, deps, { key })` keeps the last answer for `key` in memory, per adapter. A
  screen gone back to paints it at once instead of a skeleton, with `stale` true and `at` its
  time until the fresh read lands; `<AsOf at stale />` is the line that says how old it is.
- `usePoll` reads nothing while the page is hidden and reads once when it is shown again. A read
  still out from before it was hidden is let go: its answer is dropped and a new one is asked.
- `{ again: (e) => bool }` is for the one read a page says "no answer" by: asked at every return, and
  again at once after a first failure. The function says whether an error means no answer; a read that
  was refused is not asked again.

## CSS and words

Load order matters, because each layer can override the one before it:

1. `brand/tokens.css`
2. `web/ui/ui.css`, the shared rules
3. the app's own rules
4. `web/ui/skin.css`, the shared skin
5. the app's own skin

An app that offers the Terminal and Editor tabs also loads `web/xterm.css` and then
`web/ui/terminal.css`, after its own skin.

Colours come only from the tokens.

Every word on a shared screen goes through `t()` from `i18n.js`, and lives in
`words/en.js` and `words/es.js` with the same keys. An app's own words live in the app's
own catalog and are merged in with `addWords`. A key lives in exactly one catalog. Which
language is spoken is the app's decision (`setLangSource`), not this folder's.

## The keyboard

The keys are the desk's, the same ones the tmux fleet answers, so a hand that knows one
knows the other. Five rules hold everywhere (`keys.js` spells out why):

- **A text box owns the keyboard.** `q` typed into a search is a letter. The one exception
  is a session's composer, which lets through exactly the keys tmux takes while you type to
  the agent: `` ` ``, ⇧←/⇧→, Ctrl-s, Ctrl-p, Ctrl-f and Ctrl-a.
- **⌘ is the system's.** No key with ⌘ held is ever taken.
- **An IME is never interrupted.** A key that arrives mid-composition belongs to the IME.
- **The on-screen keyboard keeps its return key.** On a phone ⏎ starts a new line. With a
  real keyboard, a mouse or a trackpad, ⏎ sends and ⇧⏎ starts the new line.
- **A dialog owns the keyboard while it is open**, and Esc closes it.

Digits count in the fleet's own order (the desk's), not the board's order of urgency.

| Where | Key | Does |
| --- | --- | --- |
| everywhere | Ctrl-f | the jump chord: `<p> <s>` card s of project p · `<p> ⏎`/`m` its lead · `<p> s` or `s <p>` its sessions · `p` home · Esc, Ctrl-f, Ctrl-c cancel |
| everywhere but home | Ctrl-p, Q | home |
| home | 1–9 | the lead of project N |
| home | ←→↑↓ / hjkl | move between projects; ⏎ opens the one in focus |
| home | Ctrl-s | the focused project's sessions |
| home | / | find a project; ⏎ opens the first match, Esc clears |
| home, a project's sessions | , | settings |
| a project's sessions | ←→↑↓ / hjkl | move between cards; ⏎ opens the one in focus |
| a project's sessions | 1–9 | open card N |
| a project's sessions | n, N | new session |
| a project's sessions | q, `` ` ``, Ctrl-c | the project's lead |
| a session | `` ` `` | back to the screen it was opened from, as it was; opened by a link, its project's sessions (the lead's too) |
| a session | ⇧← / ⇧→ | the previous / next session, the lead first, wrapping |
| a session | Ctrl-s | its project's sessions |
| a session | Ctrl-a then g, d, s, p, f, ←, → | the desk's prefix table: back, back, sessions, home, jump, previous, next |
| an automation, the automations list | q, `` ` `` | back: the list it was opened from, as it was; home from the list (team app) |
| a session | any letter, ⏎ | goes to the composer, as every unbound key goes to the agent at the desk; nowhere while something is drawn over the composer |
| the composer | ⏎, ⇧⏎, Esc | send (with a keyboard), new line, leave the box |
| a question | y | yes, unless it asks you to type a name |

What the desk has and these screens do not, and why:

Two more on a session, where the app offers the tools (`canTerm`): **Ctrl-a t** opens the
project's Terminal tab and **Ctrl-a n** its Editor, the desk's other spelling of Ctrl-t and Ctrl-n,
which the browser keeps for a tab and a window. The search page takes `/` to its field, a review
takes space, ←/→ and `a`, and the stack picker opens on ⏎.

| Desk key | Why not here |
| --- | --- |
| H/J/K/L (reorder) | there is no order to change here, and fleet-serve does not serve a reorder yet (`fleet_order` and `fleet_project_order` are in its `NOT_YET` list) |
| s, p/P, x on a card | scheduling, pausing and stopping are the session page's buttons; a card carries no verbs |
| t, Ctrl-x, Ctrl-a x (the stack) | the stack is a page (Stacks in the sidebar), not a key yet |
| w (new worktree) | worktrees are made by a new session, not on their own |
| / on a project's sessions; search n/N/⌫ | finding is the Search page, which looks through every project and machine at once |
| ⏎ on Projects = its master | ⏎ is the focused link's own (it opens the project); the digit is the master |
| any other key cancels a question | Tab has to walk the dialog |
| c, Ctrl-c Ctrl-c, Ctrl-a Ctrl-a, Ctrl-t/n/w | no meaning here, or the browser's own |

A screen adds its keys with `useKeys((key, event, layer) => took)`. The screen mounted last
is asked first. What no screen takes falls to the keys every screen shares.

## The screens the phone brought

There is one assistant and one set of automations, here, for both apps. The assistant reaches
each app's server through the adapter; installing or deleting a voice is the team app's alone,
for admins, through an optional member, and an adapter without it draws no such button.

`Automations`, `Reviews` / `Review`, `StackPicker` / `StackView`, `Queue`, `Held`, `Search` /
`SearchInput`, and `SignIns` / `PendingSignIns` / `SignInCard` were the phone's own screens and
are both apps' now, mounted from `app.jsx`'s route table. The phone spreads
`web/src/adapter-extras.js`'s `adapterExtras` into its adapter; the team adapter includes
`teamScreenExtras(ctx)`.

`phone-places.js` exports `SCREEN_PLACES`, a route-to-name map whose getters read
English or Spanish through the shared i18n source, and `screenPlace(route)` for
nested routes, hashes and queries. Both apps can compose their adapter's naming:
`place: route => screenPlace(route) || appPlace(route)`. For example,
`/stack-picker` names “Stacks” / “Grupos de sesiones”, `/queue` names “Queue” /
“Cola”, and `/reviews` names “Reviews” / “Revisiones”. Route and sidebar wiring
is `app.jsx`'s, for both apps, and the fixture uses this helper so its back links show the
same names the apps show.

| Member | Shape | What it is for | fleet-serve endpoint |
| --- | --- | --- | --- |
| `hasPeople` | boolean, default `false` | Show automation scopes, ownership tags and people tabs only when explicitly `true`; the team adapter sets it, the phone sets `false` | No endpoint (app capability) |
| `screenProjects()` | → `{ projects: [{ name, path?, host?, sessions?, canPrompt? }] }` | Search and the stack picker; project names retain paired-host addresses | `GET /api/projects` |
| `waiting()` | → `{ items: [{ id, project, profile?, session?, state, text, reason?, since?, host? }], away?: [{ key, label, last_seen? }] }`; `away` is the paired machines that did not answer | Ledger asks and held wakes; a held wake opens its input box; a reply uses existing `act('fleet_send', …)` quoting the item | `GET /api/waiting` |
| `projectStatus()` | optional, → `{ at, rows, machines, totals }`, or null from a server older than it | Status: `lib/status-rows.mjs` says what a row is and which state it is in; an app without the member has no link to the page | `GET /api/status` |
| `reviews()` | → `{ groups, multi?, missing? }` or `null` when disabled; a group has `{ key, project, profile, branch, host_key?, host?, latest, earlier }` | One newest run per branch, with earlier runs folded below it | `GET /api/shots` |
| `review(profile, run, host?)` | → `{ run: { id, project, profile?, branch, kind, provenance?, videoSrc?, steps: [{ n, name, src?, start?, notes?, requests? }], verdict, state? } }` | One recording or set of stills; adapter prepares media URLs | `GET /api/shots/run?profile=&run=&host=` and `GET /api/shots/media` with the run's media ticket |
| `saveReview(body)` | `{ profile, run, host?, flow?, chapters?, state? }` → `{ ok, state? }` | Autosave the whole verdict, serialized; notes flush on blur or leaving the run. A note with no mark goes with an empty `v`, is kept, and is no verdict | `POST /api/shots/verdict` (paired host retained in body) |
| `pendingSignIns()` | → `{ items: [{ id, kind, provider, server, project, session, host?, status, expires?, authorize?, profile?, sock?, connector?, first_site? }], stopped?: [{ id, profile, host?, host_key?, sessions: [{ project, session, sock?, row?, from?, to? }] }], disk?: [{ id, host?, host_key?, free, total, lead?, items: [{ kind, project, name, bytes, state, pr?, containers?, volumes? }] }] }` | MCP authorization and Claude account cards, and one card per profile whose sessions are stopped on Claude Code's other-organization dialog, and one per machine whose disk is filling up (`bytes: null` is a size that was not measured in time); the team returns no cards to non-admins | `GET /api/logins` (includes paired hosts) |
| `startAccountLogin(project, session, sock?)` | → `{ ok }` | Start one session's Claude account login | `POST /api/verb`, `fleet_account_login_start` |
| `finishLogin(project, id, callback)` | → `{ ok }` | Submit an MCP callback through the unrecorded request path after a fresh passkey | `POST /api/verb`, `fleet_login_finish` |
| `finishAccountLogin(project, id, code)` | → `{ ok }` | Submit the Claude account code through the same private request path | `POST /api/verb`, `fleet_account_login_finish` |
| `automations()` | → `{ automations, notices?, runs?, fleet?, me?: { admin, projects }, capabilities?: { actions, events, states, scopes? } }` | Shared automation list/editor; `fleet` supplies project/session choices when no `projects` prop is passed | `GET /api/automations` |
| `saveAutomation(automation)` | → `{ automation }` | Save or toggle; phone adapter translates event placeholders and requests a passkey for session creation/stopping | `POST /api/automations` |
| `deleteAutomation(id)` | → `{ ok? }` | Delete after confirmation | `POST /api/automations/delete` |
| `runAutomation(id)` | → `{ ok, running?, text? }` | Run now; phone requests the same passkey as save when required | `POST /api/automations/run` |
| `automationAI(messages, draft)` | → `{ reply, automation? }` | Build a reviewable draft in the editor | `POST /api/automations/draft` |
| `automationsSeen()` | optional, → promise | Mark daemon notices seen; the team uses the shared local seen timestamp | `POST /api/automations/seen` |
| `uiMode()` | → `{ mode: 'ghostfleet' \| 'ghosts', chosen }` | Which app opens, and whether the person picked it or it is the default. A `mode` of null (a server from before the default) is the default; a 404 is a server from before Ghosts | `GET /api/ui-mode` (team: `GET /api/me`, the user's `uiMode`) |
| `setUiMode(mode)` | → `{ ok }` | The person's choice, from Settings or from the row at the foot of the ghosts' menu, kept by the server | `POST /api/ui-mode` |
| `uiModeFor()` | optional, → string | Whose choice it is, a machine or an account: what this browser showed last is kept by it. Empty, or without it, nothing is kept | none |
| `ghosts()` | optional, → `{ project, home, max, automations, ghosts: [{ name, slug, color, role, principal, created, heartbeat, routines, status, age, msg, card, setup?, asks?, holds?, signin?, sms? }] }` | The Ghosts roster, and from its last five what waits on the owner (`ghost-waits.js`; `sms` is `{ at }`, a text being waited for); an adapter without it has no Ghosts page (the team's, unless an admin on a real fleet) | `GET /api/ghosts` |
| `ghostVerb(verb, body)` | → `{ ok, ghost?, text? }` | `new`, `edit`, `principal`, `heartbeat`, `routine-add`, `routine-remove`, `start`, `remove`, `computer` (Use this computer, `{slug, on}`); the phone asks for the passkey for `new`, `remove` and turning `computer` on | `POST /api/ghosts/<verb>` |
| `passkeySetup` | optional, `{ able(), prepare(), ready(), make() }` | A passkey for this computer's own app: `prepare` opens the one-use window and fetches its challenge before the tap, `make` creates and registers the passkey inside it. A switch turned on there with none rejects with `needs: 'passkey-setup'`, which opens the sheet | `POST /api/desk-enrol`, then `/api/auth/register` |

The team server exposes `/api/waiting`, `/api/shots`, `/api/shots/run`,
`/api/shots/media`, `/api/shots/verdict`, and `/api/logins` plus POST
`/api/logins/start`, `/api/logins/finish`, `/api/logins/account`. Cookie-authenticated
media requests recheck project access. Viewers read their projects, members save
verdicts on their projects, and only admins read or finish sign-ins. Automation
members retain the existing team endpoints (AI uses `/api/automations/ai`).

`StackView` takes `members: [{ project, session }]`; the picker navigates to
`/stack/<URI-encoded JSON members>`, or calls its `onOpen(members)` prop. `Review`
takes `{ host, profile, run }`; its route uses `-` for an empty host.
`Search` takes an optional initial `query`, preserving it per history entry.
`SearchInput` takes `{ value, onChange, onOpen? }`. Stack conversations reuse
`SessionView` and the existing adapter members, including `session`, `pane`, `act`
and `go`; project search opens the lead via `lead`.

Sign-in fields are uncontrolled DOM inputs. Submission clears them before awaiting
anything; a secret reaches only the dedicated login request. Replies and exceptions
are reduced to fixed status words. Never route these calls through generic `act`,
log their arguments, or put drafts in history, hook state or browser storage.
The original team model/catalogs remain for its server consumers within the file
boundary; the shared editor's pure vocabulary and words now live in core.
