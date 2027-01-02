# Mobile: the fleet from a phone

**Status:** design settled; `--json` (§4) shipped in #41, `fleet-serve` and the client in
flight. Three decisions are settled: the transport is Tailscale with Tailnet Lock (§5),
the phone gets the **full verb set** rather than a read-only phase (§7), and content is
served **unredacted** (§11.3). **Three** things in here were **wrong until they met
a user**, and one of them twice: §7's session screen was a message list and could not show
a command, then it was a pane behind ten buttons and is now a chat with the pane one tap
away (§7a, which keeps both corrections and says why the second does not undo the first);
§4 left `master` out of the cards, so the phone could reach every worker and not the
session you send work to ("it's not opening the main agent, just the sessions" — §4's
`lead`); and nothing was on the history stack, so the system back gesture left the app
instead of walking back through it (§10).
Every number below was measured on this machine before the design was written, and **two
of the measurements changed the design** — the sleep setting (§8) and the dependency
posture (§6). See those sections before disagreeing with the conclusions.

**Since v104 the phone draws the team app's screens** (`web/ui/`), and the hand-written
client this document was first built to (`web/app.js`) is gone. The server half (§4, §5,
§8, §9), the guardrails (§7) and the decisions (§11) stand as written. Where §6, §7 and §7a
describe that client's layout, its cards, sheets and gestures, they are the reasoning the
current screens inherited, not a description of them: [`web/README.md`](../web/README.md)
is what the phone draws now, and what of the old client was rebuilt or left behind.

The fleet is invisible away from the desk. A worker that needs a permission at 9pm waits
until someone opens a terminal, and the thing you actually want to know from a couch or a
café — *is anything blocked on me* — costs a laptop. This is the design for **running**
the fleet from a phone: the same grid, the same cards, the same verbs, including creating
and reclaiming worktrees.

## 1. The constraint everything else follows from

**The endpoint is remote code execution, by design.** Not incidentally, not if it has a
bug — that is its purpose:

- `fleet_spawn` runs shell commands and creates checkouts.
- `fleet_send` injects prompts into agents running `--dangerously-skip-permissions`.

Anyone who reaches this service runs code as the user. And the data is not incidental
either: the grid's own `LAST MSG` column renders conversation text, and fleet transcripts
contain `DATABASE_URL` for hosted Neon, Clerk keys, and — on a fleet working a production
codebase — customer records belonging to real people.

So the security posture is not "add a login page." It is: **the service is never publicly
routable, and every mutating call is authenticated, confirmed and recorded.** Everything
in §5–§7 follows from that sentence, and a change that weakens it is a redesign, not a
tweak.

Note what is deliberately *not* the mitigation: reducing what the phone can do. Parity is
a requirement (§7), so the capability is fixed and the controls are identity,
confirmation and accountability instead.

## 2. What already exists (and why this is smaller than it looks)

Two thirds of this is built.

**The data.** `fleet-grid.mjs --plain` already computes every field the phone needs:

```
$ node bin/fleet-grid.mjs cf-acme-api tmux/cf.tmux.conf --plain
0 need you · 2 working · 4 ready
TAB         CHECKOUT      BRANCH                    AGENT    STATUS     LAST MSG                                      IDLE
api-fix     api-fix       feat/retry-backoff        claude   working    All three cases covered. Running the full s…  busy 41s
docs-pass   docs-pass     docs/openapi-examples     opencode ready      Done. Draft PR #212 — the drift was two sch…  50m ago
```

And it is fast enough that polling is not a design problem:

```
busiest fleet (6 live sessions)             0.39s
all 14 projects                             0.17s   (most are empty and exit immediately)
```

**The actions.** `mcp/fleet-mcp.mjs` is already the complete verb set — list, send, read,
spawn, worktrees, inbox, answer, pause, resume, stop, rename, project_add, projects — and
already `project`-aware, so one client can drive every fleet. Since #38 it validates its
own required arguments and refuses a call rather than shelling out with `"undefined"`,
which is exactly the property you want before putting it behind a network.

**What is missing** is a machine-readable output, a transport, and a client.

## 3. Architecture

```
   phone (PWA, home screen)
        │  HTTPS
        │  over Tailscale — never the public internet (§5)
        ▼
   fleet-serve            ── reads ──►  fleet-grid.mjs --json
   (node, on the Mac)                    fleet-read --json
                                         tmux capture-pane -p -e   (§7a)
                          ── acts ──►   MCP dispatch (same handlers, same guards)
                          ── holds ──►  caffeinate (§8)
```

One new daemon, one new flag, one static client. No new logic: `fleet-serve` is a
transport over code that already exists, and that is deliberate — a second implementation
of "what is this session doing" would drift from the grid's, and the grid's is the one
with the scars.

## 4. `fleet-grid.mjs --json`

`--plain` is formatted for a TTY: the last message clips at 44 columns, and a value that
fills its column touches the next one (`adapter-pro…adapter-probe`). The *values* are already
computed by `cardLines()` — they are truncated on the way out. `--json` emits them whole.

The schema is deliberately **exactly what `cardLines()` consumes** — with deliberate
additions, each noted under the block — so the phone renders from the same inputs the TUI
does and the two cannot disagree. The values below are `web/fixtures/grid-acme-api.json`:
two of its eight cards, plus one `free_worktrees` row from `grid-free.json`, since
`acme-api` has no free worktree. `test/helpers/doc-fixtures.mjs` holds them to that.

```jsonc
{
  "project": "acme-api",
  "profile": "work",
  "sub":     null,                        // a sub-lead's name with --sub, see "nested leads"
  "counts": { "need_you": 0, "working": 2, "ready": 5,   // the lead is counted, see below
              "parked": 0, "limit": 0, "interrupted": 0 },
  "cards": [
    {
      "name":      "master",              // THE LEAD, and always the first card
      "label":     null,
      "status":    "ready",
      "folder":    "acme-api",            // the main checkout — the repo itself
      "branch":    "main",
      "agent":     "claude",
      "switching": null,
      "pr":        null,                  // PR number for `branch`, as a string; null = unknown
      "msg":       "Dispatched the retry work to api-fix. Waiting on its PR.",
      "opens":     null,
      "age":       95,
      "attached":  true,
      "sched":     null,
      "limit_at":  null,
      "lead":      true,                  // not a worker: no stop, no reclaim, no rename
      "parent":    null,
      "workers":   null,
      "sub_head":  false
    },
    {
      "name":      "api-fix",             // what fleet-send/fleet-read address
      "label":     null,                  // titles the card when set; name moves to line 2
      "status":    "working",             // the nine-value vocabulary, verbatim
      "team_status": null,                // a sub-lead's: its team's busiest (see nested leads)
      "folder":    "api-fix",             // the worktree it sits in
      "branch":    "feat/retry-backoff",
      "agent":     "claude",              // rendered only when != claude
      "switching": null,                  // "codex" or "codex (<model>)": a switch waiting on this turn
      "pr":        "1184",                // string, not a number: an identifier, never arithmetic.
                                          // null means "could not tell" — no gh, no network, no
                                          // PR and a cold cache all land there, and the card
                                          // then draws exactly as it did before the field
      "msg":       "All three cases covered. Running the full suite before I touch the migration.",
      "opens":     null,                  // "consent" or "mode": Claude's own question before it starts,
                                          // which only the owner answers. `status` is then need-you
      "age":       41,                    // seconds; null when unknown
      "attached":  false,
      "sched":     null,                  // { "at": <epoch>, "msg": "…" } → card shows @HH:MM
      "limit_at":  null,                  // "10:20pm" → card shows ↻ 10:20pm
      "lead":      false,                 // on every card, never omitted
      "parent":    null,                  // the sub-lead this card reports to; null at the top
      "workers":   null,                  // a SUB-LEAD's team — {total, need_you, working} — else null
      "sub_head":  false                  // true on the card that heads its own sub-grid
    }
  ],
  "free_worktrees": [
    { "path": "/Users/you/gf-demo/toolbox-3", "branch": "feat/x", "task": "rework the CSV column mapper",
      "removing": false }                // true while `git worktree remove` is still running
  ]
}
```

### `asleep` and `lost`: two flags beside the status

A hibernated session (`fleet-hibernate`) and one the machine killed (`fleet-restart`) have no
pane to read, so `status` says nothing true about them: `unknown` for an asleep one, `idle` for a
lost one. fleet-grid sets `asleep` or `lost` beside it, on every card, and a screen reads the flag
first (`statusOf()` in `web/ui/ui.jsx`): Asleep, Lost. A fixture writes one only where it is
true, as `grid-asleep.json` does for `docs-pass` and `csv-export`. A tap on an asleep card wakes
it before the session opens (`web/ui/wake.jsx`), as ⏎ on an asleep card does at the desk, and a
wake that fails opens nothing and says why.

### `switching`: a move to another agent, waiting on the turn

`fleet-model <session> codex[:<model>]` (or the phone's Switch agent sheet) moves a session to
another agent with its thread handed over (`lib/handoff.mjs`), and a switch asked for mid-turn
waits for the turn to end (`lib/agent-switch.sh`). While it waits, `switching` names where it is
going, as the card's own message line says it — `codex`, or `codex (gpt-6.2-sol)` with a model —
and it is `null` otherwise. Like `lead`, it is something the TUI's card does not read as a
field: the TUI shows the wait in `msg` (`switching to codex…`), which the session page does not
draw, so the page's header takes it from here. `agent` changes when the switch happens, not when it is asked.

### nested leads: `sub`, `parent`, `workers`, `team_status`, `sub_head`

A worker can run workers of its own (`fleet-spawn` from its worktree makes a child, tagged in
`<sock>.<child>.parent`). Exactly two levels, and the wire mirrors the screens:

- **The top grid does not list a sub-worker.** It lists the sub-lead, whose `workers` is its
  team's rollup — `{total, need_you, working}`, each DIRECT worker counted by its own team's
  state — and the card words it as `2 workers · 1 working · 0 need you` (`rollupText()`, one
  wording in `web/grid.js` and the TUI; the desk's 28 columns take the shorter
  `1 of 2 working · 0 need you`). On the desk that line replaces the quoted message; the
  phone has room and shows it as its own line.
- **`team_status` is what a sub-lead's card is drawn in**: the busiest of the lead and its
  whole subtree, `need-you` over `working` over the lead's own `status` (nothing else travels
  up, and an asleep or exited worker lifts nothing). `null` on every card without workers
  and on `sub_head`. `status` stays the session's OWN state — the session screen reads it as
  "is this pane busy" — so a card is drawn from `team_status || status`, and when the two
  differ the age slot says the lead's own (`lead ✓ 2m ago`). `counts` folds the cards as
  drawn, so a sub-lead lifted to need-you is a need-you in the top grid's counts.
- **`--sub <name>` is that sub-lead's grid**: the sub-lead first (`sub_head: true`, drawn and
  tapped as an ordinary session), then only its children, each with `parent` set. `sub`
  echoes the name, and is `null` when the sub-lead has gone — a client asked for a sub-grid
  and got an empty top one, and must go back up rather than draw a name over nothing.
  `/api/grid?project=&sub=` is this, verbatim. `free_worktrees` is always empty there: a
  free worktree offered inside a sub-grid would start a top-level worker from it.
- **A tag whose parent is not on the fleet is ignored**, and that child is a top-level card
  again. A card hidden under a parent with no card is a session no screen can reach.

### `lead`: the card the TUI does not have

**`master` is in `cards`, first, and marked.** It was not, and that is the bug this
section was amended for — from the person using the app, after a week of real use: *"it's
not opening the main agent, just the sessions."* `gather()` had always filtered master out
of the grid, and `--json` inherited the filter.

**That filter is right for the TUI and wrong for a remote client**, and the distinction is
the whole of the fix. The grid is drawn from *inside* master: you are already in it, a card
for yourself would be redundant, `q` returns you there, and the header would count you
among the workers you are deciding about. A phone is inside nothing — it is a viewer of
every session — so for it master is not "here", it is simply unreachable. Same producer,
one argument (`gather({lead: true})`), two card lists; `--plain`, `--order` and the TUI are
byte-for-byte what they were.

- **First, not last.** The stack picker had already made this call for the same reason
  (`sessionStatuses`: the lead, then that project's card order) — and it has to be
  *outside* `applyOrder`, because `<sock>.order` is written from the TUI's own cards and so
  has never held master. Merged in, the lead would land at the END on every fleet that has
  ever been reordered. It is also just true that the lead is the card you opened the app to
  find. **The fleet's numbering is untouched:** `--order` still excludes it, so
  `Ctrl-f <p> <s>` and ⇧←→ at the desk count the same sessions they always did. The digit
  on a phone card is that card's own position, which is what `grid.js` already documents.
- **`lead` is a boolean on every card**, and the client must not re-derive it by comparing
  the string `"master"`. The producer decides it once; a client that compared the name
  would do it in the card list, on the session screen and beside each destructive button —
  three copies to keep in step, in front of the one verb that deletes work. `fleet-worktrees`
  already calls this row `LEAD`.
- **It counts.** `counts` is a fold over `cards` and nothing else — the only definition
  that cannot drift, since `web/grid.js`'s `countsFrom()` folds the same array in the
  client and the suite asserts the two agree on every fixture. It is also the right answer
  to the question §1 says this exists to ask: a lead sitting on a permission prompt is the
  most important `need_you` on the fleet, and "0 need you" over it would be the summary
  lying at exactly the glance you would act on. The TUI's header counts no lead because the
  TUI's cards contain none — one rule, two card lists.
- **`removing` on a free worktree** is true while a grid is deleting that checkout —
  `git worktree remove` on a big one takes the better part of a minute, so it is a state and
  not an instant. The TUI paints those cards `⋯ REMOVING` and refuses a second removal of
  the same one. The phone does not render it yet and shows such a worktree as free, which is
  the one place this wire format is currently ahead of the client.
- **`+ new session` and the FREE worktree cards are untouched.** `free_worktrees` already
  excluded the main checkout ("that's master's slot, never a free card"), so the lead
  arriving as a card takes nothing away from that list and adds nothing to it.
- **The Projects screen counts it, and that is a convergence rather than a change of
  mind.** `/api/projects` rolls each project up from these same cards, so a project's
  `total` gains one and a blocked lead turns its project card red — which is §1's whole
  question. The desk has always worked this way: `projectStatus` reads `sessionStatuses`,
  whose comment says *"Includes master: it's the project's lead session"*. So the phone was
  the surface under-counting, and the two now agree. The seam is asserted as an identity
  (the rollup's total *is* the card count `/api/grid` served for the same project, from the
  same daemon), because until then the rollup was only ever tested against a stub grid
  while the cards were only ever tested through the real emitter, and nothing crossed the
  join.

**And the lead cannot be stopped, reclaimed, renamed or parked — enforced server-side.**
`bin/fleet-stop` and `bin/fleet-rename` already refused by name, but they refuse in the
*shell*, and a nonzero exit from a `bin/fleet-*` command is deliberately not treated as a
refusal (several of them write to stderr on success). So `fleet_stop --reclaim master`
came back through `fleet-serve` as `ok: true` with the words *"refusing to stop 'master'"*
in the success toast, and the audit logged `result: 'ran'`. The refusal moved into
`plan()` in `mcp/fleet-dispatch.mjs` — the one layer both callers go through — so the MCP
server returns an `isError` and the daemon a 400 with `result: 'refused'`. The client not
drawing the button is the affordance, never the control (§7).

`fleet_pause` is refused for the same reason and on the same authority: `bin/fleet-governor`
already excludes master from the sessions it parks — *"master is never parked"* — because a
fleet whose lead is off drains no inbox and dispatches nothing, and the way out was
flipping a marker by hand. It only became reachable at all when the lead gained a card, and
there it is **swipe-left on the first card**.

**`fleet_resume` is deliberately NOT refused.** The recovery direction has to stay open, or
a lead parked by an older build could never be turned back on from the one surface that can
see it. Both halves of that asymmetry are asserted, in both callers — an untested asymmetry
is one the next reader tidies into symmetry.

`sched` carries the scheduled **prompt** as well as the time, and that is the other place
this schema is not simply what the card draws. `@10:30pm` with no way to say *what* will
be sent is half a fact: in the TUI you are one keystroke from the session and can go and
look, and on a phone you are not, so the text is the difference between a card that
informs and a card that raises a question it cannot answer. It is emitted **whole** —
a user-authored prompt of arbitrary length, the only such field here — because clipping
it in the emitter would be a display decision taken in the wrong layer, and §11.3 already
settled that content is served unredacted and bounded only for transport cost. The client
clips, exactly as it does for `msg`. The marker on disk also holds the `pid` of the
process that will send it; that is deliberately **not** on the wire, because it names a
process on one machine and means nothing to a client that is not on it.

Three rules this schema has to keep, each of which the TUI already keeps and each of
which is a way the summary could lie:

1. **`status` carries all nine values** — `need-you`, `working`, `ready`, `parked`,
   `idle`, `starting`, `unknown`, `limit`, `interrupted`. Do not collapse them client-side.
2. **`unknown` is not `idle`.** It means the agent's adapter has no validated busy
   detector and we genuinely cannot tell. Rendering a confident green dot it has not
   earned is the exact failure the status layer exists to prevent.
3. **`limit` is never folded into `ready`.** Five workers at a usage ceiling rendered as
   "5 ready" is the summary line lying at a glance, which is the one place it must not.

`--json` is additive. `--plain`, `--order` and the TUI are untouched — including the card
list: theirs has no lead in it, and `counts` follows whichever list it is folding.

## 5. Transport: reachable from anywhere, routable from nowhere

These are separable properties and the design depends on separating them.

**Recommended: Tailscale.** A WireGuard mesh — it works from cellular, a hotel, anywhere,
while the Mac has **zero inbound open ports**. Device-level keys, MFA through the identity
provider, MagicDNS for a stable name, and a lost phone is revoked from the admin console
in seconds. It fails *closed*: a misconfiguration makes the service unreachable, not
public.

**Explicitly not Tailscale Funnel.** That is the feature that publishes to the internet.

**Acceptable alternative: Cloudflare Tunnel + Cloudflare Access.** `cloudflared` is
already installed on this machine (another project's dev-stack skill uses it). Outbound-only,
no open ports, and Access adds SSO, policy and audit logs. Choose it if a real URL is
wanted. The tradeoff is honest: the hostname *is* publicly routable and all the security
lives in the Access policy being right, so it fails *open*.

**Rejected: quick tunnels.** `cloudflared tunnel --url` and `ngrok http` — both installed
here — publish to the open internet behind a random hostname. That is security by
obscurity, and scanners enumerate those hostnames. For an endpoint that spawns processes
it is not a tradeoff, it is a breach with a delay.

### Who can join the tailnet at all

The ACL question and the enrolment question are different, and only the second one
survives a compromised Tailscale account — an attacker with the account enrols their own
node and never touches the PWA.

**Tailnet Lock** closes that. With it on, a new node needs a cryptographic signature from
one of *your* existing trusted nodes, and peers reject an unsigned key, so **neither a
compromised account nor a compromised Tailscale coordination server can add a device**.
Available on the Personal plan.

It has a real failure mode that has to be handled at setup, not later: enabling it issues
**ten disablement secrets, once**. Lose those *and* the signing nodes and the tailnet
cannot be recovered — not by support, unless a secret was deposited with them in advance.
So designate both the Mac and the phone as signing nodes (two is the minimum anyway) and
store the secrets somewhere that survives losing both devices.

**A tag-based ACL** then narrows what an enrolled device may reach. The default tailnet
policy is `src: * → dst: *:*` — every device reaches every other — so a future work
laptop silently gets the fleet unless this is written:

```json
{ "action": "accept",
  "src": ["tag:fleet-client"],
  "dst": ["tag:fleet-server:8787"] }
```

Tags, not node IDs: a node ID changes on reinstall, and an ACL pinned to a stale one
either breaks confusingly or — if `*` gets pasted in while debugging — widens silently.

### Auth on top of the transport

The VPN authenticates a **device**, not a person; an unlocked phone on the tailnet is
inside. So the service also requires:

- **Outside direct localhost, a passkey whenever there is no live session.** Face ID on first launch and whenever
  the app comes back after 15 minutes without a request — backgrounded, relaunched or
  evicted by iOS, it is the same rule. Not a password: a password typed twenty times a day
  converges on something short, autofills from a manager on the very unlocked phone that
  is the threat, and is replayable. A passkey is bound to the secure enclave, cannot be
  copied off the device, and does not degrade with use.
- **Server-enforced, not client-enforced.** The passkey assertion mints a session token
  and the API rejects remote requests without a live one. Direct localhost is the
  explicit exception below. A lock screen that only gates the UI
  is decoration — `curl` with the bearer token would walk straight past it.
- **An idle window, not a deadline.** The token dies after `session_ttl` (900 s) *without
  a request*; every authenticated request — the visible app's own polls included — pushes
  its expiry to now + 15 min, and the response says so (`X-Session-Expires`) so the
  client's copy moves with it. No absolute cap: an app in use never asks for a face
  mid-task. A fixed 15 minutes from Face ID locked the owner out mid-use a quarter of an
  hour after every unlock, which is what this replaced.
- **Kept, so a relaunch is not an unlock.** The client stores the token in `localStorage`
  under the daemon's origin (an installed iOS web app keeps it across relaunches;
  `sessionStorage` does not) and tries it before the passkey; the first 401 clears it.
  The daemon keeps live sessions as `sha256(token)` rows in `serve-sessions.json` (0600,
  beside `serve.json`) and drops expired ones on load, so a restart — every deploy is one
  — logs nobody out. The file holds no token: reading it opens nothing.
- **Why that is still safe.** A stolen token is good until it goes unused for 15 minutes,
  so the bound on it is **revocation, and revocation is instant**: `fleet-serve revoke
  <id>` refuses the client's tokens on the running daemon's next request, deletes its
  rows from the session file, and a token minted before the revoke stays dead even if the
  same id is enrolled again.
- **A bearer token** identifying the enrolled client, device-bound and individually
  revocable.
- **A second passkey assertion on the destructive verbs** (§7).
- **Bind to the tailnet interface only**, never `0.0.0.0`, so a bug in the VPN layer does
  not immediately become a bug in this one.
- **An append-only audit log** of every request that changes anything, surfaced as a
  `fleet-inbox` row (§12).
- **Rate limiting**, because a token that leaks should be slow to exploit.

The layers answer different questions, which is why all of them are here: Tailnet Lock —
*can this device join*; the ACL — *may it reach this port*; the passkey — *is this the
owner*; the session token — *is that still true right now*.

Another app on the phone can be given ONE session, and nothing else, through this same
passkey: it signs in at `/connect` with an exact-match redirect and PKCE, and the owner picks
the session. The bearer it gets is checked on the machine where that session runs, and it can
be revoked from Settings. The routes, shapes, errors and threat model are in
[docs/CONNECT.md](CONNECT.md).

### On this computer (macOS and Linux): `http://localhost:8787`

The same client opens on the Mac without Tailscale: `ghostfleet web` (or `fleet-web`)
opens `http://localhost:<port>` in the default browser. It starts nothing; if `fleet-serve`
is not running, it says so and prints the command that starts it.

What opens, there and on the phone, is Ghosts until you switch to the whole app
([docs/ghosts.md](ghosts.md)): the screens this document describes are the whole app's.

`fleet-serve` listens on **`127.0.0.1`** on the same port, beside its tailnet address.
Nothing about the tailnet listener changes, and the phone sees no difference.

**The two listeners are independent.** Either one can be unavailable while the other serves.
- **The tailnet address is gone** (tailscaled down, or the machine moved to another
  tailnet): the daemon serves localhost and logs once that the tailnet listener is off, with
  the `fleet-serve init` line that fixes it.
- **127.0.0.1:<port> is held by something else:** the reverse. The tailnet serves, and the
  log says localhost is off, once.

A listener that is down is retried every 30 s. The retries are silent, and one more line
says when it comes up. The daemon exits only when neither can listen, and then names both
reasons. A configured address that policy refuses (a wildcard, a LAN or a public address)
is still fatal at startup, as it always was.

Two configurations
have no second listener, and both are reported at startup and by `fleet-serve check`:
- a config that is already `--bind 127.0.0.1` for `localhost`, where the configured
  listener is the Mac's own door;
- `127.0.0.1` bound for another name (a tunnel's). Serving two relying parties from one
  socket would mean reading the scope from the `Host` header, which the client writes.

**Direct localhost opens straight into the app.** Whoever can chat with a session can
already ask it to run commands. The terminal and editor add no new power, so they ask for
nothing beyond chat access: no per-open passkey and no device switch. The phone's app lock
stays: its passkey unlock grants remote chat access, including terminal and editor access.

The server grants local access only when all of these hold:

- it arrived on the server's localhost listener, identified by the listener itself;
- the connecting socket is loopback;
- Host exactly names this listener's localhost origin (blocking DNS rebinding);
- there are no forwarding headers, including pair signatures; unknown headers also fail
  closed, using a small allowlist of normal browser headers;
- every state-changing request and terminal WebSocket upgrade has the exact local Origin;
- the browser did not say the request came from another site: `Sec-Fetch-Site` is absent,
  `same-origin` or `none`, and anything else fails closed, `same-site` included. An `<img>` or a
  no-cors fetch from another site sends no Origin, and its answer is opaque, but what it asks for
  is done; this closes that. Every client of ours sends one of the three: the desk page in Chrome
  and in WebKit, curl, the hooks and the MCP tools;
- the client socket belongs to the daemon's uid, on Linux and on a Mac alike:
  - on Linux the daemon finds the client's complete address/port tuple in `/proc/net/tcp` or
    `/proc/net/tcp6` and reads its uid;
  - on a Mac it asks `lsof` for the process holding the client end of that tuple, in that
    direction (the server's own end is always this uid), once per connection and before the
    request is judged. An ordinary user's `lsof` sees only that user's processes, so another
    account's connection finds no match. A lookup that has not answered within 2s is killed;
  - another account on the same machine, an unreadable proc table, no `lsof`, a timeout or
    output that cannot be read all get the passkey lock.

A request with no Host, and every request at a listener that answers to no name, is refused. The
403 says only "unexpected Host", and the names this server answers to go to its log, not to the
client.

These checks are per request. The client learns `local_trust` from `/api/health`; it never
infers trust from the address bar and receives no reusable local bearer token. Every POST
with a foreign Origin is refused, and no response grants access through CORS. The same
checks protect local terminal tickets when the WebSocket connects. Local processes under
the owner's account have the same access as the owner. Other accounts on the same machine do
not, so a Mac shared by a family keeps local trust for its owner's account alone.

Local trust defaults **on** on both platforms. The installer creates
`~/.config/ghostfleet/local-trust` containing `on` if it is absent and preserves an existing
choice. To require passkeys locally as well, write `off` to that file; it takes effect on
the next request and closes local terminals on their next authorization check. Only `on`
(or an absent file) enables it; malformed or unreadable settings fail closed.

The configured tailnet address has its own TLS server; `serve()` creates it separately
from `listenLocal()`'s loopback HTTP server. Requests and WebSocket upgrades receive their
listener identity there, before any headers are inspected. A tailnet request cannot select
the localhost listener with Host or forwarding headers. A standalone configured loopback
listener for `rp_id: localhost` is marked as localhost by the server too.

For the additional proxy-header checks, measured on a scratch HTTP server: Tailscale Serve arrived from `127.0.0.1` with a tailnet
Host, `X-Forwarded-For/Host/Proto`, `Tailscale-Headers-Info` and the Tailscale user headers.
Pair forwarding also arrived from `127.0.0.1`, with Host localhost and
`X-Fleet-Pair/Ts/Nonce/Sig` plus `X-Fleet-On-Behalf`, **without** `X-Forwarded-For`.
Neither path receives local trust. The paired host's app and a phone through Tailscale
continue to use the passkey session they use for chat.

When local trust is off, localhost is its own passkey relying party. Enrol at localhost
with `fleet-serve enroll mac` and the code printed there. Its passkeys, challenges and
session tokens remain separate from the tailnet listener's.

### Connecting a phone by QR

The QR holds the address the phone opens and the one-use enrolment code, the code in the URL
**fragment** (`https://<name>.ts.net/#pair=CODE`). A fragment is not sent to a server or a
proxy, nor carried in a Referer; the page reads it, takes it out of the address and history,
and goes straight to creating the passkey. A code that was used or has expired says so.
`lib/pair-qr.mjs` is the one place the link is built.

`fleet-serve enroll <id>` prints it above the code, two columns and one line to a module where
the window has room for all of it (about 90 by 57) and half that size where it has not. Neither
is drawn with full blocks: macOS's Terminal draws those shorter than a line, which cut the code
into strips no camera could read. The app shows it in a sheet under
Settings, **Connect a phone**, to either:

- the app on the computer itself, on local trust; or
- an enrolled device that passes its passkey **again**, with user verification, at that
  moment. A session token alone is refused: the code makes a lasting device, and a stolen
  session must not be able to. This is the way in where the computer's browser is not local
  trust (under WSL the browser reaches the daemon through a relay). The new passkey records
  which device opened its code (`fleet-serve clients`, and the audit log). Revoking
  a device closes a code it has open; devices it already added stay until revoked themselves.

The computer's own app makes a passkey for itself through the same window. A switch that needs a
passkey touched now (Use this computer, Use the screen, Use a browser, this Mac's Messages) opens
**Set up a passkey** when the browser has none, and the sheet asks `POST /api/desk-enrol`:

- it opens a window for a client named `desk`, numbered from the second one on, never a phone's
  name;
- it opens for this computer's own app on local trust, or for an enrolled device that has just
  passed its passkey for this route;
- a paired machine is refused, a relay is refused, and a session token alone is 428;
- the code goes back to the page and on to `/api/auth/register`: it is never typed and never shown;
- `fleet-serve clients` lists the desk, and the audit records `enroll_open`, confirmed `local` or
  `passkey:desk-enrol`.

A paired machine is refused in every case. With no HTTPS name a phone can reach, no QR is
drawn and one line says what is missing. Under it, **Use it from anywhere** takes a join code
and puts the computer on a relay (docs/relay.md §3), behind this same gate. On a relay, the sheet
opens on the relay's QR instead, with this one a tap away.

### Several machines, one app: `fleet-serve pair`

Someone with a fleet on a laptop and another on an always-on VM had two home-screen apps and
two passkeys, because each `fleet-serve` is its own app. Tailscale connects the devices but
merges nothing. Pairing merges them: open the app from either machine and it shows both.

```
laptop$ fleet-serve pair --as laptop          # opens a 5-minute, one-use window, prints a code
vm$     fleet-serve pair https://<laptop>.ts.net ABCDE-FGHJK --as vm
```

**The phone still logs in to one machine.** A passkey belongs to the rp_id it was made for,
and WebAuthn does not work across origins, so the client never talks to the other machine
directly. The machine it opened (the *home host*) answers for the other one by proxying,
server to server, signed with a credential the two exchanged once, at pairing.

- **Addresses.** The other machine's projects are `<name>@<host>` (`acme-api@vm`). A project
  name cannot contain `@`, so a bare name always means this machine. Every address that
  existed before pairing keeps its meaning, the card digits included. This machine's
  projects come first.
- **What the screens show.** Each tab carries its machine (`laptop · work`, `vm · work`),
  and so does every project row, every queue item and every account line. A machine that does
  not answer is still listed, as one card reading `offline · last seen 3h0m ago`. It is never
  left out. With one machine, nothing on any screen changes.
  One answer that runs out of time is not that. The machine is asked `/healthz` at once, and is
  offline only when that gets nothing in four seconds; a refused connection counts at once. One
  that is slow but there keeps its projects and ghosts from its last good answer, and the read it
  was too slow for is left alone for ten seconds while the others go on.
  **No list waits long for another machine.** One that is offline is not asked: the list comes at once, and
  the read starts a look at `/healthz`, at most one in ten seconds, which is how it is found back. One that
  is not known to be offline is waited for 0.8 s when there is something of it to show, and up to 2 s, once
  for each list since it was last heard from, when there is nothing. Its answer is still taken when it comes
  late: it is kept in memory for the client it was given to, 15 s at most (the projects and ghosts as above),
  and dropped when something there is answered from here, a finished sign-in too, when that client's record changes, and on unpairing.
  A tap and the push watch wait as long as they always did. Reviews says that a machine did not answer when it
  is offline, when it let the whole limit go by, or when it was quick the last time and now gives nothing. One
  that is merely late is not named there, and its runs come with the next read.
- **What crosses:** the projects list, grids, a conversation (read and send), the pane, the
  queue, usage, and wake, park, resume and reopen. Search covers both machines, because it searches
  the merged list. One read exists for the hosts themselves rather than for the phone:
  `/api/presence`, two fields saying how long since someone typed there, which each host's
  push hold asks the other ([§9](#9-push)).
- **Photos cross where a send does.** The home host forwards the photo, signed, to the
  machine the session runs on. That machine stores it and runs every check a local photo
  gets. It answers with *its own* path, and the send that follows goes to the same machine,
  so that path names the file where the agent will read it. Both audit logs record it. The
  permission is not a separate setting: a photo is allowed only while `fleet_send` is. A
  machine that does not answer shows as a failed upload that names it.
- **Terminal and editor cross on the same terms as chat.** The home host authenticates the
  caller and relays a signed WebSocket upgrade to the paired host. Each ticket is short
  lived and single use; the home ticket is bound to the caller's exact session, and the
  remote ticket to the pairing and signed caller. Ending that session or removing the
  pairing closes access. Project sharing rules apply just as they do to chat.
- **A lead comes up from the phone in any state, on either machine.** The project page's lead
  button wakes an asleep lead, resumes a parked one, reopens a lost one on its own
  conversation, and starts one for a project that has none. That last is `fleet_lead_start`,
  which takes the project's *name* only: it starts a project the other machine already has
  registered and shares, as that project's own agent in its own checkout, with no prompt. It
  refuses a lead a wake or a reopen would bring back, and names the verb that would. A refusal
  shows its reason on the phone.
- **What does not cross:** any passkey verb (a passkey only verifies on the machine it was made on), and project
  settings. Adding a project does not cross either: it takes a path, and a paired machine
  never chooses a folder the other one runs code in. Each is refused on the home host, by name.

**Keeping a project to this machine.** Each project says what a paired machine may have of it,
set on the machine that has the project:

```
fleet-project pair                               # every project: profile, value, where it comes from, whether a paired machine sees it
fleet-project set billing-svc pair hide          # one project
fleet-project set --profile personal pair hide   # every project of a profile that has no value of its own
fleet-project set scratch pair share             # one project of that profile, shared back
fleet-project set scratch pair default           # back to the profile's default
```

- **`share`** (the default) is everything above. A machine where nothing was set behaves as it
  always did.
- **`hide`** makes the project absent from every paired read: no row, session, pane,
  conversation, queue item, review run or memory event, and no name in any of them. A send,
  wake, park, resume, photo or review verdict aimed at it is answered exactly as a project this
  machine never had is answered (`unknown project`, `no such run`), so the answer does not
  confirm it is there.
- **Only a paired machine's signed requests are filtered.** This machine's own phone, web
  client, leads and commands see every project, whatever the setting says.
- **It applies from the next request**, with nothing restarted. The one lag is on the other
  machine: when this one does not answer in time, the other may show its last good list, up to
  a minute old.
- **The memory needs both switches.** A project's events cross only when its privacy is
  `include` *and* this setting is `share` ([MEMORY.md](MEMORY.md)).
- **It hides projects, not words.** A shared project's conversation, pane or memory that
  mentions a hidden project by name still carries the name.
- Stored beside the project's other settings: `<fleet-dir>/<sock>.pair`, and the profile's
  default in `<fleet-dir>/pair.default`. A value this version does not know reads as `hide`, so
  a later version can name machines one by one without an older one sharing a project with all
  of them. So does a value that is there and cannot be read.

**The credential.** Pairing leaves two secrets on each side, one per direction. Each side
signs with the secret it uses to call the other, and checks the other's requests with the
second one, so a signature cannot be replayed back to the machine that made it. Both are
in `serve-peers.json` beside `serve.json`, at 0600. After pairing, the secret itself is
never sent again. Every proxied request carries an HMAC over its method, path and query,
body digest, timestamp, a single-use nonce, and the client it acts for. So there is nothing
in a URL or a log that could be used to make another request. Pairing over plain `http://`
is refused unless both ends are loopback.

**Identity.** The remote machine takes its *host* half of an identity (`laptop/phone`) from
its own record of the pairing. The *client* half comes from the signed request. An
`X-Fleet-On-Behalf` header that is not inside a valid signature is refused outright, so a
phone's own token cannot use it to write someone else's name into the audit log.

**Limits and the record.** The phone's request passes the home host's rate limits and
per-client caps before it is forwarded. The forwarded request passes the remote's limits,
per address and per `<host>/<client>`. Every proxied action is written to **both** audit
logs: the home host records that it forwarded it (`via: proxy`, `host: vm`), and the remote
records that it ran it (`via: pair`, `origin_host`, `origin_client`).

**Unpair** with `fleet-serve unpair <host>` or from the settings sheet's *machines* list.
It revokes on both machines if the other answers, and on this one regardless, so the other
machine's signature stops working here at once. `fleet-serve pairs` lists the paired
machines and when each was last heard from. `fleet-serve relabel <host|self> <label>`
renames how a machine is shown here. Its address does not change.

**A lead's tools cross too, on the same hop.** A lead session's MCP tools take the same
addresses: `fleet_projects` lists both machines with a `MACHINE` column, and `fleet_list`,
`fleet_read`, `fleet_inbox`, `fleet_send`, `fleet_interrupt` and `fleet_spawn` take
`project: "toolbox@vm"`. They sign the same way the proxy does, with the calling session
(`agent:<socket>/<session>`) inside the signature, so both audit logs say which session on which
machine did it. Reads cross as soon as the machines are paired. Sends, interrupts and spawns are
off until the machine being acted on allows them, per pairing:

```
vm$ fleet-serve pair --agents on laptop     # the laptop's sessions may now act on this vm, and have a file you name
vm$ fleet-serve pairs                       # AGENTS: act / read
```

The same switch is what lets the laptop's Settings turn on a connected app's sign-in switch on the
vm, with a passkey touched for it on the laptop ([CONNECT.md §11](CONNECT.md)). Off needs neither.

Project sharing applies unchanged: a hidden project does not exist for these tools either. What
the phone may not do across, a lead may not do either: adding a project, choosing a folder and any
passkey verb stay on their own machine. Stopping, the queue and wake stay there too. The worked
example, and what a session started before the update sees, are in
[ORCHESTRATION.md](ORCHESTRATION.md#the-other-machine--projectmachine).

## 6. Client: a PWA, and the reason is the repo

The client is a **Progressive Web App**, served by `fleet-serve`, installed to the home
screen. React Native was considered and rejected — the deciding argument is not developer
preference, it is what this repository is:

```
$ cat package.json | grep -c dependencies      0
$ ls node_modules                               (does not exist)
$ grep -ahoE "^import .* from '[^n.]" bin/*.mjs mcp/*.mjs
                                                (no output — node builtins only)
```

ghostfleet is a **zero-dependency npm package** on node ≥18 builtins: 5 shell scripts, 4
`.mjs`, 2 tmux configs. A PWA keeps that — one HTML file and one JS file served by a
process that already exists. React Native brings `node_modules`, a build step, EAS and a
native toolchain into a package whose whole pitch is `npx ghostfleet`.

Two supporting reasons: the UI is a **monospace card grid**, which is native to HTML and
something RN's flexbox would fight to reproduce; and updates are instant, which matters
for a tool that will be iterated on daily. The Apple Developer account is available, so
distribution cost is *not* part of this argument.

**Note on Expo Go**, since it was raised: it is a development sandbox, not a distribution
channel. Shipping installed requires EAS Build plus TestFlight. Running permanently inside
Expo Go against a dev server is possible for personal use but needs Expo Go open and the
dev server up, and cannot do reliable background push — the worst combination for a thing
you glance at from a café.

**If push reliability proves to be the blocker, RN becomes correct and the migration is
cheap**, because the server API does not change. That is a reason to specify §4 well, not
a reason to build RN now.

### The layout is the grid

Not a new design. `renderGrid()` computes its card columns from width — `const nc =
cols()` — so **a phone is `nc = 1`**. The card is the same five lines `cardLines()`
produces:

```
╭─ 2 api-fix ──────────────────╮
│ ◆ working           busy 41s │   status · age (or ↻ reset, or @scheduled)
│ api-fix · feat/retry… #1184  │   worktree · branch  (+ agent when != claude, then the PR)
│ "All three cases covered. R… │   last message
╰──────────────────────────────╯
```

The `+ new session` card and the grey `FREE` worktree cards carry over unchanged, because
they are already cards. Screens map one to one: Projects → grid → session. Keys map to
touch: `1-9`/`⏎` → tap, `⇧hjkl` → drag to reorder, `p`/`P` → swipe, `x` → long-press with
the same `y = yes` confirmation.

**The stack** was the one screen with no phone equivalent, because it exists to put four
sessions side by side and a phone has no side. The owner has since asked for it on the web
anyway, and it takes the shape each window allows: side-by-side columns at a desk, and on a
phone one conversation at a time, a swipe apart, with `2/4` in the bar (web/README.md, *The
stack*).

The one screen that is **not** a mirror of a TUI screen is the session screen, because the
TUI has no such screen: `⏎` on a card *attaches to the pane*. §7a is what that means on a
phone, and getting it wrong was the first thing a user noticed.

### Text size, rotation, and the keyboard

Three things about the viewport that were each reported from a phone and each measured
before they were changed.

**The chrome does not scale with the reader's text.** iOS Dynamic Type takes body text to
about 53px at its largest accessibility size, and every control in the session bar had been
sized in `em`. Measured at 320px with the body at 30px: `.who` and the mode chip had both
already shrunk to **zero** and the row still needed 406px, of which `chat|pane` alone was
231. A row wider than the phone makes the body scrollable sideways, and once the page is
scrolled *every* screen shows a clipped right edge — which is why the send button reading
`senc` and the ⋯ hanging off the edge were one bug and not three.
So a name is content and scales; a back chevron, a view switch and a ⋯ are affordances and
are sized in px, because what they need to be is tappable rather than proportional. Rows
wrap as a last resort, buttons truncate rather than leave the screen, and `overflow-x: clip`
on `html, body` is the backstop that turns "the whole app slid" into "one label is short".
The rule this file has stated since #48 — one region scrolls, the page never moves sideways
— is a rule the stylesheet keeps now rather than one somebody has to remember.

**Rotation is unlocked, and that is only safe because the grid grew columns.** The manifest
no longer pins portrait. On its own that gives a tablet one card stretched across a
landscape viewport, which is worse than the lock — so `.cards` is a grid whose track
minimum is one card wide (`min(33ch, 100%)`, the card plus the gutter the TUI leaves, capped
so a phone's single column can never be wider than the phone). A wider viewport gets *more
cards*, which is exactly what `cols()` does at the desk. Measured across the three font
sizes `fitCards()` lands on: phones are **1 column at every size**, an iPad portrait 2–3, an
iPad Pro landscape 3–6. `font-size: var(--fs)` on `.cards` is load-bearing — `ch` resolves
against the element's own font, and measuring it at `body`'s size while the art is drawn at
`--fs` laid a 269px card into a 265px column.
*Not verified:* whether iOS honours `orientation` for a standalone PWA at all. It has
historically ignored it and no desktop browser can answer the question. If it still does,
nothing regresses — the tablet stays portrait with fewer columns.

**And the software keyboard is left alone, after one attempt at handling it.** This is worth
reading before anybody tries again.

The problem is real: on iOS the keyboard is not part of the dynamic viewport, so `100dvh`
does not shrink when it opens, and Safari's own move is to **pan the page** to bring the
focused composer into view. The attempted fix drove the shell column's height from
`visualViewport.height` and called `scrollTo(0, 0)` from visualViewport's `scroll` handler to
undo that pan. On a real iPhone it produced the opposite of the intent — the composer pinned
to the **top** of the screen over the status bar, the transcript black beneath it — because
a `scrollTo` inside a scroll handler is a fight for the scrollbar that the page loses, and
because visualViewport's `height` and `offsetTop` do not reliably revert when the keyboard
closes, so geometry derived from them is left misaligned. That is a documented property of
the API, not a bug in the attempt.

It is `dvh` again and Safari pans as it likes: a pan that ends is survivable where a layout
that never recovers is not. The one piece kept is the bottom safe-area inset collapsing while
the keyboard is up — that is a *padding* rather than a geometry, so its worst case is 34px
wrong for a moment. `interactive-widget=resizes-content` would be the clean answer and Safari
does not implement it.

**Why the suite was green through all of it**, which is the part with the lesson in it. The
harness fakes visualViewport to the shape iOS presents — layout viewport unchanged, visual
viewport short by a keyboard — and *that much is faithful*. What no desktop engine does is
**respond** the way Safari does: it does not pan, and it does not leave those values
unreverted. So the rows asserted the client's reaction to a fake and read that as the feature
working. `the composer sits above the keyboard` was measurably true in Chrome and false in a
hand. It is deleted rather than weakened, with a comment saying not to add it back: whether
the composer is comfortably reachable above a real keyboard is a **device** question, and no
amount of headless measurement can stand in for it.

## 7. Full parity, and where the guardrails actually live

**The phone gets the whole verb set, including `spawn` and `stop --reclaim`.** A
read-only first phase was proposed and rejected: an app that reports a worker has been
blocked on "Allow `pnpm test`?" since 9pm and cannot answer it has not solved the problem
that motivated it, it has only described it more conveniently.

That decision does not lower the bar from §1, it moves where the bar is enforced. If
capability is fixed at parity, security stops being about *restricting what can be done*
and becomes about *proving who is doing it, and leaving a record*:

- **Passkey / WebAuthn re-auth on the destructive verbs** — `spawn`, `stop --reclaim`,
  `rename`, `kill`. Not a block; a biometric prompt at the moment of action, so a phone in
  someone else's hand is not the same as a phone plus its owner. **This makes the phone
  stricter than the terminal**, which cannot ask for a fingerprint.
- **The TUI's own confirmations, reproduced.** The grid already guards these, and
  inheriting them *is* parity rather than an addition:

  ```
  kill session 'api-fix'?                y = yes · any other key = cancel
  remove worktree 'toolbox-3' (feat/x)?  y = yes · any other key = cancel
                                         f = remove anyway
  ```

  A phone confirmation is a second deliberate tap, and `--force` needs its own.
- **Every mutating call writes an audit row**, and that row surfaces as a `fleet-inbox`
  entry (§12). A log nobody reads is a compliance gesture; a log that appears in the grid
  is a control.
- **Rate limiting**, so a leaked token is slow to use.

Enforcement is **server-side on the tool name**, never on which buttons the client draws.
A client-side restriction is a suggestion.

### The things that could not transfer

**The `Ctrl-n` editor tab was the first, and the owner has since asked for it** — the desk's
LazyVim from the web. It is the terminal's screen with the editor tab in it (`bin/fleet-tab
edit`, `_edit-<project>`), opened by the same request and behind the same four gates below:
nvim's `:terminal` is a shell, so the editor is no lesser surface than the terminal and gets
nothing lighter. `Ctrl-n` itself is the browser's, so on the web it is `Ctrl-a n` — the desk's
own fallback — or `editor` beside `terminal` behind a `⋯`.

**The stack was the second, and the owner has since asked for it** — several agents, across
projects, on screen at once — so it is on the web as columns at a desk and as a swipe between
conversations on a phone (§6, and web/README.md *The stack*). "A phone has no side" is still
true; what changed is that one conversation at a time, a swipe apart, turned out to be the
phone's way of having several.

**The terminal and editor use the same permission as chat.** Whoever can send a prompt
can already ask the session to run commands. Opening an interactive shell or editor adds
no new power, so it asks for no extra passkey and has no device switch. The phone's app
lock remains the remote login. A paired machine's terminal follows its chat access too.

Both tabs use the project's fleet tmux session (`bin/fleet-tab`), visible at the desk.
The short-lived, one-use ticket binds the WebSocket to the exact caller session; Host and
Origin are checked at the upgrade, and expired or revoked sessions cannot spend tickets.
The terminal closes after its idle window without a keystroke. Output does not count as
activity, and closing the browser leaves the tmux tab available at the desk.

### The one place the phone shows LESS, and why the numbers did not move

**Profile tabs on the Projects screen** — `all`, then one per profile — are a control the
TUI does not have. Everything else here is the desk's screen at `nc = 1`; this is the
phone deciding what to draw. It earns that because a phone is a glance and a fleet is not
one list: *"add like tabs on the projects page to differentiate between work and
personal."* `all` is the default and hiding nothing is the first run, because §1's
question is *is anything blocked on me* and that must not need two looks — which is also
why a tab carries its own `need you` count when it has one. A tab that hid a blocked
project silently would be the summary lying at exactly the glance you would act on.

**The number on a card is an address, and it stays global.** `Ctrl-f <p>` resolves through
`proj_nth()` in `bin/ghostfleet`, which counts **every** non-comment line of
`~/.config/ghostfleet/projects` — no profile filter anywhere on that path, and
`fleet-grid`'s `pBuild()` and `fleet-serve`'s `/api/projects` are equally unfiltered. So
the phone's merged list has always agreed with the desk, and it goes on agreeing: filter
the array and number the result, and `scratch` would be card 1 in the personal tab while
`Ctrl-f 1` opens `acme-api`. **The tab decides what is drawn, never what a card is
called** — a digit that sends someone to the wrong project is worse than no digit.

**The demo fleet is the second thing this screen hides, and for a different reason.**
*"hide the demo account from the real phone."* `ghostfleet demo` registers three throwaway
projects under `~/gf-demo` in a `demo` profile, and this is the only merged **screen** —
every screen you browse, at the desk or here, is scoped to one profile, so the demo is
invisible unless you type `ghostfleet demo`, and it sat in the same list as real work only
here. So this is not a phone-specific carve-out: it is the one screen the merge reaches.
`fleet-project list` and the MCP's project list *do* merge, and they stay complete on
purpose — those are explicit enumerations, and a demo row you cannot see is one you cannot
remove.

The rule is **derived, never configured: hidden once there is real work to hide it from,
shown in full when it is all there is.** The second half is the one that matters. Somebody
who followed the README ran `ghostfleet demo` and has nothing else yet — hiding it from
*them* opens the app on an empty screen and undoes the first-run flow that sent them
there, which is a worse bug than the one being fixed. A setting was the alternative and
was rejected for the reason the tab strip is also derived: it would be a second thing to
keep in step with a file anyone can edit by hand. The tab goes with it, or *hide the demo*
leaves the word `demo` on screen one tap from the thing that was meant to be gone.

It is a **drawing** decision, like the tabs: the rows keep the index they had, so the two
hidden cards above `billing-svc` do not renumber it. The cost is a false positive worth
naming — somebody whose *own* profile is called `demo` sees it hidden here once they have
other projects, and the recovery is to call the profile something else.

Two consequences worth stating, because both look like bugs until you know: a digit key
still opens the project with that number even when the tab is not showing it (it is an
address, not a position on screen), and a drag inside a tab moves a project past the
neighbours it is hiding, so one press is one *visible* step. The alternative — a single
step that swaps with a card you cannot see — reads as the gesture doing nothing.

Everything else maps: `n` new · `w` worktree · `s` schedule · `p`/`P` pause and resume ·
`x` kill or remove · `,` settings · `⇧hjkl` reorder · `Ctrl-f` jump · `Ctrl-p`/`Q`
projects · `q` back.

## 7a. The session screen: a chat, with the pane one tap away

**This section has been wrong twice, both times for the same reason — it was written before
anyone had lived with it — and the two corrections point in opposite directions. Read them
in order, because the second does not undo the first.**

### Correction 2 (current): it is a chat

*"can we literally convert it to a normal chat like the Claude app... now it look weird it
has a bunch of buttons and the chat is very small, also let's see if we can add smth to
reproduce the last message like an audio... it's not that responsive either, the screen
moves around."*

Four complaints, four different causes, and only one of them was styling:

- **"a bunch of buttons and the chat is very small."** The session screen was a header, a
  card, **ten** footer buttons, a view switch and *then* the content. On a 390×844 phone
  that is over half the screen spent before the first message. The verbs are one `⋯` sheet
  now; nothing was dropped and the lead's refusals are still absent from it.
- **"a normal chat."** The transcript was a table — newest-first, every row stamped
  `HH:MM · role`. It is bubbles now, oldest at the top, opened at the bottom, with a
  **composer** instead of `send a prompt` opening a full-screen form to type one line.
  Two roles, two sides. This is the one part of the client that is deliberately *not* a
  transcription of the TUI; the cards still are, and `grid-parity` still holds them to it.
- **"the screen moves around."** Structural, not cosmetic. The whole app was a single
  scrolling *document* that `render()` wipes and rebuilds every poll — 5s for the grid, 2s
  for the pane — so nothing owned the scroll position and every repaint dropped the reader
  wherever the browser landed. Worse, the pane's box was sized by *measuring* the space
  left under a button bar that rewraps, so the layout moved when the buttons did. There is
  now a shell: the page itself never scrolls, and the one region that does is a flex child
  that owns its own `scrollTop` (the idiom the pane already had, applied to the chat).
  `sizePaneBox`'s measurement is dead under it — flex is given the height, so measuring it
  was standing in for a layout that could not answer the question.
- **"reproduce the last message like an audio."** `SpeechSynthesis`, in the browser
  already: no network call, nothing for the CSP to refuse, no service to keep alive. One
  button, in the composer, reading the newest assistant turn — a speaker on every bubble is
  the button wall again. **What is spoken is not what is written:** fenced code becomes the
  words "code block" (you cannot follow code by ear, and pretending otherwise costs a
  minute of listening), inline code loses its backticks, links become "link", and it is
  capped at 1200 characters because there is no way to skim a voice. It is a stop toggle,
  because two voices at once is the failure mode of a play button.

**And the default view flipped, which is the part that had to be paid for rather than
argued away.** Correction 1 below moved it to the pane for a reason that is still true: a
permission dialog is drawn by the agent *into its pane* and is not in `/api/session`'s
payload at all, so **a chat cannot show one**. So a blocked session says so *in the chat* —
a red banner naming exactly that, with one button to the pane, where the answer is typed.
The chat is the better place to read a conversation; the pane is the only place to unblock
one; the banner is the seam, rather than something to find out.

Two things came free with the layout, both pre-existing and both invisible while that
screen was small: `save()` had never persisted `session`, so quitting from a session and
reopening restored the session *screen* with nothing on it (`'null' is not on this fleet's
grid any more`) — it now persists the session and **clamps**, because you cannot be on a
screen whose subject is missing. And a restored screen **seeds the history trail**, or the
first back-gesture out of it leaves the app.

### Correction 1: the pane, and why it is still here

*"it doesn't look like a normal chat and i can't see the commands that is running — is it
possible to make it look exactly as the computer version?"*

Both halves were true and they had one cause. The session screen rendered `/api/session`,
which goes through `fleet-read --json` and emits `{ts, role, text}` — assistant and user
**prose**. A tool call, the command inside it and its result are not in that payload at
all. So the screen was not under-rendering the commands; it never had them, and no amount
of client work could have produced them.

*Later:* the payload grew two event roles, so the chat can say THAT something happened
without pretending to be the pane. `compacted` is a context compaction (its summary as a
folded detail), and `tools` is a run of consecutive tool calls folded into one item —
`tools: [{name, detail, ts}]`, where `detail` is one line of what the call was asked (a
command, a path) and a finished background task is a call named `task`. Both draw as a small
muted card. Before that, the compaction summary and every background-task notification were
`role: "user"` and drew as the owner's own bubble. Results are still not in the payload: the
pane is the place for output.

*Later still:* a message sent while a turn runs and what the agent says between two calls are in
the payload too; both are filed under other record types, and `bin/fleet-read` says which and how
it tells a note from private reasoning. A note carries `progress: true`. A message stands where the
turn READ it, and `ts` never goes back down the page, so one that was sent before the line above it
carries that line's time. A page is never cut inside a second, so it can hold a message or two more
than it was asked for, and a `before` older than anything readable answers an empty page.

*Later still:* the chat says what the agent is doing while it works, and what it did after.
A **step** is one `tool_use`; a **turn** runs from the prompt to the reply Claude ends it with
(`stop_reason` `end_turn`), and a background task's notice starts a new one. `fleet-read`
counts each turn's steps before the page is cut and puts them on the last thing the agent
said in it — `steps: { n, list: [{tool, arg}], open? }`, the list capped at its last 40 — and
serves `live: { open, n, step }` beside the newest page: whether a turn is under way, how many
calls it has made, and the one it is on. `arg` is the call as the pane heads it (a command's
first line, a path relative to the session's folder, a subagent's description, a search's
words), one line, at most 80 characters. The ship's row then says `Running a command · step 3`
in one line whose height never changes, and an answer that did something carries `8 steps` in
its header row, opening the list as a sheet. A ghost's chat words each step in plain language
from the kind of tool alone (web/ui/steps.js): the only input that reaches it is a web search's
words, a page's host and a connector's name, which is in the tool's name, never in its input.

And "exactly as the computer version" has a precise answer, because at the desk `⏎` on a
card **attaches to the tmux pane**: you get the Claude Code TUI — `⏺` bullets,
`⎿ Bash(…)` tool headers, the spinner, the elapsed counter, the permission dialog. That is
the thing being asked for, and this repo already has the rule for how to get it. CLAUDE.md,
about every status detector here: **the pane is the truth.** Reconstructions drift; that is
why nothing in this codebase infers what a session is doing from anything but its pane.

So: **`GET /api/pane` returns `tmux -L <sock> capture-pane -p -e -t <session>`**, and the
client renders the escapes. A real permission dialog, on a real 390pt viewport — the `⏺`
bullet, the `Write(hello.txt)` tool header, the diff, the numbered choices, and `answer
keys` sitting above it:

<img src="img/pane-permission-dialog.png" width="360" alt="the session screen showing a
Claude Code permission dialog captured from the pane">

```
GET /api/pane?project=<name>&session=<name>[&scrollback=0..2000]
 -> { ok, project, session, scrollback, at, pane: "<text with SGR escapes>" }
```

`-e` is the whole point — it keeps the SGR escapes, and colour and attributes are how the
TUI distinguishes a tool header from prose. Without it you get grey text that technically
contains the commands and reads like a log file. Scoped by the fleet's **socket** and
targeted as a bare `-t <name>`, exactly as every other reader in this repo is, and for the
reasons both are already written down: every project has a session called `master`, and a
session name can be tmux target syntax (`bin/fleet-tab`).

No geometry from tmux in that payload, though `display-message -p '#{pane_width}'` would
answer directly. That would be a **second** resolution of the same target, free to
disagree with the capture beside it — so the client counts rows and columns from the bytes
it was actually sent, which cannot.

### It does not attach, and it does not resize

`capture-pane` reads. **Attaching** is what would make the daemon a tmux *client*, and a
client sizes the window to fit itself: a phone attaching to a 269-column pane reflows the
agent's window to ~40 columns, and the desktop finds its session cropped. The neighbouring
lesson is already in CLAUDE.md too — *a detector measured at full width can go blind in a
narrow one* — so a phone-shaped pane would not merely look odd at the desk, it would take
the fleet's own status reading with it.

"Just capture it at phone width" is the same mistake wearing a rendering costume. It is a
write to the fleet. The phone is a spectator of the grid the desk laid out.

### Width is the honest problem

The pane was captured at whatever the desktop layout gave it — **269 columns** on this
machine's fleets, measured — and a phone is about 40. Nothing makes that readable at once,
so the design does not pretend otherwise:

- **Never wrapped, never reflowed.** A wrapped TUI is unreadable and is no longer the
  computer version. It scrolls **sideways inside its own box**, and the page body never
  does — a body that scrolls horizontally slides the whole app off the screen, header and
  verbs with it.
- **Both readings are offered.** `fit` scales the whole pane into the viewport to see its
  *shape* — is there a dialog, is a diff on screen, where is the spinner — and `±` takes it
  back to a size you can read and pan across. Font-size rather than a transform, so the
  glyphs re-lay out crisply at every step. All 269 columns at once, which is unreadable and
  is not meant to be read:

  <img src="img/pane-fit.png" width="360" alt="the same screen with fit pressed: the whole
  269-column pane scaled into the viewport">
- **The box takes the screen that is left below it,** measured. A `vh` constant is wrong on
  every phone, because the verb bar above it wraps to however many rows the buttons need —
  and what falls below the fold is the *bottom* of the pane, which is where the prompt, the
  spinner and a dialog's last line live.

### The two rules the cards already paid for

Both were in the old client's `app.css` for the cards, are in `web/ansi.js` now, and both matter **more** here, because a pane is
hundreds of columns of exactly the characters that break:

1. **Bold is never `font-weight`.** The bold face has no box-drawing glyphs, so `─ ╭ ╮ ╰ ╯`
   fall back to a wider font while `│` and the letters do not — 366px against 517px on one
   32-character line, measured in Chrome at 19px. SGR 1 is rendered as the **bright half of
   the palette**, which is the other thing bold has always meant on a terminal and the half
   that cannot move a glyph.
2. **One cell per cell.** `⧗` measures 1.274 advances and `⏸` 1.046 in every monospace face
   on this machine, so each non-ASCII code point goes in a box of exactly `1ch` — through
   the same `cells()` the cards use, extended with a `2ch` case for the characters tmux
   lays into two columns. In a card a stray quarter-column cost a right border; in a
   box-drawn permission dialog it is the border walking out of the box.

### Polling

**2s while the pane is on screen, 4s with `history` on, and nothing at all while the page
is hidden.** The timer is *cleared* on `visibilitychange` rather than left to skip its
turns: `if (document.hidden) return` inside the callback still wakes the radio and the JS
thread on schedule to decide it should not have, and a phone doing that every two seconds
in a pocket has already paid the cost this is about.

With the grid poll's 5s that is ~42 reads/min against `serve.json`'s 240/min, about a sixth
of the ceiling. A 269x65 pane captures to 5.9 KB with its escapes, measured, so 2s is
roughly 3 KB/s over the tunnel; `history` quadruples the payload, which is why it halves
the rate rather than keeping it.

### The message list stays

It is reachable on the same screen with one tap, and it is not a consolation prize: it
pages back over the **whole** transcript (§11.3's 20-with-load-more), which a pane cannot —
a pane is what fits on a screen plus whatever scrollback tmux kept. Two views of two
different things, not two attempts at one. What a tap on a *card* lands on is the pane,
because the question a card is tapped to answer is "what is this worker doing right now".

### What this unlocks, which is the actual point

`answer keys` has been on this screen since the phone had one, and it was close to useless:
§7 put it there for the motivating case in §1 — a worker blocked on "Allow `pnpm test`?"
since 9pm — and you could not see what you were answering. With the pane visible the dialog
is legible and the keystroke is obvious. That chain is what makes the app worth opening
from a café, so it is tested as a chain: the pane carries a real permission dialog, the
verb clears it, and the pane afterwards is different. Any one of those alone proves
nothing, because a pane that never changes and a verb that does nothing look identical.

### Playing a message aloud

**A play button on every message.** The control used to live in the composer, then on
whichever bubble you had tapped — one speaker on screen at a time, to keep the button wall
away. The owner asked for one on every message, beside the other per-message controls, so it
is there now; tap it to play, tap it again to stop. Two voices at once stays impossible:
starting one message stops the other.

**Conversation mode, in every session** — whether or not Jarvis (experimental, off by
default) is switched on: talking to a session never goes through Jarvis, only through the
Mac's transcriber and the session itself. The composer of every session — not only Jarvis's —
has the **talk** button, the same control in the same place: tap it once and the mic opens,
**3.5 seconds of quiet** ends what you said (counted from your last word; a setting, 1.5–8 s,
under **conversation mode** in settings — a pause to think does not send half a sentence),
the Mac transcribes it (whisper.cpp, through `/api/voice/hear` — `fleet-jarvis voice
--install` sets it up; Jarvis uses the same one), it is sent to *that* session as a prompt, and when the session's turn is over its
final reply is read aloud in the Mac's voice (or the device's, as below) before the mic opens
again. While the quiet runs, the band above the chat drains a bar and says how long is left;
talking again fills it, and **a tap on the band sends now**. **Talking over an answer cuts
in**: the voice stops (every chunk still to come), the mic is already listening, and what you
say goes out as a follow-up — queued behind the turn if the session is still working, never
in place of anything. A tap on the band while it speaks does the same, for a voice too soft
to trip it. The mic is open while the answer plays for that reason, and the app's own voice
only counts as yours when what the mic hears is well above what is playing, for a quarter of
a second; on a laptop's speaker it never did (test/fixtures/barge-echo.json), and a phone's
speaker, earpiece and AirPods are each their own case. A worker's turn can run for minutes with
tools in it; the band above the chat says it is on it and for how long, the narration
between tool calls is never read — only the reply the turn ends on — and it gives up after
thirty minutes (five for Jarvis). A session blocked on a permission prompt says so, out
loud, and stops. Leaving the screen stops it, as does locking the app. One implementation
serves both: the target is Jarvis or `<project>/<session>`, taken from the screen at the
tap, and the refusal says why in the target's terms (parked, gone from the grid, no
transcriber on the Mac, no microphone in this browser).

This replaced #12's read-aloud-only speaker toggle in the top bar; its stored setting
(`gf.autospeak`) is cleared on load. The per-message play button stays.

**What is spoken is not what is written**, and the gap is bigger than markdown. Fenced blocks
become "code omitted", inline code loses its backticks, links become "the link" (so do
`<url>`s and reference links, and a footnote's `[1]: url` line is not read at all), quote
marks, `***` rules, task boxes and struck-out text go, table pipes
and rule rows go (a row is read as its cells), emoji are dropped, and every line break ends a
sentence — and
identifiers are **named rather than spelled**. A synthesiser reads a 40-character sha one
character at a time: about fifty seconds, for a string nobody could write down from a speaker
anyway, wrapped in a four-word sentence.

The line is not "numbers are noise" — a filter that dropped every digit would be worse than
none. It is **address versus fact**:

| named, not spelled | kept, because it is the sentence |
|---|---|
| shas → *a commit* · UUIDs → *an id* | counts and results — `1885 passed`, `0 failed` |
| ISO timestamps → *a timestamp* | PR and issue numbers — `#1171` |
| `0x…` → *a hex id* · `\x1f` → *an escape code* | versions — `2.1.241`, `v0.147.0` |
| paths → their basename, plus `line 86` | percentages, durations, sizes — `40%`, `6s`, `5.9 KB` |

A path keeps its basename because that is usually what the sentence is about, and its line
number because that is one short word by ear and the difference between a bug *in that file*
and a bug *at that spot*. `feat/retry-backoff` and `@anthropic-ai/claude-code` survive whole:
a dotted last segment is what separates a path from something that merely contains a slash.

**A voice picker and a rate** sit in settings, and the list reports how many voices it
actually got — a picker that silently offers one entry looks broken in the same way an empty
one does. The button is a **drawn icon** rather than an emoji: one horn plus a swapped
decoration, the viewBox, the stroke width and the horn each written once so the two states
cannot drift into different weights. The `aria-label` is load-bearing rather than a nicety —
an icon contributes no text, so without it a screen reader says "button" and nothing else,
which is strictly worse than the emoji it replaced.

### The Mac's voice (Kokoro, optional)

The device's `speechSynthesis` is passable in English and poor in Spanish, and the owner writes
both in one message. When the Mac has [Kokoro](https://github.com/thewh1teagle/kokoro-onnx) —
an 82M-parameter TTS model run by onnxruntime, entirely on the Mac — `fleet-serve` speaks with
it instead, and the phone plays the audio:

1. the phone POSTs the cleaned text to `/api/speak`; the daemon splits it into sentences and
   picks **English (`af_heart`) or Spanish (`ef_dora`) per sentence**, from accents and
   function words, a fragment with no vote keeping the language before it;
2. the whole reply is one **plan**: a reply longer than one request is sent as its first chunk
   (with `total`, the reply's length) and then the rest, each naming the first chunk's `plan`
   id with `more: true`, all at the tap. Synthesis of every sentence starts at once, in order,
   in one long-lived Kokoro worker (`lib/kokoro-worker.py`) — loading the model costs more than
   a short sentence, so it is loaded once and kept for ten idle minutes. The worker gets half
   the cores, 2 to 8 (`CLAUDE_FLEET_KOKORO_THREADS` overrides), not onnxruntime's default of
   one spinning thread per core, which is slower on a busy Mac and makes it busier;
3. the phone GETs `/api/speak/<id>?plan=<plan>` for sentence 1, and the next two while each one
   plays. The first sentence is answered once playback could run to the end without catching
   up with synthesis — at once when the Mac is faster than the reply, otherwise after the one
   wait that covers the difference (at most 20 s) — so a slow Mac costs a pause before the
   first word instead of silences between sentences. Another reply, or a stop (`{stop: true,
   plan}`), drops what the old plan had left to make, and a look-ahead GET for it answers 409;
4. audio is cached on the Mac by a hash of the words and the voice
   (`~/.cache/ghostfleet/speech`, newest 500 kept) and decoded buffers on the phone, so a
   replay is instant.

It plays through Web Audio, not an `<audio>` element: the route needs the bearer token,
which a media element cannot send, and the CSP refuses the `blob:` URL it would need. iOS
lets an AudioContext run only after a tap has resumed it, so the speaker on a bubble and the
talk button unlock it inside their own tap — and nothing else does. Any audio the app starts
claims the phone's audio session, which pauses the owner's music, so an ordinary tap touches
none of it. A speaker tap sets the session to `playback`, so a phone on silent still speaks
as the device's voice does; when the voice ends (or is stopped) the context is closed and
the session goes back to `auto`, so the music can resume. Conversation mode holds
`play-and-record` for as long as it runs and releases it the same way when it stops.

**Nothing here is required.** Without Kokoro, `/api/speak` answers 503 with the reason and
the phone uses its own voice, with one toast saying why; a sentence that fails mid-reply hands
the rest of the reply to the device's voice rather than going quiet. `fleet-serve`'s log has
one line per sentence — its id, language, voice and whether it was synthesised or cached —
and never the words.

Setup on the Mac — one command, which `./install.sh` also offers (default **No**, and never
under `--yes` or without a terminal to ask at: it is ~350 MB nobody agreed to by accepting
"install missing dependencies"):

```bash
fleet-jarvis voice --kokoro --install    # set it up, or repair it; safe to re-run
fleet-jarvis voice --kokoro              # is it installed and does its Python work
```

It installs into `~/.local/share/kokoro`, outside the Documents folder, which macOS will not let
a launchd daemon read. What it does, so it can be done by hand or audited:

- **Python 3.10–3.12, pinned.** onnxruntime has no wheels for the newest Pythons (a 3.14 system
  Python has none), so the venv is made with `uv venv --python 3.12` when `uv` is installed — uv
  fetches 3.12 itself if it must — and otherwise with the newest `python3.12`/`3.11`/`3.10` on
  PATH. With none of those it says what to install (uv, or `brew install python@3.12` /
  `apt install python3.12-venv`) and stops before downloading anything. The package is
  `kokoro-onnx==0.6.1`.
- **The model files are pinned by size and SHA-256** — `kokoro-v1.0.onnx` and
  `voices-v1.0.bin` from the kokoro-onnx
  [`model-files-v1.0`](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0)
  release. Each downloads to a `.part`, resumes from it after an interruption, and is renamed into
  place only once it matches; a file that does not is discarded and never reads as installed.
  The venv is built as `venv.part` and renamed once it imports, for the same reason.
- **Idempotent.** On a working install it hashes the files, imports the packages and downloads
  nothing; a damaged piece is replaced on its own, so a truncated model does not cost a venv
  rebuild and a dead venv does not cost 350 MB.
- **It proves it speaks**: the last step synthesises one sentence through the same worker the
  daemon runs.
- **The directory must be short.** espeak-ng, which Kokoro phonemises through, cannot find its
  data more than 151 characters deep, and fails every sentence with a `phontab: No such file`
  that says nothing about length. The default is well inside that; a `CLAUDE_FLEET_KOKORO_DIR`
  (or a `$HOME`) long enough to break it is refused before the download.

Where it stands is reported in three places, each with the one command that fixes it —
*installed*, *not installed* (the phone uses its own voice) or *broken* (a damaged file, a venv
whose Python went away): `fleet-jarvis status`, `fleet-phone`, and the phone's settings sheet,
which reads `speak` from `/api/projects` (and from `/api/jarvis` while Jarvis is on).

The daemon finds it on the next request; no restart. Configuration, all optional:

| variable | default | |
|---|---|---|
| `CLAUDE_FLEET_KOKORO_DIR` | `~/.local/share/kokoro` | holds the two model files and `venv/` — and where the installer puts them |
| `CLAUDE_FLEET_KOKORO_PYTHON` | `<dir>/venv/bin/python` | the interpreter that has kokoro-onnx installed |
| `CLAUDE_FLEET_KOKORO` | on | `off` makes the phone use its own voice |
| `CLAUDE_FLEET_KOKORO_VOICE_EN` / `_ES` | `af_heart` / `ef_dora` | any Kokoro voice id |
| `CLAUDE_FLEET_SPEECH_CACHE` | `~/.cache/ghostfleet/speech` | where synthesised sentences are kept |

### The thinking indicator

> *"can we add a `...` animation while it is working?"*

Between the transcript echoing your prompt and the answer landing, this screen used to draw
nothing. The optimistic bubble covers the first few seconds and then clears itself, and from
there the wait is indistinguishable from a send that went nowhere — on the one screen whose
whole job is saying what is actually happening.

Three dots on an agent-side bubble at the end of the transcript, for exactly as long as the
card says `working`. **The status is the one the 5s poll already delivers** and the grid card
already shows: no new signal, no new endpoint, and nothing for two sources to disagree about.

It is not a message, and each of those is asserted rather than assumed: it is not built by
`turn()`, so it is never spoken and never gets a play control; it is not in `S.sess.messages`,
so it cannot become "the last thing the agent said"; and the card's preview line is computed
on the server, so it cannot leak there either. A reader parked mid-conversation stays parked
across it arriving **and** leaving — a node appearing and disappearing at the end of a
scroller is exactly the height change §7a's scroll memory exists to survive.
`prefers-reduced-motion` gets a static ellipsis rather than nothing.

### Sending a photo

A camera beside the composer. Pick a photo, and the path it lands at appears **in the box you
are about to send**, where you can see it before you send it — what reaches the agent is an
ordinary prompt that happens to name a file, through the same `fleet_send` every other
message uses.

That is the whole mechanism, and it works because of a measurement rather than a feature:
`fleet-send` pastes **text**, so a photo has to become a file on the Mac and the prompt has to
name its path — and given a path, `claude` and `codex` both read the pixels. `opencode`
depends on its model, which is why the composer says so when you aim one at an opencode
worker. [docs/attachments.md](attachments.md) is the research behind all of it.

**The original bytes go up and the Mac converts them**, which is a deliberate inversion of
the obvious design. Downscaling on the phone means `createImageBitmap`, and every measurement
behind that was taken in Chrome on macOS — while the device this exists for hands out
**HEIC**, and whether Safari decodes a HEIC blob is *still* unmeasured. Converting here with
`sips` makes that answer irrelevant instead of load-bearing. The cost is the request body:
this one route accepts 9 MB where every other accepts 1, and a photo over **6 MB** is refused
with a message that says 6 MB.

**No thumbnail, deliberately.** The CSP is `default-src 'self'`, so a `blob:` in an `<img>`
is refused and the only route is decoding to a canvas — which is the same HEIC question
again. A preview that worked for a JPEG from a laptop and silently showed nothing on the
phone the feature is for would be worse than none. The path in the composer is the
confirmation, and it is the same string the agent is given.

Everything about where the bytes land, what is refused and who deletes them is in
[docs/OPERATIONS.md](OPERATIONS.md); the short version is that filenames are generated here
and never the client's, content is sniffed rather than declared, SVG is refused by name, and
nothing ever serves the bytes back out.

## 8. Availability: the measurement that nearly sinks it

```
$ pmset -g custom
Battery Power:   sleep 1    ttyskeepawake 1
AC Power:        sleep 1    ttyskeepawake 1    womp 1
```

**The Mac is configured to sleep after one minute idle — on AC as well as battery.** The
fleet survives today only because `ttyskeepawake` holds the machine awake while tmux ttys
are active. That is incidental, not designed: quiet ttys or closed windows and the machine
sleeps, and the phone sees nothing with no explanation.

Required before any of this is useful:

```
sudo pmset -c sleep 0          # never sleep on AC
```

plus `fleet-serve` holding a `caffeinate` handle for as long as it runs (already a pattern
in this repo, and already guarded as macOS-only). `womp 1` gives Wake-on-LAN, which is
LAN-only and does not help from a café.

## 9. Push

> **Built, and this section is what it was built against.** Everything below the line was
> written as an argument for NOT doing this, and two of its premises expired: the origin is
> now a real `<name>.ts.net` with a Let's Encrypt certificate — Web Push requires exactly
> that, and a self-signed origin cannot subscribe at all — and the two events worth a buzz
> turned out to be the two the fleet already emits, so the expensive half was already
> built. What did NOT expire is the throttling paragraph, and it is the reason this sends
> **rare, high-value events and nothing else**: two kinds (a session that needs you, a
> session that has an answer), one notification per burst, and nothing at all while the
> phone is being looked at. It is still a bell, not a feed.
>
> Shape, in one paragraph. `bin/fleet-serve.mjs` watches every profile's fleet dir for the
> status transitions the hook already writes (`→ need-you`, `working → ready`), so nothing
> new is emitted anywhere — which is also how the MASTER's own turns are covered, since the
> inbox block in `hooks/fleet-event.sh` deliberately skips them. VAPID is an ES256 JWT and
> the body is RFC 8291 `aes128gcm`; both are `node:crypto`, so the zero-dependency rule
> holds. The payload is `{ v, kind, n, at, sessions?: [{ project, session, kind }] }` —
> there is no field a sentence could live in, which is Pablo's "never transcript text" made
> structural rather than reviewed. Suppression happens on the SERVER, before sending, using
> the poll it just answered: iOS may revoke a subscription whose worker takes a push and
> shows no notification, so the worker is never allowed an opinion. `fleet-serve push
> --detail anonymous` reduces the payload to a count, because his project names are client
> names and a lock screen is readable by whoever is holding the phone.
>
> **Not while he is at the Mac.** A buzz in a pocket about what is on the screen in front of
> him is noise, and the poll-based quiet cannot see it — the phone is not polling. So the
> watcher asks the Mac: keyboard or mouse input within `push.at_mac_idle` seconds (default
> 120) **and** the screen unlocked means he is at it. On macOS that is two `ioreg` reads, no
> permission needed: `HIDIdleTime` on `IOHIDSystem` (nanoseconds since the last input) and
> `IOConsoleLocked` on the registry root. They are taken only when a tick has something to
> decide, and cached for five seconds. While he is there a push is **held, not dropped**: if
> he leaves within `push.at_mac_hold` seconds (default 600) — idle past the threshold, or the
> screen locks — ONE push goes for whatever is still unseen. Unseen means the phone has not
> polled since the event and the session has not moved on (a need-you no longer blocked, or an
> answer whose session is working again, was dealt with at the Mac). Past the hold window it
> is dropped. A newer event for the same session replaces the held one. Every decision is one
> line in `serve.log`: `push: held 1 — at the Mac (idle 14s)`, `push: released 2 held — left
> the Mac (screen locked)`, `push: dropped 1 held as seen`, `push: expired 1 held after 600s
> at the Mac`. `push.at_mac_idle: 0` turns it off. A reading that cannot be taken never counts
> as "at the Mac" — an unreadable sensor fails toward a push, never toward silence.
>
> **Not while he is at ANY keyboard — a VM's too.** A Mac's HID is one keyboard, and a Linux
> host (a VM typed into over SSH) has none, so that reading alone let a VM's phone buzz about
> the fleet he was typing into. Two more readings count, and the push is held when **any** of
> them says he is there:
>
> - **tmux**, on every platform: the newest `client_activity` of a client attached to any of
>   this server's fleet sockets (and the stack's). tmux moves it on a keystroke and on attach —
>   not on pane output, a resize or a command client — so a build printing to a pane nobody is
>   at reads as nobody there. No attached client is no reading. The phone's own web terminal is
>   a tmux client too and is left out, by its pid.
> - **the paired host** ([several machines, one app](#several-machines-one-app-fleet-serve-pair)):
>   each host asks every peer `GET /api/presence`, which answers exactly `{"idle": <seconds>,
>   "locked": <bool>}` from that host's OWN HID and tmux readings — nothing else, and never its
>   own peers' answers, so two hosts cannot answer each other in a circle. It is a pairing read
>   on purpose (`PAIR_READS`), signed like every other one, asked with a 1.5s timeout and cached
>   for five seconds. A peer that does not answer is a reading that could not be taken: it
>   holds nothing.
>
> The threshold and the hold window are the asking host's own, under the same keys as before —
> `push.at_mac_idle` and `push.at_mac_hold` mean "at this keyboard" on a host with no Mac in it
> too, so a `serve.json` that already sets them keeps working unchanged. An owner who types
> into a VM's fleet from a Mac and wants the phone to wait until he has been away for a quarter
> of an hour sets `"at_mac_idle": 900` on both. The log names whichever reading held it:
> `push: held 1 — at the keyboard (tmux, idle 12s)`, `push: held 1 — at the keyboard (peer vm,
> idle 40s)`, and a release lists every reading it saw — `left the keyboard (tmux, idle 950s ·
> peer vm, idle 1210s)`. The Mac's own HID keeps the words it always had (`at the Mac (idle
> 14s)`). `fleet-serve push` prints which readings this host takes and what each says now.
>
> **Workers only on a device that asked for them.** Each device has Settings → Notifications →
> *Notify me about workers too*, off unless turned on, kept as `workers: true` on its
> subscription record through the same `POST /api/push/subscribe`. A record with no field is
> off, so the devices that subscribed before the switch existed went quiet about workers when it
> landed, on purpose. With it off, a device still hears every master, a master's `undelivered`
> wake, the ghosts, secrets, logins and account notices; a worker's answer and need-you are left out
> of its list, and so are a sub-lead's (a worker with workers of its own) and the wakes that could
> not reach it. A worker's permission dialog goes to its lead first, below.
> The list is made per device in `pushTick` (`deviceSends`), before anything is sent, and the
> burst window is per device too: a device whose list was empty has spent none of its window, so
> a lead answering a moment after a worker finished still reaches the device that said no to
> workers. `fleet-serve push` shows each subscription's setting.
>
> **A permission dialog is never lost.** A worker stopped on
> "Do you want to proceed?" waits for a person: no lead may approve another session's tool
> call (`bin/fleet-answer`). So the daemon reads the pane of every `need-you` session with the
> one detector (`lib/permission-dialog.mjs`), keeps the tool calls (never an MCP sign-in, a
> question picker or a limit notice: `lib/permission-asks.mjs`), and sends ONE push per dialog,
> kind `permission`, keyed by its fingerprint — the same dialog on the next scan is none, a new
> one on the same session is news. A master's and a ghost's go to every device, and so does a
> worker's to a device with workers on. **With workers off, a worker's or sub-lead's is its lead's
> first**: it is not sent when the lead was woken for that very dialog, because the lead tells the
> owner if it is theirs to answer, and it is sent in every other case. The hook that wakes the lead
> writes down what came of it (`<sock>.<worker>.needyou.wake`: `landed` or `none`, and the ask), and
> the daemon reads that instead of repeating the rule. `none` (the push to the lead is off, or it is
> not running: [When the lead is woken](OPERATIONS.md#when-the-lead-is-woken-and-when-it-waits)) sends
> at once. A wake that failed, or is still waiting behind a half-typed message, sends after
> `push.lead_grace` seconds (30). Either way the dialog is in the list below. The payload names the session and the tool as an enum word
> (`command`, `edit`, `fetch`, `mcp`, `tool`), never the command: that is in the dialog the tap
> opens, `GET /api/asks` on the first page (`web/ui/asks.jsx`). The page shows one line at the foot
> of the sea; the line, or the push, opens the app's own dialog (a modal on a desk, a bottom sheet
> on a phone), which draws each dialog with the chat's own card: the command alone in its box, and above it, in plain words, why it is asked (the prompt's `parts`, which `lib/permission-dialog.mjs` reads apart; a line it cannot place stays on the card).
> Somebody in Ghosts who has projects gets the same dialog over their ghosts, with no line ([Which app opens](ghosts.md#which-app-opens)).
> Approve and Deny are `fleet_answer` with the dialog's fingerprint, so a tap
> whose dialog was answered at the desk or replaced since is refused (409, nothing typed) and
> the card is read again. The list is not a pairing read and a session's tools cannot reach it:
> `fleet_answer` does not cross a pairing, and an agent has no business holding the list of what
> it may not approve.
>
> Native Claude Code push (below) is still worth having and is not replaced by this: it
> fires on the permission prompts inside ONE session, and this says which of thirty
> sessions to open.

iOS Web Push works for home-screen-installed PWAs (16.4+), but it is throttled, the
service worker is killed aggressively, and there is no background fetch while closed. For
"a worker finished," polling on open is fine. For "a worker is blocked on you," it is not.

**Mitigation, using something already shipped:** Claude Code has native mobile push —
`/config` → *Push when actions required* — which fires on permission prompts and
questions. Enabling Remote Control on **masters only** delivers the urgent alert natively
from the Claude app while the PWA remains the map.

This is deliberately not "use Remote Control as the UI," which was considered and
rejected: Remote Control addresses one session at a time by name and has no notion of a
fleet, a grid, or a hierarchy — the things this document exists to put on a phone. It is
being used here as a bell, not as a screen.

Worth noting the addressing already lines up: since #35 every fleet session is named
`<project>/<session>`, which is exactly the name Remote Control connects by, so a session
card can deep-link into the Claude app for the conversation surface without ghostfleet
building a chat client.

### To a native app, through Apple

A phone can hold a native app as well as, or instead of, the installed web app. `fleet-serve`
sends to it through Apple's push service (APNs) **directly**: HTTP/2 from `node:http2`, an ES256
token signed with `node:crypto`, the owner's own key, and no server in between (`lib/apns.mjs`).
How to set it up is in
[Pushing to a native app](OPERATIONS.md#pushing-to-a-native-app).

**Nothing about when or whether changes.** The app's device is one more record in the client's list
of subscriptions, so everything above decides for it too: the desk, the hold, the burst window, the
workers switch, permission dialogs, `fleet-serve revoke`. `lib/apns.mjs` only delivers.

**What Apple can read.** A Web Push body is encrypted for the phone; an APNs alert is not. So an
alert says what kind of thing happened and nothing about where: "A session needs you", never a
project, a session or a question. `fleet-serve push apns --details on` gives it the words the web
app shows, which name the project and the session. `push --detail anonymous` still wins over it. In
either case the payload carries one random id for the tap.

**The phone chooses the language.** With the details off, each line goes as the plain English sentence
and as a key for the app's own translations, and the key is that sentence:

```json
{"title": "2 sessions need you", "title-loc-key": "%@ sessions need you", "title-loc-args": ["2"],
 "body": "Open the app to see it", "loc-key": "Open the app to see it"}
```

An app without a line for a key shows the English. `LINES` in `lib/apns.mjs` is all of them. It is the
phone's language that counts, not one chosen inside the app. With the details on the words are English,
as they are in the web app's worker.

**One device with both kinds is told once, by the app**, when both subscribed from the same tailnet
address: a tailnet gives each device its own, and that is the only evidence there is. The app's
workers switch then counts for that phone. The browser is told instead when the app certainly was
not: Apple refused, could not be reached, or is being left alone after an error. **It cannot be
known in the other cases, and such a phone is told twice**: a subscription made over `localhost`, a
proxy or the relay, and a browser that subscribed before this was recorded, until its notifications
are turned off and on once. A passkey is not used as evidence, because it syncs to the owner's
other devices, and leaving one of those out would be silence. Two devices behind one tailnet subnet
router share an address and are taken for one.

**What each answer from Apple does:**

| Apple's answer | What happens |
|---|---|
| 200 | Sent. One line in the log, with the id Apple knows the push by |
| 410, or 400 `BadDeviceToken` | That device is removed and nothing else |
| 403 `ExpiredProviderToken` | A new token is made and the push tried once more, at most once in 20 minutes |
| Any other 403, and other answers about the key | Said once in the log, and by `fleet-serve push` each time it is run. Tried again after 15 minutes, or at once when the settings or the key file change |
| 429, 5xx | That device is left alone for a minute, doubling up to 15 |
| No connection, or a request Apple says it did not take | Tried once more, with the same push id |
| The request went out and nothing came back | It may have arrived, so it is **not** sent again, to the app or to the browser |

All alerts share one collapse id, so a new one takes the place of the last, but for a ghost's
requests, below. The token is
reused for 45 minutes, on one connection, which is checked before use when it has been idle for a
minute: a laptop sleeps.

**A ghost's request is an alert of its own**, on the app only: an act it was stopped at, or a question
it asked (`lib/ghost-alerts.mjs`). The alert can have the buttons that answer it, so it must not
share its place with another, and its own random id is its collapse id. The browser is sent what it
always was.

- **Three at most, all machines counted together.** A request keeps its place while it waits, and for
  ten minutes after it rang even when it is answered or taken back. The rest share the grouped alert.
  That one rings when a request joins it, at most once in ten minutes; a request that joins in
  between is shown without a sound, and rings when the ten minutes are up if it still waits and the
  app has not been opened since.
- **Ghosts of a paired machine too.** The app holds one computer at a time, and the ghost may run on
  the other. The push watch already asks each paired machine for its sign-ins (`/api/logins`), and the
  answer now has its ghosts' open requests: an id, the ghost's name, which of the two kinds, and when.
  Never what is asked. A machine that keeps its ghosts from paired machines leaves the field out, and so
  does one with nothing open. One that does not answer has said nothing: its requests stay open,
  and none rings again when it is back. Both machines need this version.
- **The first look at a machine is a baseline.** What had waited there for more than ten minutes is
  not news. A request is written down when its alert goes out, so a restart does not ring again.
- **The desk and the quiet window hold these as they hold everything.** Only the burst window does
  not count for them. The turn that asked ends too, and its end is not sent as an answer as well.
- **One that Apple certainly did not take** is tried again as itself, after a minute and then ever more
  slowly, every ten minutes at the slowest, while it still waits.
- **An alert answered somewhere else stays on the lock screen** until the app takes it away. A button
  pressed on it is refused with 409.
- A phone subscribed on two paired machines is told once when they can tell it is one phone:
  [below](#for-the-sessions-of-a-paired-machine).

**What the app does.** Behind the same sign-in as every other route:

- `POST /api/push/subscribe` with `{"kind": "apns", "token": "<device token in hex>"}`, at every
  launch, and only while the person allows notifications. The bundle id and the environment are the
  server's; one in the request is not read. `"workers": true` or `false` is the switch above, and
  leaving it out keeps what the device had. The answer is 201 with `id` and `workers`, 400 for a
  token that is not one, 409 when this server is not set up.
- `POST /api/push/unsubscribe` with the same `kind` and `token` when the person turns
  notifications off, in the app or in the phone's own settings. Apple answers 200 for an app whose
  notifications are off, so nothing here can tell, and a browser on that phone would stay quiet.
- `GET /api/push/key` has `apns.ready`, whether this server can send to an app, and `apns.devices`,
  one `{id, workers}` for each. A device finds its own by `id`: the first 16 characters of the
  base64url SHA-256 of `apns:` followed by its token in lower case.
- A tapped alert carries `id` beside `aps`. `GET /api/push/open?id=<id>` answers `open`:
  `session` (with `project` and `session`), `waiting`, `asks`, `jarvis`, or `home` for the app as it
  was. Only the client it was sent to is answered, for seven days. A 404 opens the app as it was.
- A ghost's request has `aps.category`: `n1` for a held act, `n2` for a question. `open` is then
  `hold` or `ask`, with `ghost` (its slug), `id` (the request's) and, when the ghost runs on a paired
  machine, `host` (that machine's key). An answered request gets the same answer: the app reads the
  request and says that it is answered. The grouped alert has no category and opens `home`.

The server's environment has to match the build's: one run from Xcode has a `sandbox` device token,
one from TestFlight or the App Store a `production` one. A mismatch reads as `BadDeviceToken`, so the
device is removed.

### For the sessions of a paired machine

A phone is subscribed on one machine, and sessions run on both. The machine with the subscription rings
for the other's too, on the app and in the browser (`lib/paired-push.mjs`). Both need this version. Paired
with an older one, a machine says and hears what it did before: nothing new, and no error on either side.

**State crosses, not events.** The push watch already asks each paired machine for its sign-ins. To that
reader alone, `/api/logins` now also answers with:

- `push.sessions`: project, session name, status word, whether it is a ghost, and for one that needs him how many
  seconds ago that began;
- `push.leads`: for each lead, one digest for each item that waits on the owner, and how long each has;
- `push.asks`: for each permission dialog, where it is, a digest, and whether its lead was told;
- `push.told`: for each ghost whose morning summary of what it learned was told in the last ten minutes, which
  ghost and a digest. It rings once, as that ghost's answer;
- `rings`: the devices that machine rings itself, below.

A digest says "the same one as before" and nothing else. No text, command or tool name crosses. The machine
with the subscription runs the rules of this section over those rows as over its own, so the desk, the quiet
window, the burst, the workers' switch and "already answered" count for them too. Its first look at a machine
is a baseline. A machine that does not answer has said nothing: its last state is kept, and nothing rings
again when it is back, which this machine notices within ten seconds. What began to wait there meanwhile
rings then: [below](#what-began-while-nobody-looked).

**Not read is not nothing.** When that machine cannot read its own sessions, its dialogs or its ghosts just
now, the answer says so in `unread`, one word for each and never whose or why, and the other machine keeps
what it knew of that half. It reads the same whether or not anything there is private. The dialogs have 1.5
seconds of the 5 the whole answer has, so slow panes never cost it the sign-ins. A file that stays unreadable
keeps that half silent for five minutes and no longer.

**What it costs the machine that is asked**, every three seconds: its status files are read again, and no
process is started while nothing waits. The pane of a session that waits is read when its record changes, for a
minute after, and then every five minutes.

- **A project kept from paired machines** sends neither its name nor a count, and a machine that keeps all
  of them reads like one where nothing runs. Ghosts cross only where they are shared.
- With the details on, the alert says "toolbox on vm", and a tap opens that session on that machine.
- **A permission dialog there rings as "needs you"**, not as one to approve: it cannot be answered over a
  pairing, so its own machine is where it is approved.
- **Read on its own machine only:** a ghost that crashed, a ghost that lost its sign-in, and a wake that
  never reached a lead. A phone that should ring for those is subscribed on that machine.
- What comes in is checked field by field, and a row that is not exactly one is dropped. The lists end at
  500 sessions, 100 leads with 100 items each, 100 dialogs, 100 summaries and 40 devices.

**A phone subscribed on both machines is told once**, by the machine it happened on. Each names in `rings`
the devices it would really send to, and the other leaves those out for that machine's events. When in
doubt, the phone rings twice; it is never left out:

- **What makes two subscriptions one phone** is the app's own token or, when one of them is a browser, the
  tailnet address both came from. A browser has another endpoint on each machine, so with no address (the
  page opened through a relay, or on the computer itself) nothing can tell, and both ring. Neither the
  token nor the address crosses, only a digest of each.
- **It goes by kind of event.** With the workers' switch off there and on here, that machine would not send
  a worker's end, so this one does.
- **A device is left out of the list** when that machine has no key or a refused one, while Apple asks it to
  wait, and after any send that did not surely arrive.
- **What was left to the other machine is looked at again for two minutes.** If the phone is off its list by
  then, the event is sent from here, and one from just before may be named in it again. A machine that goes
  silent keeps its word for those two minutes; if it is still silent then, the event is sent from here.
- **A third machine** paired with both does not know which of them rings, so both do. The three alerts a
  ghost may have side by side are counted by each machine for itself.

### What began while nobody looked

`fleet-serve` stops: an update, a reboot, a night with the machine off. A paired machine goes away, or the
laptop sleeps. **A wait is news when it began after this machine last looked**, however long that was
(`lib/push-state.mjs`). So an install rings for the session that stopped on a question in between, once,
and for none he was told about.

**What it knew is kept in one file**, `serve-push-state.json` (0600, beside `serve.json`): the last status of
each session, digests and ids of what already rang (a lead's items, permission dialogs, sign-ins, secrets, a
ghost's requests, what a ghost learned), what the desk is holding, and when each machine was last read. Names,
status words, ids and times: never a text, a question or a command, and a device by its digest. It is written
when any of that changes, and once a minute, always after the push it is about was sent or held: a stop in
between rings once more and never leaves him without. With no device subscribed there is no file.

| After a gap | |
|---|---|
| A status that changed | Rings as it would have |
| A session, or a lead's first item, that was not there | Rings when its record is not older than the last look |
| A session that waited then too | Rings when its record is of a later wait |
| Held at the desk before | Still held, and rings when he leaves if it still waits. The gap does not count in its ten minutes |
| An answer, what a ghost learned, or an account that was switched | Rings after a short gap. After more than ten minutes only what still waits does |

- **All of it is one push**, "10 sessions need you", as whatever one look finds is.
- **Nothing drops it.** A phone that polls is quiet about what happens in front of it, but nothing says that what
  began while nobody looked was on the list it read. The burst window delays it. When the push reached nobody,
  because a machine that has just started is not on the network yet, it is tried every half minute for ten minutes.
- **A paired machine says how many seconds ago**, not when, so the two clocks need not agree. One with an older
  version does not say it, and what is new there at first sight is a baseline.
- **A reminder is no new wait.** A minute into a dialog Claude reminds, and that writes the session's record again.
  The mod's own note in it says when the dialog came up, and that is the time that counts. A session without the
  mod has only the time of its record.
- **A session first seen with its turn over does not ring.** Claude's reminder that it is idle writes that record
  again, so its date does not say when it answered.
- **A file that is torn, from another version or not readable** is said once in `serve.log`, and is a first look:
  the sessions, items and dialogs that wait are a baseline. What never had one (a sign-in, a secret, a ghost that
  crashed) rings once, as at the first start with this version. It never keeps `fleet-serve` from starting.

## 10. What this does not do

- **No redesign of the grid.** The phone renders the existing cards, glyphs and status
  vocabulary. Two divergent layouts would have to be kept in step forever.
- **No stack view** (§6).
- **~~No chat client.~~ Superseded by §7a's correction 2**, at the request of the person
  using it. The transcript view is a chat now — bubbles, oldest-first, a composer — and it
  is the default. What that bullet was *protecting* still holds, and holds exactly where it
  did: **the pane is not a chat.** It is a *capture of a terminal*; nothing in it is
  composed here, which is why it cannot drift from what the desk sees. A conversation you
  can read is a rendering of `/api/session`; a conversation you can *unblock* is the pane,
  and the two are one tap apart with a banner between them.
- **No routing — but the address names the place.** The back gesture works by pushing
  history entries that carry a depth, never a route, and popstate goes by that depth: no
  URL is read on the way back, so a stale entry cannot send it anywhere. (*"can we not have
  urls? if I go back it takes me to the last page I was, not back."*) What changed later is
  the other half. The place you are on is restored from one stored state, which is the
  origin's and not the tab's, so two desk tabs overwrote each other and nothing could be
  linked to — *"we should start using url parameters for reload survival"*. So the address
  now names the place (`web/place.js`): `?screen=session&tab=work&p=acme-api&s=api-fix`,
  `?screen=reviews`, `?screen=review&host=vm&profile=work&run=…`. It is written as you move
  (pushed only where an entry was already pushed, replaced for everything else) and read
  ONCE, at boot, through the same clamps the stored state goes through — a link naming a
  session that has gone lands where a stored one would. A link lands after the unlock,
  never instead of it. The installed app opens `start_url`, which names no place, so it
  restores from the stored state exactly as before.
- **No terminal emulation.** `capture-pane` hands over a grid tmux has already laid out, so
  the client renders SGR attributes and drops everything else — cursor movement, scroll
  regions, wrapping. Re-deriving any of it would be a second answer to "what does this pane
  look like", competing with the one that has the scars.
- **No second status implementation.** Everything comes from `fleet-grid.mjs` (§3).

## 11. Decisions

**Settled:**

1. **Transport: Tailscale** (§5). It fails closed, and this endpoint is RCE. Funnel stays
   off — that is the single setting that would undo §5, and it should be asserted, not
   remembered.
2. **Full parity, not a read-only phase** (§7). An app that can see a blocked worker but
   not unblock it describes the problem instead of solving it. The guardrails move to
   identity, confirmation and audit rather than reduced capability.

**Still open:**

3. **Content is served unredacted.** A secret-pattern filter was proposed and dropped.
   Transcripts do hold live-shaped credentials — measured across this machine's transcripts:
   16 `sk_live_`, 139 `sk_test_`, 194 JWTs, 2 AWS key IDs, 51 `CLERK_SECRET`, 4213
   `DATABASE_URL`, in a corpus whose largest single file is 46 MB. But under this
   transport there is no adversary it defends against. The public internet cannot route
   here; a thief past Face ID has the password manager too; and anyone who compromises the
   tailnet has **full parity, which is RCE** — beside that, transcript text is the least
   valuable thing they take. The filter's cost is real and immediate by contrast: masking
   `sk_live_…` corrupts any session that is legitimately *about* key handling.

   **Pagination stays, for performance rather than secrecy.** Shipping 46 MB down a
   WireGuard tunnel on cellular is slow and expensive. Serve a bounded tail — 20 messages,
   matching `fleet-read` — with an explicit "load more". That is pagination, which every
   app has, and it should not be described as a security control.

   **The pane (§7a) is served the same way, and the reasoning transfers exactly.** It is a
   READ behind the same session token — no new auth path — and it is unredacted, because
   the adversary a filter would defend against does not exist under this transport and
   because masking `sk_live_…` in a *pane* would corrupt the display of the very session
   that is working on key handling. Its `scrollback` parameter is a transport bound of the
   same kind as the 20: `0` is exactly what an attach shows, and more rows cost more bytes.
   If anything, the pane makes the §11.4 premise more visible rather than less — it is
   literally somebody's screen — which is a reason to keep that premise stated, not a
   reason to reopen this.

4. **Multi-user?** Assumed single-user throughout, and §3's reasoning **depends on it**:
   "my phone, my sessions" is what makes unredacted content correct. A second person on
   the tailnet, an org-managed tailnet, or a shared node all reopen §3 and change the auth
   model from "a token" to identities and per-project authorization.

## 12. Open risks

- **Parity means the phone can delete work.** `stop --reclaim` removes a worktree, and
  `fleet-clean`'s gates are about whether removal is *safe*, not whether it was
  *intended*. The passkey and the reproduced confirmation (§7) are what stand between a
  pocket and a deleted checkout, so they are load-bearing, not decoration.
- **Tailnet Lock can lock *you* out.** Ten disablement secrets, issued once. Lose them and
  the signing nodes and the tailnet is unrecoverable. This is the only risk here that is
  permanent, and it is created at setup — so the secrets go somewhere that survives losing
  both devices, before the feature is switched on, not after.
- **Decision 3 rests on decision 4.** Serving unredacted transcripts is correct *because*
  the tailnet is one person's. That premise is stated (§11.4) precisely so that adding a
  second person is recognised as reopening it rather than as an admin chore.
- **A phone is lost more often than a laptop.** Revocation has to be one action and it has
  to be testable; "the token is in the PWA" is only safe if killing it is trivial. The
  passkey (§5) is what stands between a lost-but-unlocked phone and the fleet.
- **The audit log is only useful if something reads it.** An unread log is a compliance
  gesture. It should surface in the grid — a `fleet-inbox` row when a mobile action fires
  is the natural place, and costs almost nothing.
- **The pane's width is a standing invitation to break the desk.** 269 columns on a 40-column
  phone will keep looking like a bug, and the two obvious fixes — attach, or capture at
  phone width — are both writes to the fleet that crop the desktop's session and can blind
  the status detectors that read it (§7a). The mitigation is that the endpoint has no verb
  that could do either and the suite asserts all three of *no attach*, *no resize*, and *no
  client ever attached*. If someone reaches for it anyway, they will have to delete a test
  that says why.
