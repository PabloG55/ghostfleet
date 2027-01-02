# Operations: the special cases

Split out of the README, which had grown to the point where the three reference sections
were 78% of it. This is one of them, unchanged apart from its links — plus two sections
that used to sit among the keybindings and are operational rather than keys: where a
worktree goes, and updating Claude Code under a live fleet.

Everything below is real, but you'll reach for it far less often than what's above — multi-account
setups, migrating an existing scattered workflow, notification tuning, and the mechanics behind a
couple of conveniences.

Several sections here (the request ledger, the context ceiling, lead wakes and the send
queue) were changed by the November 2026 flow audit. For what it found, what each PR fixed
and what is still owed, see [FLOW-AUDIT-2026-11.md](FLOW-AUDIT-2026-11.md).

## Secrets: ask in a modal, use by name

`fleet-secret` works identically for Claude, Codex and any other fleet agent. It does
not depend on Ghosts mode. It runs locally through the owner's existing
fleet-serve and authenticated phone/desktop screens, in every profile, `~/.claude`
included, unless the owner turned keys off for that profile from their own terminal
(`fleet-secret keys off`, see [Keys, per profile](ghosts/browser.md#6-sign-ins)). `CLAUDE_FLEET_DIR` (or
`CLAUDE_CONFIG_DIR/fleet`) selects the profile; without either, the default is
`~/.claude-personal/fleet`. Install the new command with `./install.sh` after review,
then restart fleet-serve so it loads the new API.

```bash
fleet-secret request ACME_API_KEY "Access acme-api"
fleet-secret wait ACME_API_KEY --timeout 90
fleet-secret cancel ACME_API_KEY
fleet-secret run ACME_API_KEY -- billing-svc
fleet-secret run ACME_API_KEY,BILLING_PASSWORD -- billing-svc
fleet-secret list
fleet-secret forget ACME_API_KEY
```

Names must match `[A-Z][A-Z0-9_]{1,63}`. A request lives independently for one hour;
`request --ttl seconds` can shorten that lifetime, with a maximum of 3600 seconds.
Both `request` and `wait` wait at most 90 seconds by default; `--timeout seconds`
changes only that invocation's wait budget (positive, up to 3600 seconds). When it
is still pending, the command prints `pending NAME: the owner has not answered yet;
run fleet-secret wait NAME to keep waiting` and exits 5. A second request for a pending
name joins the original ask, with its original requester and expiration.

Killing a waiter, including an agent tool's SIGTERM or SIGKILL, leaves the ask and
the owner's modal intact. `wait NAME` returns its later outcome. Only `cancel NAME`
withdraws a pending ask on the session's behalf; the owner can also Decline. Outcomes
are `saved NAME` (exit 0), `declined` (3), request `timeout` (4), still pending (5), and
`cancelled` (6). `cancel` itself exits 0 after withdrawing the ask. Invalid input,
missing requests/names or storage errors exit 2. `run` preserves the command's exit code.

Tool limits apply to each waiter, not the request. Claude Code's default Bash timeout
is two minutes. Codex's one-shot shell defaults to a 10-second execution timeout;
the resumable `exec_command` interface instead defaults to a 10-second **yield** and
can return a live session id. For a short one-shot tool, use `--timeout 5` and repeat
`wait NAME --timeout 5`, or give the tool enough runtime for a longer wait. Neither a
short tool deadline nor a closed agent turn withdraws the owner's request.

On any open shared screen, the request opens as a desktop modal or phone bottom
sheet. It names the asking session, the secret, and the reason, with a masked
input, Show/Hide, Save and Decline. Closing the modal declines. The owner types the
value into that input, never into chat. Save goes directly to fleet-serve's
authenticated API; the waiting CLI receives only the outcome. Pending requests
are polled every five seconds. The existing push channel sends a generic
needs-you notification when subscribed devices are away, subject to its existing
screen-read quiet window and debounce settings. Secret requests bypass keyboard-presence
holds so the notification can arrive before the waiting command times out. Push contains neither the value
nor the reason. Requests time out even if fleet-serve is unavailable.

The owner's phone can connect to a relay host, such as a paired VM, and answer a
request originating on the Mac. Its shared sheet labels the source host. Exactly
`GET /api/secrets`, `POST /api/secrets/answer`, and `POST /api/secrets/forget` cross the
signed pair link, on behalf of the phone's authenticated session. The source host
returns metadata only and stores the answer in its own profile. The relay forwards
the value in memory; it never stores it, writes an audit/inbox row for it, or includes
it in push. Replies are restricted to outcome/name metadata. A paired request cannot
forward again, select a profile, request a value, create/cancel an ask or run a command.
The relay's push watcher also reads source-host metadata on behalf of a subscribed
client so a pending Mac request can notify a phone subscribed on the VM.

Examples of the shared [desktop modal](secrets/1280-secret-request.png) and
[phone sheet](secrets/390-secret-request.png), captured through an isolated paired relay.

All sessions in the same fleet profile can use a saved name. The socket and session
identify the requester even when two fleets have sessions with the same name. `run` injects its
value as an environment variable of that name, without a shell expansion or a
`get` operation. Every exact byte occurrence in stdout and stderr is replaced
with `[secret:NAME]`, including occurrences split across output chunks. Longer
overlapping values match first. Filtering can delay the last few bytes of output
until more output or command exit. `list` and Settings show names, the asking
session, and the save time; Settings can delete a name. Re-saving a name replaces
its value and records the latest requesting session. Deletion does not change the
environment of commands already running.

Values are encrypted with AES-256-GCM in `secrets.enc`, atomically written with
mode 0600 in the fleet directory. On macOS the 256-bit key is held in one generic
Keychain item per profile (`ghostfleet.secrets.v1`, with the canonical fleet path's
SHA-256 as account). Only that item is queried; it is created on first save and
never printed. Linux uses a mode 0600 `secrets.key` file in the same directory,
behind the platform guard. Pending metadata is mode 0600 under `secret-requests/`;
it contains names, reasons, sessions, deadlines and outcomes, never values. Finished
outcomes remain available to a later waiter; metadata older than a day is pruned on a new
request. Store mutations use `secrets.lock` and fail closed if another writer
holds it. After an interrupted writer, remove that directory only after confirming
the writer stopped. Back up both store and key; neither alone recovers the values.

This keeps secrets out of transcripts, logs, inbox rows, `know.jsonl`, push payloads
and the model's context **by accident**. It does **not** stop a session from
deliberately transforming a value (base64, splitting it) and printing it. It is
not a sandbox against agents or other processes running as the owner. A command
can also write files or send network traffic; those are outside the output
filter. The owner and every session in the profile must be trusted with these
credentials. The Keychain protects the key at rest; the Linux file fallback
does not protect against somebody who can read both files. Values exist in
browser/server/child process memory during use, and the existing authenticated
transport must stay protected. There is no API or CLI route that returns a value,
and the signed relay never uses the argument-recording verb audit path. The relay is
a trusted process: values pass through its memory and authenticated transport during
Save, though they are never persisted there. Secret material never belongs in a URL, request reason or command
argument. Deleting a name does not erase old backups or revoke the credential at
its provider.

For isolated tests, `GHOSTFLEET_SECRET_FILE_KEY=1` forces the file-key fallback on
macOS too. `GHOSTFLEET_SECRET_KEYCHAIN=/absolute/path/to/test.keychain-db` directs
every Keychain read/create operation to that explicit keychain, including the stdin
`add-generic-password` command. The macOS regression creates, unlocks, uses and deletes
its own throwaway keychain; Linux skips that row. Tests use throwaway homes and fleet
directories and never access login credentials or login Keychain items.

## Already running Claude by hand? Adopt it

If you already work the scattered way — a Claude session per terminal tab or zellij
pane, spread across a repo and its worktrees — you don't have to start over.
`fleet-adopt` finds those conversations, registers the project, and reopens each one as
a card on that project's fleet, with a single master over them.

```bash
fleet-adopt ~/acme                 # DRY RUN: shows what it would adopt
fleet-adopt ~/acme --go --start    # adopt them + start the master
```

```
fleet-adopt · /Users/you/acme · profile work · fleet cf-acme · DRY RUN
  175944ef   ~/acme/api              Want me to pull that request row + audit…
  0621074a   ~/acme/acme-1           I killed the stale processes and relaunc…
  6fff3551   ~/acme/acme-2           Confirmed — that commit belongs to a sep…
  8 conversation(s) -> cards on cf-acme, one master over them
```

Options: `--days N` how far back to look (default 30), `--per-dir N` conversations per
checkout (default 1 = the newest), `--profile P`, `--start`, `--go`.

It **reopens** conversations — a running process can't be moved between terminals. You
don't have to go closing panes yourself, though: adopt detects which conversations are
open right now (a live Claude carries its conversation id in its own argv) and handles
them rather than silently duplicating:

- **default** — those rows are skipped, naming the pid holding each one
- `--takeover` — quits that Claude for you (the same as typing `/exit`), then adopts it
- `--force` — adopt anyway, accepting two live copies (rarely what you want)

```bash
fleet-adopt ~/acme --go --takeover --start   # adopt everything, closing panes for me
```

To register a project without adopting anything (the CLI form of "+ add project", and
what a lead session uses via the `fleet_project_add` tool):

```bash
fleet-project add ~/code/newapp --start   # register it and boot its master
fleet-project list
```

## Cycling sessions with Shift-arrows

`Shift-→` / `Shift-←` step along the project's ring — **master first, then the workers in the
same order the grid numbers them**, wrapping at both ends:

```
master  ⇄  worker 1  ⇄  worker 2  ⇄  …  ⇄  back to master
```

That's the *card* order, so reordering with `⇧hjkl` in the grid moves the ring with it.

It's instant: both sessions live on the same tmux server, so the client just switches and nothing
redraws — no detach, no grid, the control plane never wakes up. (`Ctrl-f`'s jump chord still has
to go the long way round, because it crosses *projects*, and those are separate tmux servers a
client can't switch between.) Backing out with `` ` `` respects where you actually **ended up**,
not where you started: cycle master → worker and `` ` `` drops you at the grid, not at Projects.

**Shift** rather than Ctrl on purpose: every no-prefix binding is stolen from the app, so the only
question is what you can afford to lose. `Ctrl-←/→` is word-jump in Claude's input and you'd miss
it; `Shift-←/→` does nothing in a Claude session, tmux only spends it in the prefix table, and
zellij's arrow bindings are all `Alt-`. `Ctrl-a ←` / `Ctrl-a →` work too, prefixed.

## Scheduling a message

`s` on a grid card — or on a **project** card, which targets that project's `master`: type a time
and it sends a message into that session then — great for resuming when your usage limit resets.
Examples: `3:50am`, `15:30`, `+2h`. Message defaults to `continue`; customize with
`<time> | <message>`. A scheduled card shows `@3:50a`. Under the hood a detached waiter runs
`tmux send-keys` at that time, holding the machine awake for the wait.

A session that is asking something at that time is left alone: the message ends with an Enter, and there an
Enter is an answer. The message waits until you have answered, on every agent, and then goes in. Its lead's
inbox says so once, and the card goes on showing it. `s` with an empty time cancels it, and a new time
replaces it. The same words scheduled again meanwhile wait only once.

One question is not waited for: Claude Code's own menu at a usage limit ("What do you want to do?", with "Stop
and wait for limit to reset"). It opens when the reset is more than a day away, or when Claude's own automatic
continue is off, and it stays up past the reset. The message closes it with Escape, which decides nothing, and
goes in. It never picks an answer there, since the others change your plan or start to spend.

*Caveat:* fires only if the machine is awake then — for a closed-lid guarantee also run
`sudo pmset schedule wake "MM/dd/yy HH:mm:ss"`.

## Staying awake

Running `ghostfleet` holds an *idle sleep off* assertion for as long as the control plane is up
(`caffeinate -i -s` on macOS, `systemd-inhibit` on Linux — see `bin/fleet-awake`). A sleeping box
freezes every worker mid-turn and eats scheduled sends, and leaves nothing behind to say why.

By default the **screen still goes dark** on its own timer (macOS `displaysleep`, 5 min on
battery) while the machine stays fully awake. That is indistinguishable from a slept machine at a
glance, so a working fleet can read as a broken one — check it, don't guess:

```bash
fleet-awake --status
# holding sleep for pid 27809 (bash) — inhibitor pid 27817
# kernel: PreventUserIdleSystemSleep=1 PreventUserIdleDisplaySleep=0
```

Keeping the **screen** on is a separate switch, because idle-sleep and display-sleep are
different assertions — and on battery the display dies at 5 minutes, which is what locks
you out. Persist it once:

```bash
echo display > ~/.config/ghostfleet/awake     # display | on | off
```

### The two platforms do not assert the same thing

The same word in that file buys you different things on each OS, and until this was
written down `on` quietly meant *"system awake, screen may sleep"* on macOS and *"system
awake **and** screen pinned"* on Linux — because `idle`, which is what logind blanks the
screen on, was in the Linux default. It is now in `display`, where it belongs:

| `awake` | macOS (`caffeinate`) | Linux (`systemd-inhibit --what=`) |
|---|---|---|
| `on` | `-i -s` — system stays up, screen blanks on its own timer | `sleep` — same |
| `display` | `-d -i -s` — system up **and** screen pinned | `idle:sleep:handle-lid-switch` — same, **and a closed lid is ignored** |
| `off` | nothing | nothing |

**One asymmetry is left, and it cannot be removed:** on Linux, `display` also inhibits
`handle-lid-switch`, so closing the lid does not suspend. macOS has no equivalent to
switch off — a closed lid always sleeps there, which is the caveat above. If you want the
Linux box to behave like the Mac on a lid close, use `on`.

### When it cannot hold one at all

`systemd-inhibit` being installed is not the same as logind being willing. A box with no
login session — a container, a CI runner, some headless setups — gets
`Failed to inhibit: Access denied` for every `--what`, and because the inhibitor is armed
detached with its stderr discarded, nothing about that used to reach you. `--status` now
asks the question directly and reports the refusal instead of the reassuring default:

```bash
fleet-awake --status
# no inhibitor could be armed: logind refused (Access denied) — this box has no login session
```

`fleet-serve` logs the same line at startup (`awake: …`), so a daemon that cannot keep its
host awake says so in the first thing it writes rather than being discovered by a fleet
that froze overnight. Nothing fails over it: arming is still silent and still exits 0.

The file is read at every launch, so it survives relaunches and terminals that never
sourced your shell rc — `CLAUDE_FLEET_AWAKE=display` works too, but only for the process
you set it on, which is one forgotten relaunch away from locking again. The env var still
wins when set, so `CLAUDE_FLEET_AWAKE=off ghostfleet` is a clean one-off. A
**closed lid still sleeps** either way — the `pmset schedule wake` line above is the only hard
guarantee across one. `CLAUDE_FLEET_AWAKE=off` inhibits nothing.

## Sessions that sleep (`fleet-hibernate`)

The opposite of the section above: a *session* nobody has typed into for a day is put to sleep
to give its memory back, and it comes back on the next tap, send or schedule. Its card says
**Asleep**. Sleeping ends the agent's process and writes `<sock>.<slot>.asleep` in the fleet dir.
Waking resumes the same conversation in the same folder, under the same name and profile.

**What sleeps.** Only in a profile whose fleet dir holds `hibernate.enabled`:

| | sleeps after | switch |
|---|---|---|
| a worker | 24h idle (`--idle-hours N`) | `hibernate.enabled` |
| a fleet's lead | 24h idle, or the hours written in the file | `hibernate-leads.enabled` too; `<sock>.lead-stays-up` keeps one fleet's lead up |
| a session never typed into | 24h after it started | as a worker or a lead |

The governor applies the threshold every ten minutes. Under memory pressure its pressure pass
runs on the tick that sees it and sleeps the oldest first. Nothing that is working, waiting on a
question, holding queued prompts or running a background task is slept, and Jarvis never is.
`fleet-hibernate` alone is a dry run that names every session and why. `--json` is the same plan,
and `--pressure --dry-run` is what the pressure pass would take.

**The work profile never sleeps.** In the default profile's fleet dir (`~/.claude/fleet`) the
plan is empty and `--apply` and `--pressure` refuse, whatever switch files are there. A wake is
still allowed there, so a session slept before this rule can come back.

**On Linux it did nothing until now.** No running session's conversation could be named there, and
one that cannot be named is never slept, so these switches were on without effect. They take
effect now: look at which of the files above exist before you update a Linux machine.

**What is typed comes back.** A draft in the box no longer keeps a session up. Through the
ghostfleet mod it is read exactly, saved as `<sock>.<slot>.draft` (only its owner can read it),
and put back in the box on wake, unsent. The session stays up and says why when the draft
cannot be kept exactly: a paste the box shows only as `[Pasted text #1 …]`, a mod too old to read
the box, or a codex session. A send that wakes the session does not type into the draft. Through
the mod the prompt is submitted without touching the box. A paste (`--now`) goes into an empty
box, and the draft goes back after it.

**A session never typed into** has no conversation to resume, so it is ended. Its wake starts a
fresh agent in the same folder, with the same name and profile.

**Every delivery wakes first:** `fleet-send`, the MCP `fleet_send`, the phone's send and tap,
Telegram, a scheduled prompt and a relayed answer. A wake that cannot reach a ready prompt fails
at once. It ends the pane, keeps the session asleep and gives the sender the reason:

| it met | the reason says |
|---|---|
| a logged-out profile (asked before launching, and read off the footer and the login picker) | `the personal profile is logged out: log in with CLAUDE_CONFIG_DIR=~/.claude-personal claude then /login` |
| the folder-trust dialog | `stalled on the folder-trust dialog for ~/gf-demo/acme-api — trust it once by hand (start claude there under the personal profile and answer it), then wake again` |
| first-run setup | `the personal profile has not finished first-run setup — run CLAUDE_CONFIG_DIR=~/.claude-personal claude once by hand, then wake again` |
| the bypass-permissions acceptance | `… has not accepted bypass-permissions mode — run … claude --dangerously-skip-permissions once by hand and accept it, then wake again` |

The trust dialog is never answered for you, so a session whose folder has no trust record stays
up. A worktree has no record of its own: it counts as trusted when the repository it belongs to
is, which is how the agent itself decides (`trust_candidates` in `fleet-hibernate`).

A sender that nobody reads (a schedule, a relayed answer) keeps the prompt as a stranded prompt,
and the reason goes to its lead's inbox.

**How long a wake takes.** A woken claude draws its prompt in about 1.2s. Its mod is up about
half a second later. A wake is reported only once the session is still there after that, so it
cannot report success for one that drew a prompt and exited. For claude that point is its mod
answering from the new pane, at least 1s after the prompt. Codex has no such signal, so it
waits the whole settle (`--settle`, 5s). The poll looks four times a second. Measured with a
2,500-record conversation, interleaved with the previous version so load fell on both alike:

| | before p50 / p95 | now p50 / p95 |
|---|---|---|
| claude wake, start to reported awake | 6.45s / 6.52s | 3.63s / 3.72s |
| `fleet-send` to an asleep claude, until delivered | 6.96s / 7.01s | 4.19s / 4.22s |
| `fleet-send` to an awake claude | 0.54s / 1.18s | 0.60s / 0.86s |
| codex wake | 7.54s / 7.72s | 7.38s / 7.45s |

The settle still blocks the sender, and stays: the failure it was added for is a resume that
looks up its conversation and exits, and a prompt typed into that pane is lost. What changed is
what ends it. The mod answering is the proof the timer stood in for, and it is also the first
moment a send can go through the mod, so ending sooner would only turn the send into a paste.
Tapping an asleep card on the phone starts the wake before the session opens, and opens it
once the wake has worked.

## Sessions that were lost

A session that went down with its machine, its tmux server or its terminal keeps a card marked
**lost**, for seven days. Pressing it, or `fleet-restart -s <sock> --reopen <name>`, brings it back on
its own conversation; `x` on the grid or `fleet-stop` forgets it.

| in the fleet dir | who writes it | what it says |
|---|---|---|
| `<session id>.json`, with no such session running | the hooks, all along | it was killed: nothing had time to tidy up |
| `<sock>.<name>.ended` | the session's own SessionEnd | it ended cleanly and nobody asked it to. `server` says whether its tmux server had already gone |
| `<sock>.<name>.asked` | the tool that is about to end it | somebody meant it, so no card |

**Claude cannot say which it was.** A stop, a restart and a shutdown all reach it as the same signal, and
it reports `other` for each. So a tool that ends a session writes `.asked` first, and one you write yourself
should too, or a fleet with that one session on it shows a lost card after each use. With the tmux server
still up when the session ended, the card appears only if the governor had seen that server until then and
not since. Closing a pane by hand shows none. `tmux kill-session` typed by hand on a fleet's only session
does show one, since tmux goes down with its last session and that looks the same as a shutdown.

## The fleet from a phone (`fleet-serve`)

`fleet-serve` puts the fleet on a phone: an HTTP endpoint over **Tailscale**, serving the
grid the TUI already computes and the same verbs a lead session drives. The design, the
threat model and the measurements behind it are in [docs/mobile.md](mobile.md); this
is the setup.

**Read §1 of that document before opening this port.** The endpoint is remote code
execution *by design* — `spawn` runs shell commands, `send` injects prompts into agents
running `--dangerously-skip-permissions` — so it is never publicly routable and every
mutating call is authenticated, confirmed and recorded.

```bash
tailscale ip -4                                    # the address to bind to
fleet-serve init --bind 100.x.y.z --rp-id <name>.ts.net
fleet-serve check                                  # preflight: bind, funnel, config
fleet-serve enroll phone                           # prints a QR and a one-time code
fleet-serve                                        # run it
```

Scan the QR with the phone's camera and approve the passkey, or open the printed origin and
type the code. If the phone has the ghostfleet app, scan it from the app instead: the camera
opens the browser, and the page there may spend the code. The code is single-use and expires;
it returns a bearer token **once** (only its digest is stored). The app can show the same QR:
**Settings, Connect a phone** (docs/mobile.md, "Connecting a phone by QR").

**The bind address is explicit and it fails closed.** There is no default, and only
loopback and the tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) are accepted — a
wildcard, a LAN address or a public one is refused before the socket opens, naming which
it was. Both transports docs/mobile.md sanctions land inside that rule: Tailscale gives
you a `100.64/10` address, and Cloudflare Tunnel's `cloudflared` connects to loopback.

```bash
fleet-serve check-bind 0.0.0.0        # bindable: no — it listens on every interface
fleet-serve check-bind 192.168.1.5    # bindable: no — reachable by that whole network
```

**A passkey whenever there is no live session, enforced server-side.** The assertion mints
a session token that dies after 15 minutes *without a request* (`session_ttl`; every
authenticated request slides it), and the API rejects any request without a live one — a
bearer token on its own gets a 401, because a lock that only gates the UI is decoration.
Live sessions are kept as hashes in `serve-sessions.json` (0600, beside `serve.json`), so
restarting the daemon logs nobody out; `fleet-serve revoke <id>` deletes them there and
refuses them on the running daemon at once.
`spawn`, `stop`, `rename` and `project_add` need a *second* assertion bound to that exact
action, plus the grid's own `y` confirmation; a forced reclaim needs its own `f` step on
top, and only after a plain reclaim has reported why it declined.

```bash
fleet-serve clients                   # who is enrolled
fleet-serve revoke phone              # one action; a running daemon honours it at once
fleet-serve audit -n 20               # every mutation, oldest prev-hash first
fleet-serve audit --verify            # the chain, so a deleted row is visible
```

Every mutation also lands as a `MOBILE` row in that fleet's `fleet-inbox`, so it shows up
where you already look rather than in a log nobody reads.

**Two things to do yourself.** `fleet-serve` holds a `caffeinate`/`systemd-inhibit`
handle while it runs (see *Staying awake*), but a Mac configured to sleep on AC will still
sleep the moment the last tmux tty goes quiet — run `sudo pmset -c sleep 0` once. And
WebAuthn needs a secure context on a non-loopback origin, so get a certificate for the
MagicDNS name (`tailscale cert <name>.ts.net`) and point `tls` at it in
`~/.config/ghostfleet/serve.json`.

**Never turn on Tailscale Funnel.** That is the one setting that publishes this to the
open internet; `fleet-serve` refuses to start while it is on, and says so when it cannot
check.

### Pushing to the phone

The phone can be **notified** rather than polled, for two events only: a session that needs
you, and a session that has an answer. It is a bell, not a feed — one notification per
burst, and nothing at all while you are looking at the phone, because a push a backgrounded
service worker declines to show can cost the subscription on iOS.

Turn it on in the phone's **settings** sheet and approve the browser prompt — that is the
whole setup. There is no key to generate: the VAPID keypair is written to `serve.json` by
the first subscription.

```bash
fleet-serve push                       # detail, keypair, debounce, quiet window, who is subscribed
fleet-serve push --detail anonymous    # counts only, no names on a lock screen
fleet-serve push --test                # send one to every subscriber, through the real path
```

Two requirements that are easy to miss and produce silence rather than an error: the origin
needs a **real certificate** (Web Push will not subscribe to a self-signed one at all), and
on iOS the app has to be **installed to the home screen** first. `--test` is the fastest way
to tell those apart — it encrypts and posts the same payload the watcher does, and prints
the HTTP status per subscriber rather than a guess.

`--detail anonymous` is worth a thought rather than a default. The payload carries a state
and a name and never transcript text, but a project name is a client name and a lock screen
is readable by whoever is holding the phone; anonymous reduces it to a count.

### Pushing to a native app

A native app gets its notifications from Apple, and this machine sends them there itself, with a
key from your own Apple Developer account. How it decides and what it tells Apple are in
[docs/mobile.md](mobile.md#to-a-native-app-through-apple).

**1. Make the key.** You make this file and you move it, by hand: no agent and no command here does.
On developer.apple.com, signed in to the account that owns the app:

1. Certificates, Identifiers & Profiles, then **Keys** in the sidebar, then **+**.
2. Type a name and tick *Apple Push Notification service*. Press **Configure** beside it.
3. Environment **Production**, type **Topic Specific**, and pick your app, here `com.example.app`.
4. **Continue**, look it over, **Confirm**, then **Download**. Apple gives the `.p8` file only once.

A key for one app and one environment is worth the least to anybody who gets hold of it.

**2. Put the file on the machine that sends**, where only you can read it:

```bash
mv ~/Downloads/AuthKey_ABC123DEFG.p8 ~/.config/ghostfleet/
chmod 600 ~/.config/ghostfleet/AuthKey_ABC123DEFG.p8
```

**3. Say what it is.** The key id is on the key's page and in the file's name, the team id under
Membership details:

```bash
fleet-serve push apns --key ~/.config/ghostfleet/AuthKey_ABC123DEFG.p8 \
  --key-id ABC123DEFG --team-id DEF123GHIJ --bundle-id com.example.app
```

It answers `ready`, or what is missing and how to fix it. Nothing needs a restart. `serve.json` keeps
the path of the file, never the key, and a file that others on the machine can read is refused.

**4. Turn notifications on in the app**, then try it:

```bash
fleet-serve push --test               # one to every device, with what Apple answered
fleet-serve push                      # ready or not, how many devices, Apple's last answer
fleet-serve push apns --details on    # name the project and the session, which Apple can then read
fleet-serve push apns off             # forget the settings; the key file stays where it is
```

For a build run from Xcode, make a second key for **Sandbox** and add `--env sandbox`. One server
sends to one of the two at a time.

### Photos from the phone, and who deletes them

The camera in the composer uploads the **original** bytes and this machine converts them —
`sips` on macOS, else libheif's `heif-dec` (`heif-convert` under its old name), else `magick`.
On a machine with none of them a JPEG or a PNG is stored as it is; a **HEIC is refused**,
because an iPhone's default format is not something an agent can read, and the refusal names
what to run here.

On Linux that is `fleet-attach heic --install`, and the installer offers it (Enter means yes;
never under `--yes`, never with nobody at the terminal). It installs the distribution's own
libheif with apt-get, dnf or pacman, through `sudo` when you are not root, and prints the
command before running it. The **HEVC decoder is a separate package** on most distributions,
and an iPhone photo is HEVC: Ubuntu's `libheif-examples` alone gives a `heif-dec` that refuses
it, so apt installs `libheif-plugin-libde265` beside it. Fedora's own libheif has no HEVC
decoder at all, so dnf is used only with RPM Fusion enabled (`libheif-freeworld`). On openSUSE
the decoder is only in Packman, and the command says so instead of running zypper. A
`heif-dec` that lists no HEIC decoder is not counted as a converter. `fleet-attach heic` says
where this machine stands.

Bytes land under the fleet dir, keyed the way every other per-session file is:

```
<fleet dir>/attach/<sock>.<session>/<random>.jpg
```

The fleet dir is the **session's own profile's** (`~/.claude/fleet`, or `~/.claude-<profile>/fleet`),
taken from the registered project, never from the request. Until December 2026 it was the server's
default one for every profile, so `~/.claude/fleet/attach/` may still hold folders of another
profile's sessions. They stay where they are and still open, since a message names a file by its
full path. Nothing adds to them any more, so no quota shrinks them: what a connected app sent still
goes at its 24 hours, and the rest is yours to delete once those chats no longer matter.

Deliberately **not** in the worktree: an untracked file there reads as *dirty* to
`fleet-clean`, `fleet-worktrees` and `fleet-spawn` alike, so one photo would permanently
remove a worktree from both the reuse pool and the cleanup sweep.

**Two bounds, and they do different jobs.** A single photo over **6 MB** is refused with a
message that says 6 MB (the request body cap is 9 MB, which is that same 6 MB after base64).
And each session's directory is held to **24 MB, oldest deleted first**, enforced on every
upload — `fleet-clean` can only help once a session is dead, and a session that lives for
weeks and gets a photo a day needs the bound while it is still running.

Nothing serves those bytes back out: there is no read route, which removes a whole class of
problem by not existing. Filenames are generated here and never the client's, and content is
sniffed rather than taken on trust — SVG is refused by name, because it is an image that is
also a script container.

## Notifications

Notifications post via **`osascript`** by default — reliable on modern macOS since it goes through a
system app that's already authorized to post. When a session needs you or finishes, you get a
named notification (checkout · branch).

**Only the master.** `touch ~/.config/ghostfleet/popup-workers-off` and a worker's popups stop, in
every project on this machine, a sub-lead's (a worker with workers of its own) included. The master
and a claude you run outside a fleet still pop, and nothing else changes: a worker's status, the
inboxes and its lead's wake all work as before. It applies from the next event, with nothing to
restart; delete the file to get them back. `CLAUDE_FLEET_NOTIFIER=off` silences every popup, the
master's included.
The phone has its own switch, per device: Settings → Notifications → *Notify me about workers too*.
With it off, a worker's permission dialog goes to its lead, and to that phone only when the lead was
not woken for it: the push below is off, the lead is not running, or the wake did not get through.

**Optional click-to-jump.** Set `CLAUDE_FLEET_NOTIFIER=terminal-notifier` to use
[terminal-notifier](https://github.com/julienXX/terminal-notifier) instead, which makes notifications
**clickable**: a click runs `fleet-jump` → focuses your fleet window ([AeroSpace](https://github.com/nikitabobko/AeroSpace),
matched by window title) and lands you on **master**, so you coordinate through the lead. Caveat:
macOS must *authorize* terminal-notifier (System Settings → Notifications), and its Homebrew build
often ships with a broken signature — re-sign it once:
`codesign --force --deep -s - "$(brew --prefix)"/Cellar/terminal-notifier/*/terminal-notifier.app`.
If a window is ever mis-matched, pin it in `~/.config/ghostfleet/windows`
(`<zellij-session> <aerospace-window-id>` per line).

Each popup leads with the **`Ctrl-f` chord that lands on that exact session** — e.g.
`Ctrl-f 2 1 · acme-api-1 — …`, or `Ctrl-f 2 ⏎` for a master. It's first in the string
because notifications truncate from the right, and that's the part you act on. Neither
digit is guessable: the project's is its position in the **whole projects file**, across
every profile — `proj_nth()` in `bin/ghostfleet` counts every non-comment line of it and
filters by nothing, and `fleet-grid`'s own projects screen reads the same list the same
way. (This said "its position in its profile's list" and was simply wrong. It is the
sentence that would talk somebody into numbering the phone's profile tabs per-tab, which
is why it is corrected here rather than left as a harmless slip.) The
session's is its position in the grid's **card order**, which `⇧hjkl` can rewrite — so
the chord is read from the same source `Ctrl-f` itself counts through. When it can't be
worked out (an unregistered project, or a position past 9, which the chord can't
express) it's simply absent — a chord that sends you to the wrong session is worse than
none.

## When the lead is woken, and when it waits

With the push on (`notify-lead`, see [SHORTCUTS](SHORTCUTS.md)), the lead is woken by a paste
into its input box. Not every event is worth a turn, so the kinds are not treated alike:

| event | when the lead hears |
|---|---|
| a worker **needs you** (permission, question, limit) | at once, mid-turn too, naming the worker and the ask |
| an answer relayed to an asker, a failed delivery, a held wake (below) | at once, as before |
| a worker **finished** (`DONE`) | once the fleet has been **quiet for 10 minutes**, in one wake for everything gathered |
| a worker's turn ended with its own background job running (`WAITING`) | never: its next turn's `DONE` is the news ([ORCHESTRATION](ORCHESTRATION.md)) |
| the same worker's `DONE` again, with nothing new since | never: it is folded into the first one |

**Why finishes wait.** Measured on one busy fleet's master over 13 days: 64% of its turns were
started by the "a worker finished" nudge, each re-reading its whole context, and more than half
of those turns only looked and ended. The nudges came a median 2.7 minutes apart, so the old
30-second debounce coalesced almost none of them. Now a `DONE` is gathered, and when no new
one has arrived for the window, ONE nudge goes: *"[fleet] 3 workers finished (acme-api,
toolbox, scratch) — run fleet-inbox…"*. The window trails, but is capped at three times its
length from the first `DONE` gathered, so a fleet that never falls quiet still wakes its lead.
A sub-lead's children are gathered the same way, for the sub-lead.

**Re-checked when the window ends.** A `DONE` is dropped if its worker is busy again by then (a
background task woke it, or it was given its next prompt; it will `DONE` again), or if the lead
already read that row with `fleet-inbox`. If nothing is left, nobody is woken. The rows are in
the inbox either way.

**Setting the window, per fleet.** One number of seconds in `<fleet dir>/<sock>.notify-quiet`
(read live, no restart), else `CLAUDE_FLEET_NOTIFY_QUIET`, else `600`. `0` restores the old
behaviour: a finish wakes the lead at once, debounced by `CLAUDE_FLEET_NOTIFY_DEBOUNCE`.
`CLAUDE_FLEET_NOTIFY_QUIET_MAX` overrides the cap.

```bash
echo 120 > ~/.claude/fleet/cf-acme-api.notify-quiet    # this fleet: two quiet minutes
echo 0   > ~/.claude/fleet/cf-acme-api.notify-quiet    # this fleet: every finish at once
```

### Only the session itself reports

A Claude that a session starts from its own tool shell (a probe, a `claude -p` one-off, an
agent a script runs) inherits that session's whole environment: its pane, its fleet's server,
its name. Until now every hook it fired read as the session's, so each probe's Stop filed a
`DONE` under the worker's name and woke the lead. Measured on one fleet: nine `DONE`s in a few
minutes from a worker that had finished nothing.

The hook now checks its own process tree. An agent whose parent chain reaches **another agent
through a shell** is somebody's probe, whatever its environment says, and it gets no fleet
identity: no inbox row, no wake, no phone push, no popup. Its record is still written, with no
socket or slot and `nested_under` naming the agent it runs under, and `hook-debug.log` in the
fleet dir has a line for each event it dropped (`an agent started under <pid>:claude`). An agent
directly under an agent-named launcher, with no shell between, is still the session.

A probe that **should** report is a session: start it with `fleet-spawn`, which gives it its own
pane and name.

### A wake the input box keeps out

A wake is pasted only into an **empty** input box. Anything else might be your half-typed
message, and the fleet never clears it or sends it. So when the box holds text (or no box is on
screen: a dialog, a scrolled-back pane), the wake waits and retries every 20 s. It used to give
up after ten minutes and leave only a log line, and one fleet's master went 13 days with a
stray character in its box and 14 wakes lost behind it. Now, at ten minutes the hold becomes
visible, and the wake keeps waiting for as long as the lead's session exists:

- **On the lead's band**, above the box that is the cause:
  `wake held 12m · this input box has unsent text · the fleet will not touch it`.
- **On the phone's queue** (`fleet-serve`), as a red `▲ wake held` card for that lead. Tapping
  it opens the lead, so you can see what is typed. It is not a message: a message would queue
  behind the same box.
- **In the lead's inbox**, as an `UNDELIVERED` row, and as one push to the phone.

Send or clear the box yourself, and the wake goes in on the next poll (every 30 s once held,
`CLAUDE_FLEET_NOTIFY_BLOCKED_EVERY`). The hold lives in `<sock>.<kind>.blocked`, rewritten on
every poll; a file that has not been rewritten for two minutes is read as no hold.

### A wake that does not land

A wake used to count as sent once `fleet-send` had been run. Its exit status was thrown away,
and the stamp that holds back the next wake was written before the send. So a delivery that
failed looked exactly like one that worked. Seen on one lead: three wakes logged within an
hour, none of them reached it, and nothing anywhere said so until someone typed into it eight
hours later. Every earlier wake that night had landed. The lead had compacted while idle in
between.

Now every wake (a gathered finish, a need-you, a held wake when it goes, Jarvis's) is sent
the same way:

- **Counted only when it lands.** The stamp is written after a zero exit, never before.
- **Retried by paste.** A failed wake is tried again after 60 s, then after 180 s more, with
  the mod bypassed, since the failures that went unseen were on the mod's path. A retry
  never pastes over text in the box, and it stops if another wake reached the lead meanwhile.
  Set the gaps with `CLAUDE_FLEET_WAKE_RETRY` (seconds, space-separated; default `60 180`).
- **Said when it still fails.** You get a `FAILED` row in the inbox the lead reads (the
  sub-lead's own, for a sub-lead), with the last error. A line also goes to
  `<sock>.<kind>.undelivered`, the same file a held wake writes, which is what buzzes the
  phone.
- **A queued wake is followed until it lands.** A session that reads as mid-turn gets the
  wake in its queue, and only a Stop drains a queue. A compaction ends with no Stop. In a
  scratch fleet, a wake sent by paste during a `/compact` sat in the queue of an idle
  session until the next send happened to drain it. Now the wake is looked for in the queue
  on the same gaps as the retries, and while it is still there the queue is drained the way
  a Stop drains it. A wake behind a turn that is really running is left to that turn's
  Stop. One still queued at an idle session is filed as `wake queued and never drained`.
- **A wake the mod claims and never starts is taken back.** `fleet-send --nudge` waits
  `CLAUDE_FLEET_MOD_START` (20 s) for the turn, then renames the claim away and pastes the
  wake instead (or queues it, if a turn is running). A second copy of a wake costs a
  glance; a lost one can leave a lead idle for hours. Any other prompt is still left with
  the mod, because taking it back could deliver it twice. The mod also writes off a claim
  whose turn has not started after two minutes, on its own poll, instead of waiting for a
  turn that an idle session will never start.

## Profiles (work vs personal accounts)

Claude Code keeps each account in its own config dir (`CLAUDE_CONFIG_DIR`) — that dir holds
the login, `settings.json`, `projects/` (transcripts) and the fleet's `fleet/` status. A project's
`profile` (3rd column in the projects file; default `work` = `~/.claude`, `personal` =
`~/.claude-personal`) picks its account, so work and personal never mix:

```
# ~/.config/ghostfleet/projects   (name <TAB> path <TAB> profile <TAB> agent)
web	~/code/web	work
api	~/code/api	work	opencode
sideproj	~/projects/sideproj	personal
```

The 4th column is the project's **default agent** (`claude` · `opencode` · `codex` · `agy` · `cursor`) —
inherited by its master and by every session created in it, and pre-selected on the
grid's agent screen so you don't re-pick it each time. Omit it for `claude`.

Set it without hand-editing, from any of three places: the command line
(`fleet-project add <path> --agent opencode` for a new project, `fleet-project agent <name>
<agent>` for one that already exists, `--none` to put it back to the default), the `AGENT`
column on the TUI's `,` page (space cycles it), or the phone — on the add-project sheet,
and on a per-project row in its `, settings` sheet for the projects that already exist.
**Only agents whose binary is actually installed are offered**, because picking one that
cannot run leaves the next master dead with nothing on screen to say why, and each option
carries what choosing it costs — see the capability
matrix in [docs/multi-agent-sessions.md](multi-agent-sessions.md).

**Changing it moves the RUNNING master too** (`lib/agent-switch.sh`). An idle master is
switched within a few seconds; one in the middle of a turn finishes that turn first, and
meanwhile the settings row and the project's card say `switching to <agent>…`. Changing
it again before it fires takes the latest value, and changing it back cancels it. The
new agent starts with a short handoff — it is now the master, run `fleet-worktrees` and
`fleet-inbox` — and nothing of the old conversation. That conversation is not lost:
before the pane is killed its id is recorded in `<fleet dir>/<sock>.<slot>.convs.json`,
one entry per agent (`{"claude": {"id": …, "model": …, "ts": …}, …}`), and switching
BACK to an agent that can resume reopens exactly that id — never `--continue`. codex
can since 0.160.1 (its rollout survives a pane kill, and `codex-here` records which one is
the pane's); a codex with no recorded conversation starts fresh, and the settings row says so. If the new agent is not installed the switch is refused untouched;
if it starts and dies, the old agent is brought back on its own conversation, the setting
is put back, and the row says why. Running workers keep their agent; new ones take the
column. `fleet-project agent <name> <agent> --session <s>` does the same for one session
(a sub-master) and leaves the column alone.

Each project's sessions live on their own socket under that account's config dir, so accounts never
mix. Work keeps the bare `cf-<project>`; every other profile is namespaced `cf-<profile>-<project>`,
so the same project name in two profiles can't collide.

A project can also run on **another Claude account of the same profile**: same settings,
history and fleet, only the login differs (`fleet-project set <name> account <saved-account>`).
See [A project on its own account](#a-project-on-its-own-account).

<details>
<summary>Two ways to split, and which you want</summary>

The table above is the *mixed* list: one Projects screen showing work and personal side by side.
The other way gives each profile its **own** projects list, so the screen only ever shows one side:

```bash
ghostfleet            # work      -> ~/.config/ghostfleet/projects           + ~/.claude
ghostfleet personal   # personal  -> ~/.config/ghostfleet/projects.personal  + ~/.claude-personal
ghostfleet <anything> # any name works: projects.<name> + ~/.claude-<name>
```

Use the **mixed list** if you want everything on one screen and only the account to differ. Use
**`ghostfleet <profile>`** if you want work and personal genuinely separate — different project
lists, different account, different sockets. The two can coexist; a row's 3rd column always wins,
so a row marked `work` inside `projects.personal` really does run on `~/.claude`.

</details>

<details>
<summary>Setting up the second account</summary>

The config dir holds the login, so a new profile starts logged out. **Log in before installing**,
because `install.sh` only wires hooks and MCP into `~/.claude-*` dirs that already look like config
dirs — an empty one is skipped, and you'd get a profile whose sessions never report status:

```bash
CLAUDE_CONFIG_DIR=~/.claude-personal claude    # then /login with the other account
./install.sh                                   # NOW it sees the dir and wires it up
ghostfleet personal                            # empty picker -> "+ add project"
```

Re-run `./install.sh` any time you add a profile; it's idempotent and backs up each `settings.json`.

</details>

<details>
<summary>The one sharp edge</summary>

`ghostfleet <name>` checks the **work** list first and jumps into that project if the name matches.
Anything else is read as a *profile* — so the `ghostfleet <project>` shortcut (and `--plain`) only
ever reaches **work** projects. A personal project's name is not a jump target:

```console
$ ghostfleet sideproj
ghostfleet: no profile "sideproj"
  (looked for /Users/you/.config/ghostfleet/projects.sideproj)

  "sideproj" is a PROJECT in the "personal" profile, not a profile.
  Open it from that profile's screen:  ghostfleet personal

  known profiles:  work personal
  new profile:     ghostfleet sideproj --new
```

(`--new` is how you'd deliberately create a *third* profile — see below.)

An unknown profile is **refused, not created** — a typo and a personal project name used to both
land you at an identical blank picker with a phantom `projects.<typo>` left behind, which told you
nothing about which mistake you'd made. Creating a profile is now the explicit `--new`:

```bash
ghostfleet client --new   # writes ~/.config/ghostfleet/projects.client, then opens it
```

</details>

## Several Claude accounts on one profile (experimental)

> **Experimental — off by default; enable with `fleet-experimental enable accounts`.** With it
> off nothing below runs, and nothing it reads or writes exists.

Rotating between Claude accounts to get past usage limits may conflict with Anthropic's terms
of service; whether to use this, and how, is your responsibility.

A profile keeps **one** config dir — its conversations, settings, plugins, folder trust and
`fleet/` dir never move. What changes is the **login** that dir holds, which is exactly what
`/login` to another account does by hand. An *account* here is a saved login for a profile, and
a profile can have any number of them. The order you add them in only breaks ties.

```bash
fleet-experimental enable accounts
# in a session of the profile (or: CLAUDE_CONFIG_DIR=~/.claude claude), /login as the first account, then
fleet-accounts add work main
# /login as the next account, then
fleet-accounts add work backup
fleet-accounts use work main          # put the first one back; `add` leaves the profile on the login it just saved
# or, without logging the profile's running sessions out: a browser login into a side store
fleet-accounts login work spare
fleet-accounts list
```

```
accounts; switch at 97% of the 5h or 7d limit, spending the week that ends first

work  (~/.claude)
    main    5h  97% (resets 14:00, read 10m ago)         7d  30% (resets Tue 09:00, read 10m ago)     exhausted until 14:00
      org acme · checked 2d ago
  * backup  5h —                                         7d  90% (resets Fri 15:00, read 2d ago)      active
      org acme · checked 1h ago
```

**Who a login is comes from its token.** `add`, `list` and every governor tick ask the
provider's own read-only profile request — the one Claude Code itself makes at startup — whose
account and organization the token belongs to. `.claude.json`'s `oauthAccount` is not believed:
a running session writes back the account *it* started on, so it can name one account over
another's tokens. Nothing is ever refreshed to ask. An access token past its expiry is simply not
checked, and `list` says so (`not checked: its access token has expired`). An answer is kept per
token, so a login is asked about once, not every tick. What follows from it:

- A `/login` by hand is filed under the account its token answers as. If no slot is for that
  account it becomes a new slot, `login-1`, and the profile is held there; `fleet-accounts add
  <profile> <name>` while it is live names it. It is never written into a slot of another
  account.
- The live login is copied back only into the slot of the same account.
- `list` shows each slot's organization. A slot whose saved login answers as another slot's
  account is `DUPLICATE` (two copies of one login, and the next refresh of either retires the
  other's), and one that answers as an account no slot is for is `MISLABELLED`. Either is out of
  rotation, and the fix line says to remove it and `/login` again.
- A login it cannot identify (the provider refused the token, or did not answer) pauses failover
  until it can: nothing is written over it, because it may be the only working copy of a login,
  and `use` says so instead of replacing it.

**Which account it runs on: the allowance that expires first.** What is left of a weekly window
when it resets is lost, so of the accounts under the threshold on **both** the 5-hour and the
weekly window, the profile runs on the one whose weekly window resets soonest. Two weeks that end
within 5 hours of each other count as a tie, and the one with more weekly room wins it. An account
with no weekly reading counts as resetting last. In the listing above, main's week ends three
days before backup's. So main is used until its 5-hour window runs out, the profile goes to backup,
and it **comes back to main once main's 5-hour window resets** (14:00). That way main's week is
spent before it expires, and backup's last 10% is kept for when it is needed.

**Anti-thrash.** A switch away from an account that still has room happens only when the other
account's week ends **more than 5 hours sooner**. Five hours is one 5-hour window: two weeks that
end closer than that expire practically together, so switching between them buys nothing. The
profile is also **held for 15 minutes after any switch**, long enough for the new login to be
read, so the next choice is made on a real figure. Neither rule applies when the account in use is
over the threshold or unusable; then it moves at once.

**By hand.** `fleet-accounts use <profile> <name>` switches now and **holds** the profile on that
account: the planner leaves it there until it reaches the threshold or stops working, or until
`fleet-accounts auto <profile>` hands the choice back. A `/login` by hand is held the same way.
`fleet-accounts list` shows the hold. `fleet-accounts exclude <profile> <name>` keeps an account
out of rotation without forgetting its login (the profile leaves it at the next tick if another
can run), and `include` puts it back.

**Organizations.** A session moved to an account in another organization loses its earlier
thinking ("Claude can't use thinking from another organization"). So a failover tries the
accounts of the organization in use first, by the rules above, and crosses only when those are
spent; its notice names the sessions that lose their thinking. A planned move never crosses.

**After a crossing, each running session stops at its next message** on Claude Code's own menu,
"This session belongs to another organization": exit, change login, copy the conversation to the
other account and continue, or continue. The choice is yours and nothing here makes it, because
going on shares the conversation, files it read included, with the other organization. In the
session's own terminal, move to `Continue, and don't ask again for A → B` and press Enter, then to
`Continue` on the next screen (it opens on "Go Back") and press Enter. Claude Code remembers that
for sessions started as A while you are logged in as B; the other direction is its own choice. A
version without that row has `Copy to B and continue`. A session already stopped keeps its dialog,
and the names on it, even after the profile has switched again, so pick by what that dialog says.

The highlight starts on "Exit Claude Code" and Escape exits too, so **every command that types into
a session refuses while it is up** and says why: `fleet-send` (`--now` and `--anyway` included),
`fleet-schedule`, `fleet-pause`, `fleet-answer`, `fleet-model`, the limit resumer and the mod's
auto-reload. A prompt already in the session's queue stays there and goes in once you have chosen.
Hibernation leaves the session up. `fleet-list`, the grid, the app and `fleet-inbox` show it as
needing you, and the app sends **one push per profile** and shows one card in Queue with every
session stopped on it, however many there are; the card goes when none is left. The card names the
row to pick and the two accounts, read off each dialog, and has no button for it.

**Models.** `fleet-accounts models <profile> <name> --without fable` records that an account
cannot run a model family (fable, opus, sonnet, haiku; `--with` takes it back). It is also learned
from the refusal itself: a turn that ends in `model_not_found` keeps Claude's sentence, which names
the model. An account lacking a model a running session uses is the **last resort**: chosen only
when nothing else has room, and its notice names the sessions on that model. The account in use
is left for a better one when it lacks such a model, unless it is held there by hand.

**Readings are only as fresh as the last turn on that login.** Figures come from the mod's session
records (`usage.limits.five_hour` / `seven_day`), so only the account in use is ever read. Nothing
sends a request on an inactive account to refresh its figures, and `list` shows how old each figure
is (`read 2d ago`). So a **planned** move (`backup's week resets first`) is made only to an account
whose **7d** figure was read in the **last 6 hours**: the weekly figure is what that move is decided
on, and a turn can report a 5h figure without a 7d one, so a fresh 5h reading does not count. An
older one is shown as `ready, stale (no planned move onto it)` and
is used only as a **failover**, when the account in use cannot run, because a stale account beats
stopping. The cost of trusting an old figure is not bounded the way it looks: a turn refused at the
limit carries no usage figures, so it never becomes a reading. An account read three days ago at
0% can have hit its weekly limit since, and nothing in its figures says so.

**A reading belongs to the login that took it.** Each window is stored with the login it was
read on and when it was read, and a window recorded as another login's is dropped. Within one
window a figure normally only rises, but a week can be reset early with its reset time unchanged:
a drop of more than 5 points read later is believed, and nothing read before it counts again. A
session whose binary has not seen the reset keeps writing its old figure; a record with no 5-hour
window while the account's own 5-hour window runs was read before that window began, and is
dated so. For a reset on an account no session is on, `fleet-accounts reset <profile> <name>`
clears its stored figures, and nothing read before then is believed for it again.

**A turn refused at the limit is a reading.** When a turn fails with Claude's own usage-limit
message, `You've hit your weekly limit · resets Oct 29 at 1am (America/New_York)` (or `session
limit`, or a per-model limit), the StopFailure hook keeps that sentence beside `rate_limit` in the
session's record. The account it was on is marked **OUT** until the reset the sentence names, in
the zone it names. If there is no time it can read, the mark lasts until the stored weekly reset or
24 hours after the failure, whichever is later. An OUT account is never chosen before then, not even
as a failover. If it is the account in use, the profile leaves it **at once**, the same way it
leaves one at the threshold: no 15-minute hold, and a by-hand pin does not keep it there. With
nowhere to go, the profile is exhausted until the earliest reset. `list` shows `OUT until Thu 01:00
(hit its weekly limit)`. A `rate_limit` without that sentence is a plain 429 that ran out of retries,
and marks nothing. The failure that lands in the 90-second grace window right after a switch still
counts when the account switched away from had room, because a limit there can only be the new
account's. `fleet-accounts use` on an OUT account switches anyway (you may know the limit was
lifted) and says so; the next turn refused at the limit marks it again.

**What happens at the limit.** When either figure reaches the threshold (`fleet-accounts
threshold`, default 97), the profile moves to the best account that still has room, chosen by the
rule above. The current login is copied back into its slot, the next one is put where Claude Code
reads its login, and an inbox row plus a phone push say
`work: switched from main to backup (5h at 97%)`. A planned move back (`switched from backup to main
(main's week resets first, …)`) gets an inbox row but no push. That is the whole switch, the same thing a
`/login` by hand does: **no session is restarted**. Each running Claude re-reads its login by
itself (from the Keychain every 30 seconds on macOS, from `.credentials.json` on Linux), so a
session mid-turn finishes that turn and its next request goes out on the new account, with its
screen, its scrollback and anything it has running in the background left as they were. For a
short grace window after a switch (`CLAUDE_FLEET_ACCOUNTS_GRACE`, default 90 seconds) a session
may still be on the old login, so usage read in that window is credited to neither account.

**When every account is spent**, every worker in the profile's fleets is parked (the lead is
not), an inbox row and a push say `all work accounts exhausted until 14:00`, and at the
earliest reset the profile moves to that account and the parked workers are resumed where they
are, as `fleet-resume` does it: the park is cleared and a prompt telling them to continue is typed
into the session that is already running.

**A project whose budget limit is `ignored`** (the grid's settings screen, or the web client's
project sheet; on disk `<sock>.governor-off` in the fleet dir) is the exception: the accounts
engine reads the same marker the governor does, and parks nothing there. Its workers keep running
on what the active account has left until Claude itself refuses a turn — at which point that
account is marked `OUT` until the reset Claude names, the profile fails over if anything has room,
and a session left on Claude's limit message shows as at its limit like any other. The notice
still comes, worded for what is true: that project's inbox row ends `budget ignored here, so
workers keep running until Claude refuses them`, and the push and `list` say `workers keep
running (budget ignored)` (or `workers paused, except where the budget is ignored` when the
profile's fleets differ). The setting is read every tick, so switching a project to `ignored`
mid-episode resumes the workers the engine parked there on the next one, and switching it back
parks them again.

**A login that stops working** — expired, revoked, or never refreshed — is seen three ways: Claude
Code blanking the tokens in the stored login (what it does when a refresh is refused), a turn
ending in `StopFailure` with `authentication_failed` (`fleet-accounts add` wires that hook into
the profile's `settings.json`), or a session launched on it showing Claude's own `Please run
/login` line. The account is marked **NEEDS-LOGIN**, said once (`work/backup needs /login — run:
…` with the exact command), and skipped until you `/login` to it again and re-run `fleet-accounts
add work backup`, which clears the mark. It is never retried in a loop, and the profile's own
first account expiring is the same case.

**An account its organization has turned off** is a different case. A turn fails with
`oauth_org_not_allowed` ("Your organization has disabled Claude subscription access for Claude
Code"), and a `/login` gets the same refusal. That account is marked **BLOCKED**, said once with
a push, and skipped. `list` shows it with the fix: only an admin of that organization can turn
access back on. `use` refuses it. The mark clears by itself when a later reading on that login
succeeds (a turn went through), or when you `/login` to it and `fleet-accounts add` it again.

**On the phone and in the web client.** The top of Projects carries one line per profile: its
active account and that account's 5h and 7d figures with time to reset (`main · 5h 37% (2h10m) ·
7d 42% (Sat)`), green while the figures are fresh, yellow when they are over 6 hours old (with
how old) or the login in use is not saved, red when the account cannot run (`OUT until …`,
`NEEDS-LOGIN`, `BLOCKED`, over the threshold) or every account is out (`all accounts exhausted
until … — workers paused`, or `workers keep running (budget ignored)`). A tap opens every account of every profile the way `list` prints
them, with the threshold and any pin. It is `list`'s own data — `fleet-serve` serves
`lib/accounts.mjs`'s `describe()`, which `list` prints from — for the profiles the daemon lists,
read every 45 seconds and on reopening the app, and it carries account labels, figures, times and
states only. With the experiment off the line says so and nothing else. Switching stays at the
desk.

**Where the logins are.** Claude Code keeps a config dir's login in the macOS Keychain (item
`Claude Code-credentials-<hash of the config dir>`) or, on Linux, `<config dir>/.credentials.json`,
and who it belongs to in `.claude.json`'s `oauthAccount`. ghostfleet keeps each *saved* account
only in the same place: a Keychain item of its own (`ghostfleet-claude-login`, account
`<profile>.<name>`) or a 0600 file beside `.credentials.json`. `accounts.json` in the profile's
`fleet/` dir holds the order, the readings, a one-way id per login and per organization, the
organization's name, and a one-way fingerprint of the tokens each answer was for — never a token
or an address — and nothing here prints or logs one. Tokens that Claude Code refreshes are copied
back into the slot of the account they answer as on every governor tick (with one account saved
too) and at the moment of switching away, and an older saved copy is never written over a newer
live one.

`fleet-accounts remove <profile> <name>` forgets one (not the one in use — switch first).
Codex, opencode, agy and cursor keep their single login and are not touched.

### A project on its own account

Everything above moves the **whole profile**. One project can also run on another account
**at the same time** as the rest of the profile: every session of it (the master, its workers,
any sub-master) on that account, while the profile's other projects stay on the profile's login.

```bash
fleet-accounts login work backup              # browser login; the profile's sessions are not logged out
fleet-project set acme-web account backup     # acme-web's sessions take it on their next start
fleet-project list                            # acme-web ... (account backup)
fleet-project set acme-web account default    # back to the profile's login, exactly as before
```

**Only the login differs.** Settings, hooks, skills, plugins, MCP config, folder trust, memory,
the fleet dir, the socket and the history all stay the profile's. Each session of the project
starts with `CLAUDE_SECURESTORAGE_CONFIG_DIR=<fleet dir>/logins/backup`, an internal variable of
Claude Code that moves where it keeps the login and nothing else. So a conversation started
before the switch is the same conversation after it.

**It rests on a variable Claude Code does not document.** `CLAUDE_SECURESTORAGE_CONFIG_DIR` was
read off the 2.1.336 binary, and Claude Code updates itself. A release that renamed or dropped it
would ignore the variable and start the session on the **profile's** login, putting the project's
work on the other account with nothing to say so. So every start of a bound project's session
first asks whether the `claude` about to run still carries that name, and **refuses** to start one
that does not:

- one line on the pane, naming the variable and the binary's version;
- a `need-you` row in the fleet's inbox, because the pane closes and takes the line with it;
- nothing started, not even on the profile's login.

After such an update, every new or reopened session of a bound project is refused, and sessions
already running keep the account they started on. The way out is `fleet-project set <project>
account default`, which runs the project on the profile's login knowingly, until ghostfleet
follows the new spelling. The answer is kept per binary (its path, size and modification time, in
`<fleet dir>/claude-bin.reads-store`), so only the first start after an update pays for the scan:
under a second on the 410 MB 2.1.336 build, a few milliseconds after that. A project with no
account of its own never runs the check.

**`set` kills nothing.** It prints the project's sessions still on the other login. Each one
takes the new account the next time it starts or is reopened, resumed by its conversation id
(never `--continue`).

**One live copy of each login.** `set` *moves* the saved login into the project's store, because
two copies of one login retire each other at the first refresh. For the same reason:

- **The profile's rotation never moves onto a project's account.** It is out of rotation while a
  project runs on it. `list` marks it `a project's own (not the profile's)` and names the project
  on its detail line. The phone's usage sheet gets the mark, but not the name.
- `fleet-accounts use` and `remove` refuse it.
- The account the profile is on now cannot be given to a project.
- A `/login` as that account inside one of the profile's sessions is not saved. It is reported
  once in the inbox.

**Usage and limits.** A session started on the project's store is marked so
(`<sock>.<slot>.account`, third field `project`). That mark is what makes its readings, its
refusals and its limit that account's, whatever the profile is on. The project's governor reads
only that account's figures, and keeps its own budget ceiling, so one account at 98% never parks
the other's workers. A store that Claude Code blanked (a refused refresh) is that account's
**NEEDS-LOGIN**, and the fix it names is `fleet-accounts login <profile> <name>`.

**Back to `default`.** This removes the project's setting and nothing else. The store stays
while a session still runs on it. Once none does, the next tick moves its login back into the
saved slot, and the account rejoins the rotation.

**`fleet-accounts login <profile> <name>`** is Claude Code's own `claude auth login` (the browser;
never a token). It logs in to a staging store, so the profile's own login is neither read nor
written, and its running sessions keep working throughout. The one thing that login changes in
the profile is `.claude.json`'s `oauthAccount`, which is put back. That key is shared by every
process on the config dir, and no process can keep a value of its own in it. It does not choose
the login: the token does.

The binding is followed even with the experiment switched off. Running a project on the wrong
account costs more than running it on the right one, and the setting exists only because
someone set it. On Linux the store is `<fleet dir>/logins/<name>/.credentials.json` (0600, in a
0700 directory). On macOS it is the Keychain item Claude Code names after that directory.

## Where a worktree goes, and which ones you can reuse

`w` puts a worktree beside the repo — unless the repo says otherwise. A repo that runs
its own worktree doctrine (a `.worktrees/` directory, or one declared in `.gitignore`)
gets its worktrees there instead. `CLAUDE_FLEET_WORKTREE_DIR` overrides either way;
`sibling` forces the classic layout.

This matters when the repo *enforces* its convention. One repo here has a `PreToolUse` guard
that denies any edit whose path lacks `.worktrees/` — it never asks git whether the path
*is* a worktree — so a sibling worktree was refused as "the shared main checkout", the
agent obeyed the refusal, and created a **second worktree nested inside the first**, plus
a full dependency install. Two worktrees per task, with the session attached to the one
that wasn't being edited.

**A project can also be several clones.** `fleet-worktrees` spans every clone under the
project root, not just the one you're standing in. One project here registers a *container*
directory that isn't a repo at all — it holds four independent clones, each owning its own
worktrees. A lead saw 2 and was blind to the other 17, so *reuse before proliferate* could
never fire and every task made another one. `--here` restricts it to the current repo.

**A branch name git already reads as a ref is refused up front.** git resolves a bare
name as `$GIT_DIR/<name>` *before* `refs/heads/<name>`, and the git dir is a shared
drawer — opencode writes `$GIT_DIR/opencode`. So after a worker called `opencode` has
run once, that name is ambiguous, and `git worktree add … -b opencode` dies on
`fatal: invalid reference: opencode` **after** creating the branch: half-succeeded, no
worktree, and a stray branch to clean up by hand. `fleet-spawn` now checks before it
creates anything, names the file, and offers `--branch <other>` or moving the file away.
Only content git can *parse* as a ref counts, so a branch called `config` is still fine
— `[core]` is not a ref. **Don't name a worker after its own agent.**

## Retiring a finished worker

**A worker is disposable: one task, one session.** When its PR merges it is retired, and the
next task goes to a new session — `fleet-spawn`, with `--reuse` if you want the folder back.
Handing a finished worker the next brief is the habit this replaces: its context still holds
the last task, and the new one gets worked through the files it already read and the
approach it already chose. `fleet-send` now refuses that send when the worker's task has
shipped — its branch's PR merged, or its tree is clean and even with the integration branch
after a `DONE` — and names `fleet-spawn` instead. It never refuses a follow-up while the PR
is still OPEN (a red CI row, a review note), a session that has not finished a turn yet, a
`--reply-to` question, or the master. `--anyway` sends regardless. `fleet-inbox` lists
finished workers whose sessions are still up, each with its `fleet-stop --reclaim <name>`.

**`--reclaim` works the moment the PR squash-merges.** It used to refuse exactly then, twice
in one day: the squash lands one new commit, so the branch's commits are not in the
integration branch; the merge deletes the remote branch, so there is nothing to be "fully
pushed" to; and the cached PR list, fetched before the merge, still said open for ten
minutes. So for the one worktree being reclaimed, `fleet-clean --only` asks GitHub about that
branch directly (`gh pr view --json state`), and MERGED on a clean tree is enough. A dirty
tree is still kept — an edit after the merge is still work.

**And `--reclaim --force` no longer loses the tree.** The refused run had already killed the
session and dropped its manifest row, so the escalation it suggested could not find out where
the session had been: "could not tell which worktree it was in — nothing removed", with the
worktree still on disk. A kept reclaim now leaves the path in
`<fleet dir>/<socket>.<session>.reclaim-kept`, and the manifest row is read before it is
deleted.

### All of them at once

```bash
fleet-clean --finished         # who is finished and what each one frees, then who stays and why
fleet-clean --finished --go    # retire the finished ones
```

This is `fleet-stop --reclaim` for every finished worker of the fleet you are in, plus the
containers and volumes that are provably its own (what proves it is below). Without `--go` it changes nothing. With it, they
go one at a time, each judged again right before. One that fails does not stop the rest: the
output names what remains of it and the command exits 1.

**Finished** means all of this:

- its PR merged; or its PR was closed and every commit is still on the remote; or all of its work
  is in the integration branch already;
- nothing uncommitted or untracked, and no commit made after the PR ended;
- it is not working, not waiting on a question or a permission, has nothing typed, queued or
  scheduled, and runs no job of its own that is not a [lease](ORCHESTRATION.md);
- nobody else is in the folder, awake or asleep, in any fleet of any profile.

Whatever cannot be told keeps the worker, with the reason. If GitHub does not answer, only work
that git itself can see in the integration branch counts, and the output says so.

**It never takes a worker for being idle.** One with no commits and no PR may be waiting for your
answer, and nothing on disk says so. Those are listed apart as *nothing to show*, each with its
size and the command that takes it by hand.

**To keep a worker, lock its worktree.** That is the only pin, and the reason you give is printed:

```bash
git worktree lock --reason "kept for the demo" ../acme-api-demo
git worktree unlock ../acme-api-demo
```

If every worktree of a fleet is locked, nothing is retired, and each line says why. The plain
`fleet-clean` keeps a locked one too.

**Containers.** A container goes when its compose folder, a bind mount or its working
dir is inside the worktree and none of them points anywhere else. A running one is stopped first. A
container that only has the worktree's *name* is listed and left. Nothing is ever pruned.

**Volumes.** That no other container mounts a volume does not make it the worktree's:
`docker compose down` in the main checkout removes that stack's containers and leaves its data. So
one goes only when no other container, running or stopped, mounts it **and** it is one of these:

- it has no name (docker labels those itself);
- compose made it for this worktree alone: its project is the one compose names after the
  worktree's own folder, its name is the `<project>_<volume>` compose gives by default, and no other
  checkout, stack or compose file it can see gives or sets the same names.

Every other volume is left and listed, with the reason and the `docker volume rm` that takes it by
hand. That covers one that is `external`, has a fixed `name:`, belongs to a project named with
`COMPOSE_PROJECT_NAME` or a top-level `name:`, comes from a compose file in a subfolder, is older
than the worktree, keeps its data on another driver or device, or that docker will not describe.
Look before you run the command: it may be the main checkout's database.

A database inside a shared server is never dropped: no lease records which worktree it belongs to.

**Who may run it.** The lead, or you, from the main checkout, on that fleet only. A session in a
linked worktree can run the dry run and is refused `--go`, even where workers can merge.

## When the disk is filling up

Worktrees and their containers are what fills a machine that runs a fleet, and a full disk is
found out in the worst way: a `fleet-spawn` dies in the middle of its checkout, with nothing
having said the space was going. So the machine says it once, before that.

**The limit is `~/.config/ghostfleet/disk.warn-gb`:** one number, in GB, for the whole machine.
No file means 10, and `0` turns the warning off (a spawn that would not fit is still refused).

```bash
echo 25 > ~/.config/ghostfleet/disk.warn-gb    # warn under 25 GB free
echo 0  > ~/.config/ghostfleet/disk.warn-gb    # never warn
```

Every fleet's governor looks, and between them they look once a minute, at the volume each
registered project is on (one `statfs`; on macOS that is the data volume, not `/`). Under the
limit:

- **one lead gets one need-you row**, in its inbox: the free space and up to five things that
  could go, largest first, with sizes. It goes to the running lead with the most to free, and it
  stays pinned there until there is room again;
- **the owner gets one push for the machine**, not one per project, profile or governor, and one
  card in the phone's Queue, under *All*. It goes out even while you are at the keyboard, since
  nothing on the desk says it.

It is said again only after the space has come back to 1.2 times the limit and gone under it
again, or after it has fallen to half of what the last warning said. The state is in
`~/.config/ghostfleet/disk/`; deleting that directory only makes it warn afresh.

**What it names is `fleet-clean`'s answer** (`fleet-clean -s <socket> --list` prints it bare,
and like every run without `--go` it removes nothing), less anything that could lose work: a tree
with uncommitted or unpushed changes, one with a live or asleep session, a locked one, one whose
branch got commits after its PR merged. One that is taken up while the warning is open goes off
the list. Containers and volumes are named only when they are provably one of those worktrees' own,
by the same rules as [`fleet-clean --finished`](#all-of-them-at-once), so one that would be left is
not counted. Sizes are measured only when a warning is about to be sent, one at a time at
low priority, 20 seconds each at most; one that took longer says *not measured*. **The warning
removes nothing**, and neither does the card.

**A spawn that would not fit is refused before it makes anything**: no branch, worktree, lease or
session. What it needs is the size of the repo's tracked files plus 1 GB to work in.
`node_modules` is not counted, because it is linked rather than copied. The refusal says what is
free, what is needed and what to run to see what can go. `fleet-spawn --ignore-disk` starts it
anyway (`ignore_disk` on the MCP tool). The phone's New session sheet shows the same words. A
spawn into a folder that is already there (`--reuse`) checks nothing out and is never refused.

For a test or a slow disk: `CLAUDE_FLEET_DISK_EVERY` (seconds between looks, 0 = off) on the
governor, `CLAUDE_FLEET_DISK_DU_S` (seconds for one size).

## The context ceiling

**Every session ghostfleet starts gets a 300k-token context ceiling.** Masters and workers alike
get it, through every route: spawn, the grid, wake, resume and restart. All of them start the
session through `bin/claude-here`, which exports `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000`. Claude
Code then compacts the conversation once it nears that size, instead of near the model's 1M window.

**Why.** Each call re-reads the whole context from the prompt cache, so a long session costs more
on every call it makes. One busy fleet was measured over 13 days (146 sessions, 68k model calls):

- 83% of the token cost was cache reads.
- The average call carried 420k tokens.
- 54% of the spend was on calls at 500k+, and 30% on calls at 700k+.
- Sessions only compacted near 965k.

**How it behaves, measured on scratch sessions:**

- A 300k window is 280k after Claude Code reserves 20k for output.
- The compaction threshold works out to about 238k. A 172k session did not compact under it.
- A 334k session compacted before its next call. That compaction cost one summary pass (334k
  read, under 1k written), and the call after it read 14k tokens instead of 334k.

Two other variables look like they do the same job and don't:

- `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` leaves the window at 1M, so the UI's "% left" stays wrong. It
  is also a test override that forked agents ignore.
- `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` is only the size floor for idle compaction, and a
  server-side flag decides per account whether idle compaction runs at all. In a test on an
  account with the flag on, two idle 172k sessions were left 58 minutes; neither compacted, even
  with the floor at 100k. So masters get the same ceiling as workers.

**Changing it.** Set it per project:

```bash
fleet-project set acme-api context-window 400k     # or 0.5m, 450000
fleet-project set acme-api context-window off      # no ceiling: the model's whole window, as before
fleet-project set acme-api context-window default  # drop the override
fleet-project get acme-api                         # what it resolves to, and from where
```

That writes `<fleet dir>/<socket>.context-window`. To change the default for every project, put
one value in `~/.config/ghostfleet/context-window`. A project's own file beats it, and the
built-in 300k comes last.

A few rules apply to the values:

- Below 200k the value is raised to 200k. Claude Code does not compact ahead of time under that
  size.
- Above 1M the value is held at 1M.
- A bare number under 1000 (`300`) is refused rather than read as 300 tokens.
- A file that doesn't parse is skipped with a warning, not treated as `off`.

Workers can't change it: the guard that stops a worker from loosening its own limits blocks every
`fleet-project set`.

**It applies when a session starts.** A running session keeps the window it started with until
its next start: wake, restart, or the grid's reopen. To move a whole fleet now, restart its
sessions.

**If you exported `CLAUDE_CODE_AUTO_COMPACT_WINDOW` yourself, your value wins.** ghostfleet marks
the values it sets itself (`CLAUDE_FLEET_CONTEXT_WINDOW`). An inherited value with that mark is
recomputed for the project at hand. That matters because a lead that starts another project's
fleet would otherwise pass its own ceiling to that fleet.

**Did it work?** Ask the meter, over the weeks before and after the change:

```bash
fleet-meter --context --until 2026-11-02     # before
fleet-meter --context --since 2026-11-02     # after
```

It prints:

- the share of spend and calls in each context-size bucket (`<200k`, `200-300k`, `300-500k`,
  `500-700k`, `>=700k`);
- the compactions, with the median size each one cut from (about 250k once the ceiling is in
  force, about 965k before);
- turns, calls and spend by what started each turn: a person, a `[fleet]` nudge, a task
  notification, or a ledger gate.

Like the rest of `fleet-meter` it prints counts and digests, never content. Spend is priced at
list price per model; `--json` also carries the raw token counts per bucket, so you can re-weight
them with your own prices. It reads the corpus of the profile it runs under
(`$CLAUDE_CONFIG_DIR/projects`), or `--corpus DIR`.

## A model for each kind of task

A worker spawned without `--model` runs on the account default. In one busy fleet over 13 days
(146 sessions), that meant every worker ran on the most expensive model. That included workers
that only read a diff, watched CI, wrote docs or put a video together. One verifier was 4.6% of
the fleet's spend on its own, and two video workers came to about 5%.

So a lead can say what kind of task a worker has, and the project can map each kind to a model:

```bash
fleet-project set acme-api model-verify sonnet     # read a PR or a diff and report
fleet-project set acme-api model-ci haiku          # watch or fix a pipeline
fleet-project set acme-api model-docs sonnet
fleet-project set acme-api model-video sonnet
fleet-project set acme-api model-verify default    # drop the entry: the account default again
fleet-project get acme-api                         # every kind, and what it maps to

fleet-spawn verify-142 --kind verify --prompt "…"  # starts on sonnet
fleet-spawn fix-auth --kind build --prompt "…"     # no entry for build: the account default
```

The kinds are `verify`, `ci`, `docs`, `video` and `build`. A model is an alias (`sonnet`,
`haiku`) or a full id (`claude-opus-5-5`). Any other kind is refused, and so is a value that
can't be a model name.

**Nothing changes until you set an entry.** A kind with no entry starts on the account default,
exactly like a spawn without `--kind`. A spawn without `--kind` never reads the map. Setting
one kind changes that kind only, in that project only.

**An explicit `--model` always wins** over the map.

**Claude workers only.** Model names are vendor-specific. A worker on another agent
(`--agent opencode`) keeps its kind in the record and starts on that agent's own default.

**Where it shows.** `fleet-spawn` prints which model the kind got and why. The kind is saved as
the manifest's seventh column, and `fleet-worktrees` puts it in front of ASKED, as
`[verify] <the task>`. The map is stored as `<fleet dir>/<socket>.model-<kind>`, one model name
per file, and a worker reads it when it is spawned. Workers can't change it, because the guard
blocks every `fleet-project set` from a worker.

## A thinking level for one session

Claude Code reads its thinking level from the profile's `settings.json` when a session starts, and
that is one value for every session. `/effort high` typed in a session saves high as the default for
all of them. So the fleet passes a level of its own, as `--effort`, when it starts a Claude session,
and the settings file stays as it is:

```bash
fleet-spawn fix-login --effort high --prompt "…"          # this worker (MCP: effort)
fleet-project set acme-api effort medium                  # the project's sessions, master excepted
fleet-project set acme-api master-effort high             # the project's master
fleet-project set --profile work master-effort high       # every master of the profile
fleet-project set acme-api master-effort default          # drop one: the next one below counts
fleet-project get acme-api                                # both, and where each comes from
```

The levels are `low`, `medium`, `high` and `xhigh`. Any other word is refused, and a spawn with one
makes no worktree and no session.

**What a session starts on**, highest first:

| source | set by |
|--------|--------|
| the session's own, `<fleet dir>/<sock>.<session>.effort` | `fleet-spawn --effort` |
| the project's: `<sock>.master-effort` for its master, `<sock>.effort` for the rest | `fleet-project set <project> master-effort` / `effort` |
| for a master, the profile's: `master-effort.default` | `fleet-project set --profile <p> master-effort` |
| nothing: no `--effort` is passed | Claude Code's own `settings.json` |

A master never takes the project's `effort`. A session keeps its own level through a sleep, a wake, a
restart, a reopen and a rename, and `fleet-stop` clears it. A level is read when a session starts, so
setting one does not change a session that is running. A file that holds no level is ignored with a
warning. Claude sessions only: `--effort` with another agent is refused.

## Standing rules, roles, and an exact checkout

Three things a lead used to put in every brief by hand, and that went wrong when one brief left
them out. Over four months of one owner's leads, about two hundred messages re-typed the same
rules into brief after brief, and a rule left out of one brief was broken by that worker. About
sixty more were about a worker on the wrong checkout ("your worktree is at origin/main, not the
PR"), each one noticed after the worker had built on it.

**Standing rules.** A project keeps its rules in one place, and `fleet-spawn` adds them, numbered,
under the brief of every worker it starts in that project:

```bash
fleet-project rules acme-api add "Acknowledge the brief with fleet-ack before anything else."
fleet-project rules acme-api add "Never merge #396; it is the owner's."
fleet-project rules acme-api            # show them, numbered
fleet-project rules acme-api rm 2       # by the number show gives
fleet-project rules acme-api edit       # your $EDITOR, one rule per line
```

They live in `<fleet dir>/<socket>.rules`, beside the project's other settings, and not in the
repo: they are the owner's operating rules for this machine's fleet ("never merge #396" is about
this week, not about the code), and a repo can be public. A line that starts with `# ` is a
comment; `#396 stays open` is still a rule. The grid's settings page (`,` on Projects) has a
RULES column with the count, and space on it opens the editor.

**A rule changed later applies to new spawns only.** A brief is read once, so the running
workers keep the brief they were given. Every command that changes a rule says so; `fleet-send`
a running worker the change if it must reach it now.

**Roles.** `fleet-spawn --role <role>` (MCP: `role`) adds that role's text under the brief and
records the role on the session:

| role | its text says |
|------|---------------|
| `implementer` | nothing: it is the default, and a project with no rules sends the brief exactly as before |
| `verifier` | read-only: no edit, commit, push or merge, nothing destructive; name the SHA, report PASS or FAIL against it, criterion by criterion |
| `gate` | run exactly the checks the brief names and nothing else; report each as PASS or FAIL against the SHA with the command; take a lease with `fleet-lease` first, once that command exists |

A project can replace a role's text with its own: `fleet-project role acme-api verifier edit`
(or `set "<text>"`), and `default` goes back to the built-in. `fleet-project role acme-api`
lists the three and where each text comes from.

The role is recorded as `<fleet dir>/<socket>.<session>.role`. A missing marker means
implementer. `fleet-rename` moves the marker and `fleet-stop` removes it. Code that needs it
reads it with `lib/roles.mjs` (`roleOf`, `isReadOnlyRole`), or from a shell with
`node lib/roles.mjs of <fleet dir> <socket> <session>`.

A worker can read the rules, the role texts and its own role. It can't change any of them: the
guard refuses those commands and file writes from a linked worktree, the same way it refuses
`fleet-project set`.

**An exact checkout.** `fleet-spawn --at <ref|sha|pr:N>` (MCP: `at`) puts the worktree at exactly
that commit:

```bash
fleet-spawn verify-396 --role verifier --at pr:396 --prompt "…"   # the PR's head
fleet-spawn fix-totals --at origin/staging --prompt "…"           # fetched first, never stale
fleet-spawn bisect-1 --at 3f2a9c1 --prompt "…"
```

The ref is resolved to a full SHA once, before anything is created. A remote ref is fetched
first, and so is a SHA this clone has not seen. `pr:N` asks `gh pr view N` for the head and
fetches `refs/pull/N/head`, which also covers a PR from a fork. The branch (`--branch`, default
the worker's name) is cut from that SHA. If the branch already exists at another commit, the
spawn refuses before creating anything.

Then, just before the session starts, the spawn asks git in the worktree where HEAD is. If HEAD
isn't the asked SHA, it refuses with both SHAs and starts nothing. This also catches a
`.ghostfleet/post-create` that checks something out. Just before the brief is sent, the check
runs once more. If the agent's own start moved the tree, the brief is held back and the lead's
inbox gets a row with both SHAs. The brief tells the worker which commit it is on. `--at` is
used instead of `--from`, never together with it.

## Two ways to register a project, and what each one costs

A project's `path` (2nd column of the projects file) is read as **either** the repo
itself **or** a container of checkouts, and three places have to work out which:

| | reads it as | when the path is a repo | when it's a container |
|---|---|---|---|
| `enter_master` (`bin/ghostfleet`) | where master opens | the repo | `<root>/<name>`, else a child repo, else the root |
| `mainRepo()` (`bin/fleet-grid.mjs`) | where `w` runs `fleet-spawn` | the repo | `<root>/<scope>`, else a child repo, else the root |
| `route_to_owner` (`bin/fleet-spawn`) | which fleet a worker joins | matches the repo | matches the repo's **parent** |

They used to *contradict* each other. `route_to_owner` only ever matched the parent, so
pointing the path at the repo — which is what `mainRepo()` wants — meant owner-routing
found nothing and the worker kept whatever socket was ambient. Satisfying one broke the
other. It now looks for both, the parent and the repo itself, so both conventions route.

**One repo can have two owners**, registered under two profiles or as a repo inside another
fleet's container. A caller whose own fleet is one of them keeps the worker. Only a caller
that owns neither path is moved, to the first owner found, parent before repo.

**Point it at the repo** when the project *is* one repo. Every step above is then exact,
and nothing has to guess.

**Point it at the container** when the project is genuinely several clones (one project
here is four) — that's the only path that can name them all, and `fleet-worktrees` needs it to
see every clone's worktrees. Two things to know when you do:

- **Name the main checkout after the project.** `<root>/<name>` is step 2 for
  `enter_master` and `checkoutOf()`; `mainRepo()` uses `CLAUDE_FLEET_SCOPE` for that
  step, which every real caller sets to the project name — but its fallback is derived
  from the *socket*, and a non-work profile's socket carries its profile
  (`cf-personal-scratch` → `personal-scratch`), which is nobody's directory. So a
  hand-run `fleet-grid.mjs cf-personal-scratch --plain` skips step 2.
- **Step 3 is a scan, and a linked worktree is a repo too.** It used to return whatever
  `readdir` yielded first, and on a container root that was a *worktree* — whereupon
  `fleet-spawn`, run there, correctly refused to spawn a worker from inside a worktree,
  and the create failed for a reason nothing on screen explained. The scan now sorts and
  prefers a real checkout (a `.git` **directory**; a worktree's `.git` is a file). Check
  what it picked with `fleet-grid.mjs <socket> --checkouts`, which prints `main repo:`.

## Putting a worker on a specific fleet

`fleet-spawn` picks the fleet in this order, and both directions exist on purpose:

1. **`-s <socket>`** (or `CLAUDE_FLEET_SOCK_FORCE`) — an explicit socket wins, and is
   also *pinned*: `route_to_owner` leaves it alone.
2. **`$TMUX`**, when it names a `cf-*` server — the live tmux server the caller sits in.
3. **`$CLAUDE_FLEET_SOCK`**.

`$TMUX` beats the env var because the env var goes stale: a long-running
`--resume`/`--fork` Claude carries whatever socket its earlier context exported, while
the server it is actually sitting in cannot be out of date.

The explicit override beats `$TMUX` because **`$TMUX` is inherited**, and a program a
fleet session launched is not "in" that fleet in any useful sense. Measured: `vhs`,
started from a fleet session to record `ghostfleet demo`, handed the recorded shell the
*recorder's* socket — so the grid on screen created a worktree and the worker went onto
the recorder's fleet. Nothing errored. The grid drew the new worktree as
`· FREE — no session yet`, because the session was real and simply on a socket that grid
never reads. The grid now passes `-s` for its own `w` creates; `env -u TMUX` still works
and is still worth having in a recording script.

Cross-project spawns from a lead (`fleet_spawn` with `project:`) deliberately *don't*
pass `-s`: they run `fleet-spawn` inside the target's checkout and let `route_to_owner`
find the fleet, which is the mechanism that makes targeting work at all.

## The mod: Claude reporting on itself (Claude Code 2.1.287+)

Everything above reads a Claude session from **outside**: a regex over its pane for "is
it working", its status bar for the 5h budget, a shell hook that fires on five events and
guesses the rest. Most of the fleet's status bugs came from there: a 56-column pane that
drops the spinner's timer, a leftover login line read as a spinner, a governor log full of
`no budget reading this tick — no pane carries the 5h figure`.

`mods/ghostfleet` is a Claude Code **mod**: a plugin of function hooks that runs inside
every Claude session and reports from there. It does three things:

| | from | written to |
|---|---|---|
| **state** | `turn.start` → `working`, `turn.complete` → `ready` (`interrupted` on Esc), the permission dialog → `need-you` (the engine's `tool.check` verdict is `ask` on a real call), the call resolving → `working` again | the session's status record, `<fleet dir>/<session_id>.json`, merged beside the shell hook's fields as `source: "mod"`, `state`, `turnId`, `mod: { pid, hb }` |
| **budget** | `session.measure`: the engine's own context and rate-limit figures, pushed after each turn | the same record, `usage.limits.five_hour: { pct, resets }` |
| **`/fleet`, `/inbox`** | `fleet-list` and `fleet-inbox`, run as processes | the transcript, **without starting a turn**, mid-turn too |
| **ledger** | `prompt.submit` (every message, mid-turn ones too, and the note it carries), the row the conversation keeps of a message (`session.append`: which turn read it), `tool.call` (`ledger_close`, `ledger_drop`, `ledger_add`) and `turn.complete` (the turn's text) | `<fleet dir>/<session_id>.ledger`, the record's `ledger: { open, promises, oldest_at, judge_failing? }`, a row above the prompt; see "The request ledger" |
| **peek** *(experimental)* | the prompt box's `[Image #N]` (`prompt.edit`, and a look every 500 ms), the sent prompt's, and the pointer on them | a chip row above the prompt and a preview on hover; a paste the engine kept no copy of is written once into `ghostfleet-peek/` in the session's temp folder. See "Pasted pictures on hover" |

**Who believes it.** The grid (and so the phone), the push/digest scan and `fleet-list`
take the mod's `state` over the pane while it is still being written: the pid that wrote
it is alive and its once-a-minute heartbeat is under 150 s old (`lib/mod-status.mjs`).
Otherwise (a crash, the plugin off, an older Claude, any other agent) they do exactly what
they did before. `fleet-grid.mjs --json` says which on every card (`status_from: "mod"` or
`"pane"`). The governor takes the highest 5h figure whose window has not reset yet, from
any record in the profile's fleet dir, and names it in its log:

```
[fleet-governor 09:14:02] budget 37% (healthy) — from the mod: master, read 40s ago, window resets 13:00
```

With no such figure it scrapes the panes as before.

**What it cannot see.** `classic.PermissionRequest` and `classic.Notification` never
reach a user-installed mod on this Claude build (the debug log says they are `bypassed by
cc-plugin-sec-default`), which is why the dialog is read from `tool.check`. That verdict
cannot tell a person's dialog from **auto mode's** classifier, and a hook cannot read the
permission mode, so in auto mode a classified call reads `need-you` until it resolves.
Bypass mode is unaffected: its verdict is `allow`. A hard rate limit has no event either.
The grid reads it from the 5h figure the mod writes (`limit` at 100%).

**`/inbox` and the model.** A command's output is a transcript row the model reads as well
as you. For `/inbox` that is the point: it marks the rows seen exactly as `fleet-inbox`
does, so if the model could not read them they would be gone from the one place it looks.

**Installing it.** `install.sh` runs `fleet-mod install`, which adds the runtime
(`~/.local/libexec/ghostfleet`, itself a marketplace) and installs `ghostfleet@ghostfleet`
at user scope into every profile the hooks are wired into, after backing up each one's
`settings.json` and plugin registries. It is idempotent, and does nothing on a Claude
without mods. See what it would do first:

```bash
fleet-mod install --dry-run     # every backup and `claude plugin` command, per profile
fleet-mod status                # where each profile stands
```

**Deploying a change.** A marketplace that is a folder is read **in place**:
`claude plugin list` shows `Read from: ~/.local/libexec/ghostfleet/mods/ghostfleet`. So
`cf-sync` is the whole deploy, as for every other file: a new session loads the new mod,
a running one picks it up on `/reload-plugins`. No version bump, no reinstall.

**Sessions that predate it.** A running Claude keeps the plugins it started with, so an
install reaches only sessions started after it; the rest are still read from their panes.
`fleet-mod reload` brings them onto it, across every fleet and every profile:

```
$ fleet-mod reload                 # the plan; changes nothing
SESSION              PROFILE         VERSION  STATE    ACTION
cf-acme-api/master   ~/.claude       2.1.284  ready    restart
cf-acme-api/api-fix  ~/.claude       2.1.292  idle     reload
cf-acme-web/master   ~/.claude-work  2.1.292  working  skip: busy
cf-acme-web/scratch  ~/.claude-work  ?        -        skip: not claude (codex)
cf-toolbox/master    ~/.claude       2.1.292  ready    already on mod
cf-toolbox/docs-pass ~/.claude       2.1.292  ready    reload: stale mod
$ fleet-mod reload --apply         # one at a time, each read back before the next: ✓ / ✗ why
```

- **reload**: `/reload-plugins` typed into the session. No turn starts, and on a new
  enough Claude the mod is loaded and writing its record within a couple of seconds.
- **restart**: a process older than 2.1.287 cannot run the mod whatever is on disk, because
  it keeps the version it started with. On 2.1.284, `/reload-plugins` reads the plugin as
  enabled and then refuses its hooks (the debug log: "hooks modules are not turned on for
  installed plugins in this process"), with nothing in `/plugin`'s Errors tab. So it is
  relaunched on the current binary by `fleet-restart`'s by-id path, the same conversation,
  never `--continue`. A session whose conversation cannot be established is left alone
  with the reason.
- **Only an idle session with an empty input box is touched.** A turn running (or a
  background command that will start one), a permission dialog, a question waiting on you,
  something half-typed, a pane with no input box drawn: each is listed with why, and left
  as it was. Neither is the session running the command.
- **stale mod**: on the mod, but not on the code the runtime holds now. A deploy is a
  `cf-sync` with no version bump, so every session reports the same `v`; each one's record
  says instead which code its process loaded (`mod.code`, a digest of the mod's hooks
  folder taken at its first session start), and `fleet-mod reload` compares that with the
  runtime's copy. One that names its code is sent `/reload-plugins` through its own
  delivery (`fleet-send`), which runs it once; one that names none is from before either
  existed, and has it typed. `fleet-mod status` says how many sessions are behind.
- **One at a time.** Each session is acted on and read back before the next is touched, so
  a reload that goes wrong does so once, in front of you.
- **Done means the record says so.** Each session gets 15 seconds to write `source: "mod"`
  from a live process after the action (for a stale one, with the runtime's code); otherwise
  it is ✗ with what its pane, or fleet-send, said.

`--only <sock>[/<session>]` narrows it to one fleet or one session; `--reload-only` never
restarts. The running version comes from Claude's own note about the process
(`<profile>/sessions/<pid>.json`), or failing that the newest `version` in its transcript.
`install.sh` says how many sessions predate the mod when there are any.

**Seeing it loaded.** In a session, `/plugin` lists it as `1 mod active · ghostfleet`.
`claude plugin list` shows it `✔ enabled`. A card whose `status_from` is `mod` is the
proof that matters. `CLAUDE_FLEET_PANE_BUSY=off` turns the pane regex off for a grid run,
so a card that still goes `working` → `ready` got that from the mod and from nothing else.

**Turning it off.** `/plugin disable ghostfleet@ghostfleet` in one profile;
`fleet-mod uninstall` everywhere (it backs up first, too); `CLAUDE_FLEET_MOD=off
./install.sh` to install without it. The fleet then reads Claude from outside, as before:
the heartbeat stops and within 150 s every reader falls back to the pane.

**It is code that runs with your permissions**, inside every Claude session in those
profiles, so it is kept small enough to read (`mods/ghostfleet/hooks/register.js`) and
does very little. It makes no network calls. Its one model call is the ledger's judge (see
"The request ledger" below): a small model, once per answered turn per ten open items (or per ten questions
open for the person, three calls at most, when they wrote something), and
only when something is still open after the agent closed what it finished;
`CLAUDE_FLEET_LEDGER=off` removes it. Its observers
(state, budget, the band) fail open: one that throws or overruns is skipped by the engine and
the session carries on as if the mod were not there. Its guards fail closed (see "The
guards" below). Every file and process call is bounded, so a stalled disk cannot hold a turn
open. What it touches, as `claude plugin validate` reads it:

```
$ claude plugin validate mods/ghostfleet
  ❯ ./register.js hooks: session.start, turn.start, turn.step, turn.complete, tool.check, tool.call, session.end, session.measure, command.run{command=fleet}, command.run{command=inbox}, tool.call{tool=Bash}, tool.call{tool=/"^mcp__"/}, ui.render{component=AbovePrompt}, prompt.submit, session.*{door=delivery|prompt}, command.run{command=ledger}, tool.call{tool=mcp__ghostfleet__ledger_close}, tool.call{tool=mcp__ghostfleet__ledger_drop}, tool.call{tool=mcp__ghostfleet__ledger_add}
  ❯ ./register.js answers its own command: command.run{command=fleet}
  ❯ ./register.js answers its own command: command.run{command=inbox}
  ❯ ./register.js answers its own command: command.run{command=ledger}
  ❯ ./register.js gating hook without .catch: tool.check
  ❯ ./register.js gating hook without .catch: tool.call
  ❯ ./register.js gating hook with .catch: tool.call{tool=Bash}
  ❯ ./register.js gating hook with .catch: tool.call{tool=/"^mcp__"/}
  ❯ ./register.js gating hook without .catch: prompt.submit
  ❯ ./register.js gating hook without .catch: tool.call{tool=mcp__ghostfleet__ledger_close}
  ❯ ./register.js gating hook without .catch: tool.call{tool=mcp__ghostfleet__ledger_drop}
  ❯ ./register.js gating hook without .catch: tool.call{tool=mcp__ghostfleet__ledger_add}
  ❯ ./register.js calls: $.clock.after (via startState), $.clock.every (via deliveryStart, startBand, startState), $.clock.now, $.clock.sleep (via bounded), $.command.register (via ledgerStart, startCommands), $.env.get (via fleetDir, identity, jarvisDir, ledgerConfigOf, mergeGuard, registeredProject), $.fs.exists (via maybeJarvis, readLedger, registeredProject), $.fs.list (via childBranches, deliverTick, deliveryStart, mergeGuard, refresh, registeredProject), $.fs.read (via childBranches, childrenOf, maybeJarvis, readLedger, readRecord, readTeamRecords, refreshPrs, registeredProject), $.fs.write (via applyLedger, applyPatch, writeSpool), $.model.complete (via judgeTurn), $.process.run, $.prompt.submit (via deliverTick, judgeTurn), $.session.cwd (via answerGuardBash, mergeGuard, refreshPrs), $.session.id (via applyPatch, deliveryStart, ledgerPath, ownRecord), $.session.messages (via judgeTurn), $.session.root (via mergeGuard), $.session.surfaces (via judgeTurn), $.session.turns (via startS… [+117 chars]
  ❯ ./register.js env writes: nothing
  ❯ ./register.js env reads: CLAUDE_CONFIG_DIR, CLAUDE_FLEET_DIR, CLAUDE_FLEET_JARVIS_DIR, CLAUDE_FLEET_LEDGER, CLAUDE_FLEET_LEDGER_GATE, CLAUDE_FLEET_LEDGER_MODEL, CLAUDE_FLEET_LEDGER_PROMISES, CLAUDE_FLEET_SLOT, CLAUDE_FLEET_SOCK, CLAUDE_JOB_DIR, HOME, TMUX, TMUX_PANE
  ❯ ./register.js state writes: ghostfleet.band, ghostfleet.ledger
  ❯ ./register.js state reads: ghostfleet.band, ghostfleet.ledger

✔ Validation passed
```

The first three "gating hook without .catch" lines are the observers, and are deliberate: a
hook there with no `.catch` fails open, which is right for one that only reads what `next(e)`
returned and hands it back unchanged. The last three serve the ledger's own tools: a failure
there fails the agent's `ledger_close` call and nothing else, and the item stays open for
the judge. The two "with .catch" are the guards, whose handler
refuses.
`claude plugin test mods/ghostfleet` runs its hooks against the engine.

### The lead's band

A master, and a sub-lead (a worker with children), draws its team above the prompt:

```
3 workers · 1 working · 1 need you · 2 PRs green · 1 red
```

- **Who is on the team.** master: every session on its socket but itself and the terminal
  tabs. A sub-lead: its children (`<sock>.<child>.parent`). A worker without children draws
  nothing and starts no process for it; it becomes a band the tick after its first child.
- **Where the numbers come from.** The status records in the fleet dir, read every 5 s (a
  record is reread only when its mtime moved), the mod's `state` while its heartbeat is
  fresh and the shell hook's `status` otherwise, and `tmux list-sessions` for who is alive.
  PRs come from `gh pr list` every 2 minutes. master's are the open PRs from a branch its
  manifest names, so a finished worker's green PR still counts; a sub-lead's are the ones
  into its own branch. `PRs ?` means gh did not answer, never zero.
- **Narrow panes.** Words shorten first, then `need you` moves to the front, then only the
  essentials stay: `1 need · 1 busy · 4w` at 28 columns, `1!` at the very end.
- **A held wake** is a row of its own above the team's, while the fleet holds a wake for this
  session because its input box never read empty
  (see [A wake the input box keeps out](#a-wake-the-input-box-keeps-out)).
- **Cost.** No turn, no model call. A redraw happens only when what the line says changes.

### The guards

The fleet's refusals used to live only in shell hooks and inside commands, and a shell hook
can only fail **open**: one that cannot find jq exits 0 and the call goes ahead. The mod
puts the same refusals in front of the tool as `tool.call` hooks, each registered with a
`.catch` that answers `deny`. If a guard throws, gets no answer, or runs out of time, the
call is **refused**, with the reason:

| guard | refuses | how it decides |
|---|---|---|
| Jarvis has no terminal | Bash commands the old confirm-list could act on, and every `fleet_*` call of an ordinary server, from Jarvis's master (docs/jarvis.md "What it can do, and what it cannot") | `lib/mod-gate.mjs` asks what the MCP door and `hooks/jarvis-guard.sh` ask: is this Jarvis's fleet, and is it on |
| a worker does not merge its own PR | `gh pr merge`, the REST and GraphQL merges, any `merge_pull_request` MCP tool, and a worker changing its own boundary, from a linked worktree. Judged on what the command runs: the arguments of `fleet-ack`, `fleet-send`, `fleet-ledger` and `git commit` are data, so a message may name a merge; one chained after it, or inside its `$(…)` or backticks, is still refused | the rule from `hooks/fleet-guard.sh`, ported (`mods/ghostfleet/hooks/guard-shape.js`; the suite holds the two to the same verdicts) |
| an agent does not approve another agent's tool call | an approving key from `fleet-answer` (Bash) or `fleet_answer` (MCP) into a permission dialog | `fleet-answer --check`: fleet-answer's own decision, sending nothing |
| an agent does not change another session's permission mode | Shift+Tab, and ctrl+x, which starts Claude's own commands ("ctrl+x y" allows what the sandbox has just stopped), from `fleet-answer` or `fleet_answer`, with or without a dialog, in any spelling and as raw bytes in a text. `fleet-send` and `fleet-schedule` carry words only: they take every control byte but tab and newline out of a message before it is queued or pasted. "Agents can approve tool calls" does not lift it: the mode is your setting, not a tool call. `--human-approved` does | the same `--check` (lib/mode-keys.mjs) |

Same switches, same defaults: "workers can merge" and "agents can approve tool calls" (off),
per project or per session, and neither one changes anything for Jarvis. The shell versions stay
wired and are what guards every session without the mod: another agent, an older Claude, a
profile where the mod is off.

**What changes when a guard cannot decide.** The shell merge guard lets a merge through when
jq is missing, and when git cannot be asked. The mod refuses it: "this command could not be
checked, so it is refused (a guard fails closed)". For Jarvis only the commands the
confirm-list could act on are put to the gate (`gh`, `git`, `tmux`, `fleet-*`, Jarvis's files
and verbs, its own socket), so a broken gate refuses those and not every `ls`.

**One yes, one action, through two doors.** (Jarvis's confirm-list; nothing it can call reaches it
now, docs/jarvis.md "The confirm-list".) Where both the mod and an older door run (the
Bash hook, the MCP server), the same call is asked about twice: the mod first, the older door
after it. A pass at the mod's door leaves a single-use relay for that exact call, valid for
60 s, which only another door can take; the mod asking again is a second action and needs a
second yes.

**A scratch Jarvis.** `CLAUDE_FLEET_JARVIS_DIR` moves Jarvis's marker, its logs
and its on/off switch, `jarvis.enabled` (and nothing else) to another directory. Switched
off, every one of those readers answers "no Jarvis" — nothing is gated (docs/jarvis.md,
"Turning it on"). Every reader honours it: `lib/jarvis.mjs`,
`hooks/jarvis-guard.sh`, `bin/fleet-answer` and the mod. That is how its limits are
proven on a scratch fleet without touching the real marker.

**Where it runs among other mods** (Claude Code docs, "The order mods run in"): `PreToolUse`
hooks from managed settings run before every mod, and a block there is final. Then the
built-in `sec-default` guard and an organization's prepended mods, then mods a person
installs (this one), then the settings hooks of every other file, `hooks/fleet-guard.sh` and
`hooks/jarvis-guard.sh` among them. A profile signed in to a Team or Enterprise plan loads
`sec-default` even with no managed settings. It restricts mods that *approve* calls, and these
guards only refuse, so nothing changes there. An organization that sets
`allowManagedModsOnly` (or `allowManagedHooksOnly`) keeps the mod from loading; the shell
guards then do the work, as before the mod, and `allowManagedHooksOnly` turns those off too.

### Pasted pictures on hover (experimental)

*Off by default; `fleet-experimental enable peek` turns it on, `disable` turns it off. A running
session picks the switch up at its next turn end. Off means nothing: no row, no preview, the
prompt box is not looked at, and no picture is read.*

A picture pasted into Claude Code becomes `[Image #N]` in the prompt box and in the transcript,
and nothing there lets you look at it again. With `peek` on:

- **While writing**, a row above the prompt lists the draft's pastes as chips, followed by
  *hover to preview · click to open*. Pointing at a chip opens the preview; moving off closes it;
  a click opens the picture in the system's viewer (`open -a Preview` on macOS, `xdg-open`
  elsewhere). The row follows the box as you type, and a paste, which puts the placeholder in
  the box without an edit, is picked up within half a second. Typing closes a preview the row
  opened, and sending takes the row away.
- **After sending**, the `[Image #N]` on a sent prompt's first line and each `⎿ [Image #N]` row
  Claude Code lists under it take the pointer too, with the text left exactly as Claude Code drew
  it. A click on the first line's `[Image #N]` opens the viewer.

Both need the fullscreen layout (`"tui": "fullscreen"` in Claude Code's settings), because only
there does the terminal report the pointer. On the main screen the mod draws nothing.

**What the preview is**, first match wins:

| where | preview |
|---|---|
| Ghostty or kitty, **outside** tmux, here or over SSH | the terminal draws the picture itself (the kitty graphics protocol, the engine's `Image`), in a card above the prompt. The terminal is known by `TERM` (`xterm-ghostty`, `xterm-kitty`) or `TERM_PROGRAM`, which over SSH arrive only when forwarded. On this machine the terminal reads the file; over SSH it gets the PNG's bytes, since the file is on the other machine. |
| macOS, local (a fleet session in tmux included) | a borderless window by the pointer, with the picture's own pixels at the screen's scale: shrunk to 800 points and 70% of the screen at most, never enlarged. It never takes the focus or the pointer, stands over every window (full-screen spaces too), closes when the pointer leaves, and lives two minutes at most. It is a JavaScript for Automation program run by `osascript`, so nothing needs installing. It comes first on a Mac even inside tmux, where the terminal could draw the picture too. |
| **inside** tmux, the terminal you attached through is Ghostty, kitty 0.28+ or iTerm2 3.5+ (Linux, WSL, or a Mac over SSH) | the terminal draws the picture, as above, as PNG bytes through tmux's passthrough (`allow-passthrough on` in `tmux/cf.tmux.conf`). |
| anything else | a card of half-block cells (`▄`, two pixels to a cell) above the prompt. It works through tmux in any true-colour terminal, and shows a picture's layout rather than text you can read. There is no native window on Linux or WSL, and over SSH a window would open on the other machine. |

**Which terminal, inside tmux.** A session's own `TERM` and `TERM_PROGRAM` describe tmux, not
the terminal, and over SSH the terminal's name is not forwarded at all. tmux knows: it asks each
terminal that attaches for its version (XTVERSION) and keeps the answer as `client_termtype`,
which is what Claude Code reads too. So as each preview opens the mod asks tmux which client is
looking at the session's window. With two terminals attached, the one with the latest input
counts (the hover that opened the preview came from it). If that is Ghostty and the other is a
plain terminal, Ghostty shows the picture and the other shows the placeholder characters the
picture is drawn with. A preview opened from the plain terminal is cells in both.

**Start the session with your terminal attached.** Claude Code decides when it starts whether
pictures can draw through tmux, and does not ask again. A session started while no terminal was
attached to its fleet's tmux, which is how `fleet-spawn` starts a worker when nobody is looking,
never draws one. Neither a terminal attaching later nor a focus change makes it ask again. The
mod sees the engine draw the picture's alt instead, shows cells, and says why under the card:
*cells: started with no terminal attached*. Restart that session while you are
attached. Viewing through the stack screen is the same: the fleet's tmux sees another tmux
attached, not your terminal, and a picture does not get through the nested tmux, so the card is
cells.

**What goes to the terminal.** Inside tmux and over SSH the picture is always sent as PNG bytes,
never as a file name, because the terminal there cannot open this machine's files and would draw
a blank box. The bytes are at most 2 MiB decoded, which is the most the engine takes, and at
most 1600 pixels on the long side, which is the widest a card is drawn. A larger picture is
shrunk to 1600, then 1200, 800 and 400 pixels until it fits, never enlarged. Outside tmux on
this machine, the terminal reads the file itself.

A card in the terminal is drawn above the prompt, over the chips, whichever `[Image #N]` opened
it, and the transcript moves up while it shows: the prompt's slot clips anything drawn outside
it, and a card floated over the transcript is painted over by the rows after it.
`CLAUDE_FLEET_PEEK=cells` asks for the cells on a Mac or anywhere else. `=kitty` asks the
terminal to draw the picture, inside tmux and over SSH too, for a terminal tmux cannot name.
`=window` is honoured only where a window can open. If the window program ends without showing a
window, the rest of the session uses a card. If the engine draws the picture's alt, the rest of
the session uses cells, whatever `CLAUDE_FLEET_PEEK` says.

**What it reads.** Only the session's own pastes. First Claude Code's copy, under
`$CLAUDE_CODE_TMPDIR` (or `/tmp`)`/claude-<uid>/<project>/<session>/images/<N>.<ext>`, which must
be a regular file and not a symbolic link. Claude Code does not keep a copy of every paste, so
for one it did not, the mod writes the bytes once into `ghostfleet-peek/` beside that folder:
they come from the prompt as it is sent, or else from the transcript. Bytes that do not sniff as
PNG, JPEG, GIF or WebP are named as such and never shown or converted. Every read, write and
conversion has a time limit.

**What it needs.** Nothing on macOS: the window reads every format itself, and `sips` shrinks a
picture for the cells. PNG is decoded in the mod (`hooks/peek-shape.js` has its own inflate). On
Linux, JPEG, GIF and WebP go through ImageMagick (`magick` or `convert`), else `ffmpeg`. With
neither, the preview names the paste and says nothing here can shrink it.

### Delivering prompts through the mod

`fleet-send` used to deliver every prompt the way a person would: paste it into the pane's
input box and press Enter. That paste could land on a half-typed message, the Enter could
race the paste and never submit ("could not confirm submit"), and a prompt pasted into a
busy session folded into the running turn. For a Claude session whose mod is live,
`fleet-send` now hands the prompt to the mod instead. The mod submits it with
`$.prompt.submit({ text, asUser: true })` as a turn of its own, once the session is idle,
and records which turn it started. The composer is never touched.

| | paste (no mod) | mod |
|---|---|---|
| idle session | paste + Enter, confirmed by watching the box | handed over, submitted, confirmed by the turn's id (`fleet-send: → w1`) |
| a half-typed message in the box | the paste joins it | left exactly where it is |
| busy session | `queued #N`, drained after Stop | the same queue and drain, which hands each prompt to the mod (no waiting for an empty box) |
| `--now` | pasted into the running turn | **still the paste**: the API runs a plugin's prompt only once idle |
| `--reply-to` | armed by the next UserPromptSubmit | armed by the mod at the `turn.start` of that prompt's turn |

**Which sessions.** A believable mod record for that socket and slot (`lib/mod-status.mjs`),
whose `<session_id>.handoff/.ready` names the same process (`lib/mod-target.mjs`). A
phase-one mod that only reports, codex/opencode/agy/cursor, an older Claude, a disabled
plugin and a machine without node all get the paste, exactly as before — except a codex
that is mid-turn, which `fleet-send` hands to `codex queue` so it runs as a turn of its own
(since 2026-11-10, codex-cli 0.166.0).
`CLAUDE_FLEET_MOD_DELIVER=off` forces the paste for one call or one hook.

**The channel** is a spool directory per session, `<fleet dir>/<session_id>.handoff/`,
which the mod polls every 500 ms. Claude Code's own cross-session messaging was the
alternative. It needs a Claude session to send (`fleet-send` is also run by shells, codex,
opencode and the phone server), it cannot cross profiles, the target reads its messages as
a peer's words, and a message is lost if the mod reloads. A file has none of those
problems.

```
<id>.json      fleet-send left it: { id, text, reply? }
<id>.taken     the mod claimed it (a rename) while no turn was running
<id>.done      the receipt: { turnId } once its turn started, { ran } for a slash command
               that ran without starting one, or { dropped | error }
<id>.failed    a failed receipt nobody read within the hour, kept for fleet-inbox
<id>.revoked   fleet-send took it back unclaimed and pasted it instead
.ready         the pid of the mod process that delivers from here
```

Each step is a rename, so exactly one side owns an entry at a time. If the mod has not
claimed the entry within `CLAUDE_FLEET_MOD_CLAIM` seconds (default 3), `fleet-send`
renames it to `.revoked`. If the session went busy in that gap, the prompt is queued.
Otherwise it is pasted, with a note on stderr. If the mod claimed it first, the revoke's
rename fails, so a prompt is never both submitted and pasted. Receipts are kept for an
hour.

**A prompt may start with a slash command.** `fleet-spawn w1 --prompt "/some-skill redo the
settings page …"` runs `/some-skill` with everything after it as its arguments, exactly as if
it had been typed, and its turn is the one the receipt names. The host refuses a text
beginning with `/` as a plain prompt, so the mod runs it through `$.command.run` instead.
There is no escape for a literal leading slash. The host refuses `//x`, ` /x` and `/x` alike
as prompt text, so a `//` brief, a bare `/` or a path (`/tmp/log …`) is refused with a
message that says to reword it. A command that answers without a turn (a panel, a local
command) is receipted `ran`, and `fleet-send` prints `→ w1 (ran /cost; it started no turn)`.
The mod's own `/fleet`, `/inbox` and `/ledger` cannot be run this way: the host skips a
plugin's own hooks when it runs a command itself. Use `fleet-list`, `fleet-inbox` and
`fleet-ledger` instead.

**A session can start on a question of Claude's own**, before it has an input box: whether you trust
the folder, whether it may run with permissions bypassed, and since 2.1.354 "Make auto mode your
default permission mode?", which comes up when your own settings name a `permissions.defaultMode`
that is not `auto`. `fleet-spawn` does not type a brief into any of them. After three looks the lead's
inbox gets a need-you row with the question, and the brief goes in once it is answered. If it is still
up after three minutes, the brief is not sent and a failed row says so.

The last one is yours alone. Its highlight starts on Yes, and a Yes is written into your settings for
every session you start from then on, so every command that types into a session refuses while it is up:
`fleet-send`, `fleet-schedule`, `fleet-pause`, `fleet-model`, the limit resumer, and `fleet-answer` for
any agent, with "agents can approve tool calls" on as well. `fleet-list`, the grid, the app and
`fleet-inbox` show the session as needing you. Answer it in the session's chat in the app, or in its own
terminal. It does not come up at all with `"permissions": { "disableAutoMode": "disable" }` in your settings.

**One answer goes to one question.** Claude's and codex's permission questions take a number by itself. An
Enter sent behind it goes to whatever is on the screen by then: with two calls of one turn that both ask,
that is the second question, with its highlight on Yes. So `fleet-answer` sends the number, reads the pane
again, and presses Enter only if the same question is still there with that answer highlighted
(`lib/one-key.mjs` has what was measured, and which questions still want the Enter). The same goes for a second
`--key`. It ends with 6, and says so, when the same question is still up afterwards: the number may have been
taken a moment later, or the next question may ask for the very same thing. Read the pane before you answer
again. opencode's and cursor's questions have no numbers: use `--key Enter`, the arrows, or cursor's letters.

**A message is never the answer.** `fleet-send` reads the pane of a session that is not Claude before it types,
`--now` included. While a question is up, codex gets the message in its own queue, as a turn after this one. The
other agents have no queue, so it is refused with what they ask, and filed as failed for a sender that nobody
reads. Claude holds a question back while words are in its box, and its Enter sends the words. `fleet-schedule`
waits for the answer on every agent ([Scheduling a message](#scheduling-a-message)).
Claude's own menu at a usage limit is the exception: both commands, and the limit resumer with them, close it
with Escape first (`lib/limit-menu.mjs`). Typed there, a message was lost, and the send still said `→`. If the
menu will not close, the message is refused and filed like the rest.

**A delivery that fails is never silent.** `fleet-send` waits for the receipt, prints the
mod's error and exits 1, and removes a failed receipt once it has reported it. Two senders
have no reader for that output, so they file the failure as a `failed` row in the inbox of
the worker's lead: `fleet-spawn`'s deferred brief (also printed on the terminal
`fleet-spawn` ran in, when there is one) and the queue's drain. Any failed receipt still on
disk 30 seconds after it was written was read by nobody. `fleet-inbox` files it as a
`failed` row naming the worker, the opening words of the prompt and the error, then clears
it (`lib/handoff-sweep.mjs`).

**What stays the same.** Outputs and exit codes, the queue and its card count, the
`[fleet]` preambles, the nudges and their deferral (they still wait for an empty box,
because they may still be pasted), and the `.sent` log. The Jarvis delivery marker is now
written by the side that delivers: `fleet-send` when it pastes, and the mod, inside
Jarvis's own session, just before it submits. Either way a prompt the fleet delivered into
Jarvis's master never counts as the owner speaking, even when the sender's `HOME` is not
Jarvis's. The phone's prompts go through `fleet-send` as before.

**Only the addressed server's mod.** A record matches by socket name and slot, and a name
is not a server. The record's `pane` names the tmux server it runs on (`%N@<server pid>`),
and `fleet-send` passes the pid of the server it addresses, so a record of the same name on
another server is never handed the prompt. Without this, a fixture server under a test
run's own `$TMUX_TMPDIR`, reached with the caller's fleet dir, delivered into the live
session of that name.

**Who sent it.** Each `.sent` row carries a fifth field:
`from=<sock>/<session> cwd=<dir> by=<parent command>`. The session comes from `$TMUX`, and
is marked `env:` when it was only read from the environment. `-` means no fleet session.

**What became of it.** A sixth field gives the outcome. The row is written when `fleet-send`
exits, stamped with the time of the attempt, and the first five fields are where they were.
The values: `delivered` (a turn started, or the paste was seen to submit), `ran` (a slash
command that started no turn), `queued` (handed back to the queue, to run after the turn in
progress), `claimed` (the mod holds it and had not started it when `fleet-send` stopped
waiting), `unconfirmed` (pasted, and no turn was seen to start), `failed`. `attempted` means
the process exited 0 somewhere no outcome was named. A HUP, INT or TERM still writes the row;
only a SIGKILL loses it. Rows written before this change have five fields and mean
"attempted". One new failure gets a code: a prompt the mod could not submit (a hook dropped it, the
host refused it, a command that does not exist) exits 1 with `not delivered` and the
mod's own words. So does a paste tmux refuses, a message over 16 KB among them: no Enter is pressed.

**Seeing it.** The transcript labels a delivered prompt `Prompt from the ghostfleet
plugin`. The record's `turnId` and the handoff's `<id>.done` name the same turn.

### A queued prompt the drain could not finish

A prompt sent to a busy session waits in `<sock>.<session>.queue` until that session's Stop,
and the drain (`fleet-send --dequeue`) delivers it. The drain used to cut the prompt off the
queue *before* delivering it, and write it back through a `<queue>.<pid>.tmp` file when the
session answered busy. A drain killed anywhere in between dropped the prompt. One fleet's
directory held three such tmps, each one complete prompt, and nothing anywhere said so.

Now the prompt stays at the head of the queue until its delivery is confirmed, and only
then leaves. While it is out for delivery, `<queue>.sending` records how far the drain got.
A drain that finds that file left by a dead one decides from it:

| how far it got | what happens |
|---|---|
| nothing reached the session yet | the prompt is still the head, and is delivered next |
| it may have been typed in | it is **not** sent again, so a prompt never runs twice. It moves to `<queue>.<id>.indoubt` |
| the delivery is still running | the drain answers busy and tries again |

A prompt that the session refused after receiving it (the mod could not submit it), or that
tmux would not paste, also moves aside, to `<queue>.<id>.refused`, next to the `failed` row in
the lead's inbox. The old drain's `.tmp` leftovers are the third kind.

None of these is delivered on its own, because whether it is still wanted is the owner's
call. `fleet-inbox` lists every one at the foot of each call until someone settles it. Each
line gives the target session, how long ago the prompt was queued, its length in bytes, and
its id. It never shows the prompt's words:

```
stranded queued prompts (2) — out of the queue, so nothing will deliver them:
  master                     88 bytes  queued 9d ago — left by a drain that died — never delivered  [4242.tmp]
  acme-api                  412 bytes  queued 2h ago — its drain died mid-delivery — it MAY have been typed in already  [1793573730-76105-2291.indoubt]
  resolve: fleet-send -s cf-acme --requeue <session> <id>  (back to the head of its queue)
       or: fleet-send -s cf-acme --discard <session> <id>
```

`--requeue` puts the prompt back at the head of its queue, where it was, and delivers it
now if the session is idle. It skips any record that is already waiting, so a `.tmp` that
was only a copy adds nothing. For an `.indoubt` prompt it warns that the prompt may run a
second time. `--discard` deletes it, and works for a session that no longer exists.
`fleet-send -s <sock> --stranded` prints the same list for scripts, one record per line,
`\x1f` between fields. `fleet-stop` keeps a stopped session's stranded prompts, and
`fleet-rename` moves them with the session.

### The request ledger

A person types three messages while a turn runs. The prompt tells the model to treat each
as queued work and never end a turn with one of them neither done nor reported not-done,
and that instruction is dropped often enough to matter: the second message's answer is
never written, and nobody finds out until they go looking. So does "I'll merge when it's
green", said once and never done. The mod holds both to account from inside the session.

```
ledger · 2 open · 3 for you · oldest 4m “add a changelog line” · promise: merge the PR once CI is green
```

The ledger is a hybrid. **The agent closes its own items** as it finishes them, through
three tools the mod registers, each with proof; **the judge is the backup**, asked only about
what the agent left open; and **the gate** re-prompts once, only about the latest prompt.

- **What becomes an item.** Every message the person submits: typed at an idle prompt,
  typed over a running turn (`prompt.submit` fires at Enter, with that turn's id), or sent
  from the phone. The phone's messages reach the session through `fleet-send`, and the one
  sender that authenticated the owner says so: `fleet-serve` runs every phone verb as the
  human (its request carried a passkey-minted token), and only that door adds
  `fleet-send --owner`, which marks the handoff `kind: "owner"` (and the queue record, for a
  busy session). A marked delivery is the person's message, split and judged exactly as if
  typed; nothing else can mark one: the MCP `fleet_send` has no field for it and passes its
  session and prompt after `--`. Measured before the mark: 82 proof prompts in 14 days, each
  asking an agent to prove it had answered the owner's own question. A message of two or more plain asks (list lines, questions, sentences that
  open with a verb of work or "can you") is one item per ask, so each closes on its own
  proof; anything less plain, a paste, or a message over 4,000 characters stays one item. A
  prompt `fleet-send` hands the mod (see above) without that mark is a lead's brief: one
  item, never split. Not items: slash
  commands, background-task notifications, `/loop` firings, the ledger's own re-prompt, and
  **the fleet's own wake-ups** ("a worker finished, run fleet-inbox", Jarvis's and the batch
  wake): `hooks/fleet-event.sh` sends those with `fleet-send --nudge`, which marks the
  handoff entry `kind: "nudge"` (and the queue record, for a busy lead), and the mod records
  nothing for a marked entry. The marker is the test, never the wording. A nudge that falls
  back to the paste (a lead whose mod is not delivering) arrives as typed text and is
  recorded like one. Only messages after the mod loaded: nothing is backfilled.
- **A person's message is owed only once it outlives its turn.** A plain instruction the
  session just carries out is not an open loop: measured over fourteen days of real ledgers,
  75% of the items made from the person's own messages (1,204 of 1,607) were closed before
  their next message, yet each was counted on the band, listed in the note, and closed by the
  agent with `fleet-ledger close` from Bash (3,305 such calls, each a main-model round trip).
  So an item from the person's own message (`source: user`: typed, idle or mid-turn, or from
  the phone's bridge) is made `inTurn`. While the mark holds it is **not** on the band, in
  the record's count, in the note, or in the list held for the person, and the agent spends
  no tool call on it; it **is** judged at the turn's end like any open item, and
  `/ledger all` lists it as `this turn` (`/ledger` has it in its count). The end
  of the turn that answers it settles it: `done` or `not-done` closes it as before; any other
  verdict, a judge that failed or never ran (`-p`, a crash), and an Esc drop the mark, and from
  then on it is owed exactly as before, the gate included. A message typed over a running
  turn is settled at the end of the turn that ran it: the next one when it started one, the
  turn it was typed over when that turn folded it in. A mark nothing settled counts as owed
  after 30 minutes. Briefs from the lead (`fleet`), promises and `ledger_add` are never
  turn-scoped.
- **The note.** Each prompt carries a note to the model, never shown the person: the open
  items it owes (never the message it rides on, see above) with their ids, requests first and
  newest first, then promises (five at most), **eight at most** in all (each cut to 100
  characters, so the note stays under 1,250 characters), `+N more open (/ledger lists them)` past that, and the rule
  in one line, in the form every session can run: `fleet-ledger close <id> "<proof>"` (proof
  required), `fleet-ledger drop <id> "<reason>"`, `fleet-ledger add "<ask>" --context
  "<about>"`. Measured over
  14 days: 3,305 closes through `fleet-ledger` and none through the tools below, while every
  note (~15,800, ~740 characters each) spelled out both. No note when nothing is open. A
  plugin's own submit cannot carry context, so a prompt `fleet-send` delivered
  gets its note on the first tool result of the turn it started instead.
- **The agent's tools.** The reminders name only the `fleet-ledger` forms above; the mod
  still registers its three tools and answers them, for a session that has them.
  `mcp__ghostfleet__ledger_close(id, proof)`: the proof is required
  and non-empty (a path, link, commit, PR number, command result) and kept on the item.
  `ledger_drop(id, reason)`: not a real ask, or the person cancelled it; state `dropped`.
  `ledger_add(text, context)`: an ask the split missed, added to the latest prompt so the gate
  covers it; `context`, optional, is what it is about (see "What it is about" below). Every
  close records who made it: `closedBy` is `agent`, `judge`, or `person` (`hand` in a file
  written before this). Old ledgers need no migration: their items are closable by the tools
  as they are.
- **A brief from the lead is done only with proof.** An item whose source is `fleet` (a
  prompt `fleet-send` delivered, not marked as the owner's) is closed as `done` by
  `fleet-ledger close <id> "<proof>"` (or `ledger_close`) with its proof, or by
  the person by hand, and never by the judge. The judge reads a turn's prose, not its work:
  measured on one fleet, 40% of all closed items were judge-closed with no proof, and in one
  weekend every "done" across 23 workers was, with nothing merged. A brief the judge reads
  as done stays **open**, carries `answered: { at, turnId, reason }`, and shows as
  `answered, no proof` in `/ledger all` and `fleet-ledger list`; the judge may still keep it
  open, report it in progress, or hold it waiting. The person's own messages and the
  agent's promises are judged exactly as before. Not retroactive: items closed before this
  keep their state. An item a stopped worker's ledger carried to its lead is `fleet` too (see
  below), and needs proof the same way.
- **The judge, as backup.** At the end of each answered main-loop turn, after the agent's
  own closes, a small-model call (`haiku` by default) for every ten items **still open**,
  newest first, reads them and the turn's text (all of its blocks, cut from the middle past
  6,000 characters, plus up to two earlier turns since the oldest open item) and answers
  strict JSON: each item `done`, `in-progress` (the turn reported its state and the work
  goes on elsewhere: a worker, a build, CI, the person's pick), `not-done` (said so, **with
  a reason**), or `open` (the turn did not address it), and whether the turn ends waiting on
  the person (`waitingOnPerson`). An `in-progress` item stays open, marked `in progress`
  in `/ledger all`, and is judged again on later turns. A part
  an item itself put off ("not in this reply") is not owed yet. A bare "go ahead" or "thanks"
  closes once the agent acted. **A turn in which the agent closed items and left nothing
  open makes no call at all** (a close from Bash, `fleet-ledger close`, counts by its time:
  at or after the turn began), promise wording or not (a brief the judge read as answered is
  still open, so it is judged again each turn until it is closed with proof); otherwise the
  call is made only when
  something is open or the answer reads like a promise, so a quiet session costs nothing.
  Measured on haiku, one call for 46 items needed 1,737 tokens of reply and was cut off at
  700 before its closing brace; a call of ten takes at most ~600, and each may now use
  1,500. A reply cut off anyway still applies every item it finished. The judge still reads
  older open items too, and may close them; it is only the gate that ignores them. It is asked
  about the newest 200, twenty calls at most, however many are open.
- **What the person answered in their own words.** The same calls show the judge the person's
  messages the turn read, and what was open for them when each was sent: the message that
  started the turn, and every one typed while it ran that it took in. One that waited is read by
  the turn it starts, once. One sent through `fleet-send` that waited in its queue counts from
  when it was sent (the queue record's time, carried as the handoff entry's `sentAt` and as the
  last field of the paste mark), so it never answers what the turn it waited behind asked. With ten questions open or fewer this adds no call. Past ten, the
  ones that share a word, a number or an option with a message go first, ten a call and three
  calls at most, on the calls the turn makes anyway; with more than 30 open, those with the
  least in common with it are left out, the oldest first, and stay open. A question closes
  only on words the message holds, and never on words about another pull request, project,
  environment or date than it names, unless they answer it all the same ("no, move it to
  Monday", "yes, merge it and then rebase #172"). Projects are known by their names in the
  projects files. Its age closes nothing.
- **Promises.** The same call lists commitments from the final message ("next I'll add the
  tests"), firm ones only: not offers that wait on the person, not "I'll keep doing X". Each
  becomes an item with `source: promise`, drawn separately on the band, and closed the same
  way by a later turn's text, or by the agent with `ledger_close`. A promise the judge has
  been shown and kept open for five judged turns closes as `stale`: nothing gates a promise,
  so one the session dropped would otherwise sit on the band for a week. Requests never go
  stale.
  One commitment is one promise: the judge is shown the open promises and names the one a
  new phrasing restates, and a phrasing that shares most of its content words with an open
  promise (or any earlier phrasing of it) is that promise too. What the agent asks the
  person to do ("still waiting on you: run X") is never a promise, nor is waiting on them
  ("I'll wait for your reply", "once they decide"), nor the follow-through of an item judged
  `in-progress` ("I'll ship it when the worker lands"). Past five open, the
  oldest goes, but not unseen: the next note names it ("More than 5 open promises, so the oldest
  go stale when this turn ends: 12"), once ever, and it stays open until a turn that carried that
  note ends without a word of it. Then it closes as `stale`, and its reason says it was raised. A
  turn that reports on it or says it again keeps it, out of the count. The mark is `raised` on
  the item, in the file, so a reload neither forgets it nor raises it twice.
- **The gate.** Items **from the latest prompt** still open after the judge get **one**
  framed re-prompt ("the ghostfleet plugin sent a message") naming them and asking the agent
  to finish and close each with proof, or say why not. The latest prompt is the last message
  typed at an idle prompt or delivered by `fleet-send`, plus every message typed over the
  turn it started (those queue behind it, so that turn's end is not gated and the next turn
  answers them together), plus what `ledger_add` added. **An older open item is never
  re-prompted**: it stays on the band and in `/ledger all`, closable by the agent, the judge or
  the person. A ledger written before prompts were numbered has no item in any window, so
  none of its items is ever re-prompted. The bound is in the data: an item carries `gated`
  once asked, and is never asked again, across reloads too. Never after Esc (an `aborted`
  turn is not judged at all), never for a subagent's run, never in `-p` or the SDK, never
  when another turn has started since (a queued message runs first, and its own end is
  judged next), and never about a queued or interrupted message that never reached the
  model: Up pulls a queued message back into the composer with no event to say so, so
  before a re-prompt every such open item has to be found among the session's user
  messages, and one that is not is dropped (resubmitted, it is a new item). Promises show
  and do not gate, unless `CLAUDE_FLEET_LEDGER_PROMISES=gate`, and then only a promise made
  in the latest prompt's turns.
  **Never about an `in-progress` item**: naming it gets the same report back. And no
  re-prompt at all at the end of a turn that the gate's own re-prompt started, one that
  ends asking the person something or waiting on their decision, a lead's turn while its
  workers are still working or waiting on a person, or one within five minutes of the last
  re-prompt. Each of these leaves the items open and un-gated, and the file keeps
  `judge.held` (`gate-turn`, `waiting`, `workers`, `cooldown`)
  with the ids it held back. An item the turn simply never mentioned is still re-prompted
  once.
  **The proof nudge.** A brief the judge reads as answered is never named by the re-prompt
  above; the same re-prompt instead asks for its proof ("a brief from the lead reads as
  answered, but a brief counts as done only with proof: close it with `fleet-ledger close` and a PR
  number, commit or file path, or say what is still missing"). It is bounded the same way and
  in the data: a brief carries `proofAskedAt` once asked and is **never asked again**, however
  many later turns the judge reads it as answered, across reloads too. The holds above apply
  to it (the nudge's own turn is a gate turn, so its end is never re-prompted; nor is one
  inside the five-minute cooldown, which the nudge shares with the re-prompt), so a worker
  that already ended its turn is woken at most once per brief. One that answers the nudge
  in prose keeps the brief open as `[answered, no proof]`, for the lead to see. A nudge held
  back is not spent: the next turn the judge reads the brief as answered may ask. Not sent
  when `CLAUDE_FLEET_LEDGER_GATE=off`.
- **It fails open.** A judge that errors, times out (30 s) or answers anything but the JSON
  asked for closes nothing and re-prompts nothing; the file keeps `judge: { ok: false, why }`,
  the band leads with `judge failing: <why>` while anything is open, the record carries
  `ledger.judge_failing`, and `fleet-ledger list` ends with the last judge's status, failing
  or ok. The ledger is a nag, not a guard.
- **What the judge costs.** `judge` is the last judged turn only; `judged` keeps running
  totals in the same file: `turns`, `calls`, `failedCalls`, `items` judged, and the
  `inputTokens`/`outputTokens` the host reported, with `reported` saying how many calls
  carried usage at all (a host that reports none reads as unreported, not as free).
  `fleet-meter --ledger` sums them over every profile's fleet dir (`~/.claude/fleet`,
  `~/.claude-*/fleet`, `$CLAUDE_FLEET_DIR`, each once by real path), beside the state of every
  item and the age and sender of everything still owed. Counts only: no text, session,
  branch or path. A ledger written before the counter is reported `untallied`.
- **Two directions: what the agent owes, and what is for you.** `N open` is what the agent
  owes: the person's asks, a lead's briefs, its own promises. One it holds `waiting` on the
  person is still the agent's: `/ledger all` lists it as waiting, with what it waits on, and it is
  never counted for you. `M for you` is what the agent asked OF the person, and only that
  (`source: question`), one item per thing:
  - each numbered question a turn ends on, its options kept as `a`, `b`, `1`, `2`;
  - each line of a waiting-on-you list anywhere in the final text, under a heading such as
    "Waiting on you", "Needs you", "Your call", "For you", "Pendiente tuyo", "Para ti",
    "Te toca" or "Esperando tu …", alone on its line or with a colon (a sentence that merely
    starts with the words is prose);
  - a closing choice whose options sit in the line itself ("¿Sigo con 1 (…), 2 (…) o 3 (…)?"),
    one item that "2" answers;
  - what the judge reads as asked of the person (`"by":"person"`). A task for someone else ("Sam
    to call Lee today") or an instruction the agent wrote to another reader is `"by":"other"` and
    is kept nowhere; in doubt it is the person's. A line that is only a name (`suite-hang`) is no
    ask, whoever read it, and numbered questions under "Message to Sam:" are Sam's;
  - and, for a request held on the person, its **step**: what they must do to unblock it, from
    the judge's note, unless the turn's own questions already say it. Answering the step hands
    the request back to the agent; a step whose request moved on closes by itself.

  Measured before the split: a lead ended a turn on 20 numbered questions to the owner while its
  band read `3 open`, and those three were the agent's own work. Measured before the lists: a
  status turn's "Waiting on you" over four bullets, mid-turn, read as nothing at all, and the
  queue showed the agent's own requests because they were held on the owner. **Once:** one item
  per thing per session. Two sources that find it are one item, and so is the same ask said again,
  in a later list, a numbered question or prose: its id is kept, `askedAgain` says when, and its
  words change only for ones that ask as much. Shared words and anchors such as `#212`, a code span
  or a hyphenated name tell; past them the judge pairs, in the call the turn already makes, and the
  copy closes `dropped`, "the same as 4", with an answer given to it going to 4. **Two asks are never
  one**: one different word that changes the target (staging and production, `acme-web` and
  `acme-api`, 30 days and 90, on and off) keeps them apart, whoever pairs them, and in doubt both
  stay. **A line a later list leaves out stays open.** It used to close as "no longer listed", which
  closed a question nobody had answered; now only their answer closes it, or the agent, with proof or
  a reason to drop it. A report ("leans toward sqlite; waits on the docs review") and a title out of
  a list are not asks, and are not filed. An agent's `ledger_add` that restates the request it was
  sent is that request. An
  answer in the chat settles the question it names ("1", "sí al 3", "5: no, use JSON"; a lone
  number picks that option of the one question that has it, or of the turn's closing choice).
  **The number says which question, and the words have to answer it**: a yes or no, one of its
  options, a time or an amount, or words that fit what it asked ("2. call it Toolbox"). A list of
  new work ("1. make the header smaller 2. add a dark theme") closes nothing and is kept as the
  requests in it, and in a mixed message only the line that answers closes its question. In doubt
  the question stays open. **A bare yes** ("yes", "sí", "dale") answers every yes-or-no question
  of the turn, while those are the last thing asked. A question with options, or one that asks
  which, takes no bare yes, unless the option it recommends is on record; "ok" to several
  questions is an acknowledgement. "si dale" and "yes do both" are that same yes, a word of
  address or a please ("dale bro", "2 pls") changes no reading, and "3 también" repeats the yes or
  no of the line before it. And the judge can never close a for-you item as `done`,
  because what it lacks is the person's answer, not the agent's work. **An answer in their own
  words closes what it answers**: on a
  turn the person's own message started, the same judge call is also shown that session's
  for-you items asked before the message and says which ones the
  message answers, decides or reports done ("use postgres", "ya está"). Each closes as answered,
  with their words, through the record the phone's answer writes, so a request held on it is
  handed back; only when the words the judge quotes are in the message, and never on a bare
  "ok" or "thanks". A card keeps the option its words name, over the judge's pick. Nothing
  closes for its age, and nothing closes without their answer. **A prompt the fleet pasted is never the person's**: `fleet-send`
  (and so `fleet-spawn --prompt`) and `fleet-schedule` write `<sock>.<session>.pasted` before
  they paste, and the mod spends that mark at submit time: the item is the sender's
  (`source: fleet`), owed to it, and never listed as waiting on the owner; what that turn asks
  is the lead's to answer. The marker is the test, by time and length, never the wording.
  **What is pending shows on deploy:** the first start of this code on a ledger it has never
  read takes that session's last turn from its transcript, once, and stamps the file
  (`forYouV`), so a master's last list shows without waiting for its next turn; a worker's
  turns answer its lead, so it only gets the steps of its held requests. Nothing is rewritten
  or deleted. One list everywhere: the band, `/ledger`, the phone's "waiting on you", the
  briefing's WAITING ON THE OWNER and `fleet-know waiting` all read `forYou()`; `fleet-know`
  reads it from each request's source, so an older event that called a held request the
  owner's is read as the session's.
- **`/ledger` is the person's list.** It shows only what waits on them, oldest first, numbered from
  1, each with its options and the reply that answers it, then one line for the rest:
  `18 more the session is working on: /ledger all`. `/ledger all` adds that rest under it, and
  `/ledger history` is every item, closed ones too, by id. Agents, the hooks and `sweep` read
  `fleet-ledger list`, which did not change. The band leads with the same count and names the
  command: `3 for you · /ledger · 18 open · …`, from 24 columns up. The project's grid says it in its
  header, `3 for you: /ledger in master`, from the lead's ledger (beside the ship on a tall window,
  before the counts where the line would lose its end), and `fleet-grid.mjs --plain` on its first
  line; with nothing waiting neither says anything. It printed the agents' list before, 18 rows of the
  session's work above the 3 that were the person's.
  **The numbers are the ones an answer resolves to.** `2`, `2 b` or `2: next week`, typed there or
  sent from the phone, answers row 2 of the list as it was printed: a row answered since keeps its
  number. This holds until a later turn asks something or ends on numbered lines of its own; then a
  number means that turn's again. Words after a number answer only when they are an answer: its
  option (`2. postgres`), an answer word (`2. yes`, `2. drop it`), what the chat takes for an answer
  to that question (`2 not yet`, `2 no todavía`, `1 yes, 2 también`), or anything after the colon the
  list tells you to type. `2 también` with no yes or no before it says nothing, and the row stays. `1. fix the login page` is a request of its own, in every state of the
  list: the row stays open, the request is recorded as one, and the session is told it answered
  nothing and to ask if in doubt. `2 - next week` is read that way too. While nothing has come between, "yes" or a lone letter answers a
  list of one, and "yes to all" the whole list. A number alone on a row that has options picks none
  of them, so the row stays open and the session is told to ask which. The session is told which item
  each number was, because the list is on the screen and not in its conversation. `/ledger answer`,
  `explain` and `close` take the list's numbers too; `#7` is always the item's own id, and so is a
  bare number after `/ledger history`, or past the end of the list.
- **What it is about.** Each for-you item says what work it comes from, what is being decided and
  what each answer causes, in the person's language. The queue used to show the agent's one line
  alone, and nobody could tell from it what a yes would do. It is stored on the item as it is
  made, in `plain: { text, at, by }`, from the first of these that has something to say:
  - **the session that asked** (no `by`): the `why` a `fleet-ledger ask` card requires, or
    `fleet-ledger add "<ask>" --context "<text>"` (`ledger_add`'s `context`), which goes on to the
    step that asks the person for it. Nothing replaces it;
  - **the judge** (`by: judge`): on a turn that asked the person something, the call it makes for
    that turn anyway also returns a short text for each ask, taken only from that turn. One with a
    number of two digits or more that the turn never wrote is dropped. There is never a call for
    this alone, and a turn that asked nothing carries none of it;
  - **the turn itself** (`by: turn`), with no model: the heading or paragraph right over the list,
    then `You asked: "…"`, the request that turn was answering. Both are quoted, never composed. An
    item from before this gets the same as it is read, from what its ledger still holds; the file
    is not rewritten.

  With none of these there is no field, and no empty box anywhere. It is on the card, cut to six
  lines, whole in the Reply window under the question, and under the question in `/ledger`. The
  session is never sent it back with a reply, and a push never carries it.
- **Explain it to me.** `fleet-ledger [session] explain <id>`, `/ledger explain <n>` and the
  Explain button on every for-you card (phone, desk and the team app, through
  `fleet_ledger`) ask the session that raised the item to explain that one item in plain words:
  what is being decided, what each option causes, and which it recommends, in the person's
  language. It goes as a prompt (`fleet-send --explain`), so a session mid-turn takes it when
  that turn ends and nothing is interrupted; the sheet says so meanwhile. The explanation is
  kept on the item, shown in a sheet on a phone and a dialog at a desk, never inline, with the
  item's options beside it: choosing one sends the answer to the session, quoting the item, and
  `fleet_ledger answer` records it. The explanation comes from the session that asked, not
  from a second model.
- **Waiting on the person.** An item the judge reports `in-progress` because it waits on
  the person ("waits on the person: their pick between A and B") leaves the open list and the
  gate as `waiting`, and comes back when the person's message speaks to it. A reply like
  "1 a" or "yes" shares too few words with the item to wake it, so **a turn the person's own
  message started** (typed, or marked as the owner's; never a nudge, the gate's re-prompt
  or a lead's brief) shows the judge that session's waiting items, newest first, ten at
  most, mentioned or not: done closes one, in progress reopens it, and one the turn did not
  address stays waiting. **An item waiting on the person never expires**: it stays until they
  answer or drop it. One waiting on anything else (a lead's brief held for a deploy, a
  registry) **expires after 24 hours untouched**: off the phone's queue and the status note at
  once, written `expired` at the next judged turn, still in `/ledger history` and still closable.
  Measured before the expiry: of 35 waiting items within a week, 34 were over a day old and 27
  had three or more messages from the person since; it retired the person's questions with the
  rest, which is why it now spares them. A master's
  waiting items are what an unattended run ends up holding, so they leave the session two
  ways. **On the phone:** `fleet-serve` reads each project's master's ledger (every project
  and profile it lists; workers' items reach the owner through their master), Projects
  carries one `queue · n ›` row (red while any item waits on the owner, grey when every item
  is answered or untouched, absent when nothing is held), and the row opens the queue: the
  project, the ask, how long it has waited, and what the master said it needs. At a desk the
  queue opens in the right pane beside Projects; its `‹`, the same back control a conversation has, returns to Projects; a tapped "waiting on you" notification opens it. Beside them, an item the owner replied to that
  the master has not closed yet, and a request nobody has touched in four hours, but never one
  that is only `[answered, no proof]`: what such a brief still owes is the agent's proof,
  not anything the owner can give. An item carried from a stopped worker is the master's own request
  by then and is listed by the same rules; its row names the worker and what it last said. A tap replies
  with an ordinary message to that master quoting the item, which wakes it; the owner never
  closes one, and it leaves the list when the master closes or drops it. An item newly
  waiting rings the phone once per project. **In the session:** a short status question
  ("whats the status", "status?", "any update?", "qué falta", "cómo vamos") carries a second
  note, `[ghostfleet ledger: waiting on the person]`, listing those same items with what the
  agent last said about each and the instruction to ask the person each one. Before it, the
  only trace a waiting item left in any prompt was nothing: the open-items note lists open
  items, `/ledger` gave a count, and a status answer had whatever the model still remembered
  of the turn that asked.
- **The same words again are the same item.** A message whose text (case, spacing and end
  punctuation aside) equals an item from the same sender that is still `open`, sent within
  ten minutes of that item's last send, is that item: `repeated` counts the sends, the item
  is handed to the new turn, and its age is still its first send's. Two sends of the same
  words more than ten minutes apart are two items, and so are the same words after the first
  closed. Measured over 14 days: 101 exact repeats, 52 of them a lead's brief, 31 inside ten
  minutes, each a second row for one ask. A delivery the session refuses undoes only the
  items it created, never the one it folded into.
- **By hand.** `fleet-ledger [-s socket] [session] [list|all|close <id>|clear]` from any
  shell, by session name on that fleet or by session id; `/ledger
  [all|history|answer|explain|close|clear]` inside the session, without a turn, is the person's. `fleet-ledger [session] drop-carried <worker> "<reason>"` drops
  every item still owed that was carried from one stopped worker, with one reason: the
  person's or the lead's call after reading them, never run on anyone's behalf.
  `fleet-ledger [session] sweep` is for what was answered in the chat before the judge read
  the person's words: it reads their messages after each item still for them, from the
  session's transcript (their typed and phone messages only, never a relay of them or a
  brief the ledger recorded as a delivery), and prints what it would close with their words, what
  they may have answered, and what stays with why. What it would close is read without a model, by
  the rules that read an answer in the chat: the sentence names that item and no other, and answers
  it. So the same transcript and ledger give the same plan; two dry runs a day apart did not, when
  the judge picked the words. The judge is asked about the rest, in batches, and what it proposes is
  a **maybe**, printed with their words and never closed by `--apply`. A dry run: it writes only its
  plan; `sweep --apply` closes exactly that plan, less any `--skip <id>,...`, and leaves an item
  asked again or reworded since. Read the plan first. `clear` closes every open item, but not one held on a question to you, and keeps the history; `all` shows
  who closed each and the proof or reason. Items the agent owes drop off the band and the gate
  after 7 days; what is for the person stays until they answer it. Past 200 items the
  file drops what is over: the oldest finished first (`done`, `dropped`, `expired`, and what
  moved to another ledger), then `stale`, then `not-done`, which a stop still hands to the lead.
  What is `open` or `waiting` is never dropped, so a session that owes more than 200 has a file
  of more than 200, the ones older than 7 days included, until somebody closes them.
- **A stopped worker's unfinished items go to its lead.** `fleet-stop` (with or without
  `--reclaim`, and the MCP `fleet_stop`, which runs it) hands each item still `open`,
  `waiting` or `not-done` to the lead's ledger: its sub-lead's when it has one, else
  `master`'s, on the same socket and in that fleet's own directory (another profile is
  another directory, so the dir is resolved from the socket, not from whoever ran the stop).
  Each arrives as an open item `[<worker>] <ask>`, dated at the stop so a two-week-old ask
  lands inside the band, with `carried: { from, state, note }` holding where it came from,
  what it was there, and its last progress or reason; `fleet-ledger master` shows that
  beside it. It is listed and in the lead's prompt note like any other open item, but never
  re-prompted at a turn's end: the lead's turn was not asked it. The lead finishes it,
  re-dispatches it, or drops it with a reason, with the ordinary tools. A carried item is
  `fleet`, so it is **done only with proof** like any brief, whatever it was in the worker:
  the lead's judge reading it as done leaves it open as `[answered, no proof]`, and the proof
  nudge never names it (it is never re-prompted). Done, dropped and
  stale items stay behind. In the worker's file each carried item becomes `carried`, with
  the lead's id, so a second stop never carries it twice. Not retroactive: ledgers of
  workers stopped before this are left as they are.
  **A worker whose PR merged carries nothing.** Before the kill, `fleet-stop` reads the
  worker's branch (a linked worktree only: a main checkout's branch is the integration
  branch) and its PR's state, from `fleet-merged`'s cache and then from GitHub directly when
  the cache says anything but merged (the usual stop comes right after the merge, inside the
  cache's ten minutes). A merged PR closes the worker's open and waiting items in its own
  ledger as `done`, `closedBy: fleet-stop`, with proof `PR #N merged`, and hands the lead
  none of them; a `not-done` item stays as it is. Measured before it: 23 carried items open
  in one lead's ledger, many for work already merged. A worker whose PR is still open (or
  whose state could not be learned: each of the two lookups gives up after
  `CLAUDE_FLEET_GH_TIMEOUT` seconds, 10 by default, so a gh hung on the network or a login
  never hangs the stop) carries as above, and each carried item keeps
  `carried.branch` and `carried.pr`. **When that PR merges, the item closes**: `fleet-inbox`,
  which already reads merges for its "finished & reclaimable" footer, closes the lead's
  carried item as `done`, `closedBy: fleet`, proof `PR #N merged`, and says so in a footer
  line. No model call, and the PR state comes from the same cached `fleet-merged` answer;
  an item that carried only a branch closes when the branch has a merged PR and no open one.
  Not retroactive: an item carried before the branch was kept has none, and is the
  person's or the lead's to finish or `drop-carried`.
  When the lead cannot take them, the stop still completes and says so, naming the
  `fleet-ledger --session <id> all` that reads them where they stayed (the worker's own
  ledger, which a stop never deletes): the lead has no status record on that socket; it
  keeps no ledger (codex, an older Claude, `CLAUDE_FLEET_LEDGER=off`; none is created for
  it, since nobody would read it); its file is not readable JSON (never written over); or
  it changed under all five tries of the write.
  **A worker that died without a stop carries the same way.** A pane killed by hand, a
  crashed tmux server or a reboot runs no `fleet-stop`, so `fleet-inbox` does it, on every
  look the lead takes, with no model call: `lib/ledger-orphans.mjs` finds a worker with no
  session (and no pane) on the socket, no `asleep`, `exited` or `parked` marker, and no
  status record newer than a day, and runs the same carry for it. The lead is its sub-lead
  while that sub-lead is still on the fleet (live or asleep), else `master`, and the branch
  rides along when the worker sat in a linked worktree, so the item closes when that branch
  merges, on the same look if it already has. The inbox says
  `ledger: '<worker>' is gone (no session on <socket>, last seen 2d ago): carried …`. Never
  `master` and never a tab. If tmux cannot be asked, nobody is dead. A worker the grid still
  offers to reopen (a "lost" card) counts once its record is a day old: reopened, it finds
  those items `carried`, and the lead's copy closes on the merge.
  `node lib/ledger-orphans.mjs <fleet dir> <socket> --dry-run` names who would be carried
  for, and changes nothing.

**The file is not a `*.json`.** `<session_id>.ledger` holds JSON, but eight readers glob
`<fleet dir>/*.json` as status records (fleet-list, the governor, the grid, fleet-read,
fleet-stop, …), and a ledger named `.json` would be read as a session. It is written
atomically, beside itself and renamed over, by the mod and by `fleet-ledger` alike; both
re-read it before each change, so a close from outside is never undone by the mod's next
write. It outlives the session, so `--resume` comes back to the same ledger.
**Resumed under another profile** (the conversation copied into another account's config
dir and reopened there, or resumed under another fleet dir), a session starts a ledger in
that profile's fleet dir, and the old one held what it still owed: 16 session ids had a
ledger in two profiles on one machine, 9 of the old copies with items still owed. So at
session start the mod looks in every other `~/.claude*/fleet` for a `<session_id>.ledger`.
Each item still owed there that this ledger lacks is added here with `movedFrom`, and
becomes `moved` there with `movedTo`. Each dir is compared by real path, so a link to this
fleet dir is not another profile. The old file is replaced only if nothing changed it since
it was read, and no file is created or deleted in another profile.

**For readers.** The status record's `ledger` field (`open`, `promises`, `oldest_at` in
epoch seconds) is carried by the shell hook like the mod's other fields, so `fleet-list`,
the grid card and the phone can show it. None of them draws it yet.

| switch | default | effect |
|---|---|---|
| `CLAUDE_FLEET_LEDGER=off` | on | the whole feature: no file, no record field, no `/ledger`, no model call, no re-prompt |
| `CLAUDE_FLEET_LEDGER_GATE=off` | on | record, judge and show; never re-prompt, nor ask a brief for its proof |
| `CLAUDE_FLEET_LEDGER_PROMISES=show\|gate\|off` | `show` | `gate` lets an open promise be re-prompted once too; `off` stops extracting them |
| `CLAUDE_FLEET_LEDGER_MODEL` | `haiku` | the judge's model (an alias or a full id) |

Each is read from the session's environment, so a settings file's `env` block sets it for a
profile and an exported variable for one session. Codex, opencode, agy, cursor, an older
Claude, and an organization that blocks mods have no ledger and behave exactly as before.

## One MCP server per profile, and the browser tool only when it is used

Claude Code starts its own copy of every MCP server for every session and keeps it for the
session's whole life. With two dozen sessions open that is two dozen copies of the fleet's
server, and two dozen copies of a browser tool that runs three processes each (an `npm exec`
wrapper, the server, a telemetry watchdog), almost all for sessions that never open a page.
A per-session server also goes stale: a session started before a `cf-sync` keeps the code it
started with.

So `install.sh` points each profile at **one shared server** (`bin/fleet-mcp`, the program is
`mcp/fleet-mcp-shared.mjs`), on `127.0.0.1`, reached over HTTP:

- **Every call acts as the session that made it.** The profile's `.claude.json` names each
  variable that says who a session is (`TMUX`, `TMUX_PANE`, `CLAUDE_FLEET_SOCK`,
  `CLAUDE_FLEET_DIR`, `CLAUDE_CONFIG_DIR`, the slot, the checkout…) as a `${VAR:-}` header, and
  Claude Code fills those in from the session's own environment on every request. The server
  runs each call in a short-lived child with exactly that environment — the same
  `mcp/fleet-mcp.mjs` a stdio session ran — so two sessions of two fleets calling at once each
  get their own fleet's answer, and the code that runs is what is on disk now.
- **A key per profile**, in `~/.config/ghostfleet/mcp/<profile>/key` (mode 600) and in that
  profile's config. It keeps out a web page (a browser can POST to `127.0.0.1`; requests with
  an `Origin` header, or addressed to any host but `127.0.0.1`/`localhost`, are refused too),
  another user on the machine, and one profile's sessions acting in another (the key is the
  profile's own, and a request whose `CLAUDE_CONFIG_DIR`, fleet socket or fleet dir belongs to
  another profile is refused by name). It does **not** keep out a program running as you: that
  can read the key exactly as it can read your config, and could already run `fleet-send` from
  a shell.
- **Heavy stdio servers start on first call.** The browser tool (`chrome-devtools`), and any
  server you add with `fleet-mcp lazy add <name>`, moves behind the same daemon under its own
  name, so its tools keep their `mcp__chrome-devtools__…` names. The tool list is answered from
  a cache, so a session that never calls one starts nothing. The first call starts a copy for
  **that session only** — pages, cookies and console never cross sessions — and it is stopped
  after `idle_minutes` (10) without a call, and started again by the next one. The browser
  tool's telemetry is switched off with its own documented variables
  (`CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS`, `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS`), so its
  watchdog process is never started.
- **It is kept up the way `fleet-telegram` is**: a launchd agent on macOS
  (`com.<user>.ghostfleet.mcp.<profile>`), a `systemd --user` unit on Linux, a pidfile where
  there is neither (entering a project brings a dead one back). It exits by itself when its own
  code changes on disk, so after a `cf-sync` the supervisor starts the new code; a browser it
  had started is stopped with it and comes back on the next call.
- **When it is down, a session says so, and it comes back.** Claude Code opens a new connection
  per call, so a session that was connected gets the very next call answered once the daemon
  is up again. While it is down, Claude Code alone says only `ECONNREFUSED: Unable to
  connect`. The mod's `PostToolUseFailure` hook adds the explanation: when a call could not
  reach this profile's daemon, it starts the daemon and tells the session to make the same
  call again. If the daemon will not start, it says what is down, where its log is, and that
  the same fleet commands work from Bash. A session that *starts* while the daemon is down
  would list no fleet tools for its whole life, even after the daemon returns. So the mod's
  `SessionStart` hook starts the daemon and waits for it first, since Claude Code connects
  its servers only after `SessionStart` hooks finish. That covers the few hundred ms a
  `cf-sync` restart takes. Neither hook does anything in a profile that is not wired, or for
  a server the daemon does not run.

```bash
fleet-mcp status --profile personal     # port, daemon, what is lazy, what is cached
fleet-mcp lazy add some-server          # start this one on first call too (re-wires the profile)
fleet-mcp shared off --profile work     # install leaves this profile's .claude.json as it is
fleet-mcp unwire --profile personal     # put the per-session stdio servers back
```

The command a lazy server is started with is kept in `~/.config/ghostfleet/mcp/<p>/state.json`,
since the profile's `.claude.json` now names the daemon instead. To change it, `fleet-mcp lazy
remove <name>` puts the stdio entry back in `.claude.json`, where you edit it, and `fleet-mcp
lazy add <name>` moves it behind the daemon again.

**A profile you want left alone.** No path is special: on a machine whose only profile is
`~/.claude`, that profile is yours and gets the shared server like any other. To keep one out —
a profile run by somebody else's rules, say — run `fleet-mcp shared off --profile <p>` once,
before `./install.sh`. The setting lives in `~/.config/ghostfleet/mcp/<p>/settings.json`, on
the machine and never in a repo, and from then on install does not open that profile's
`.claude.json` at all; its hooks, skill and mod are wired exactly as before.

**What stays per session.** codex, opencode, agy and cursor keep the stdio server: each keeps
one global config for every profile, and a single URL cannot name a per-profile daemon (codex
can send env-derived headers, but its one `config.toml` would also serve a profile you turned
off). A server that a Claude Code **plugin** brings is started by the plugin, not from
`.claude.json`, so it stays per session too. A small server can simply stay as it is: the list
of lazy servers is yours.

**A session open before the install keeps what it started with** — Claude reads its MCP
config once, at start. Quit and reopen it to move it onto the shared server.

## Each Claude session hands back the memory it frees

Every Claude session the fleet starts runs with `MIMALLOC_PURGE_DELAY=0`, set by
`bin/claude-here` beside the context ceiling. Claude Code is a Bun binary, Bun allocates
through mimalloc, and mimalloc holds a page it has freed for a while before it gives it back to
the system. With `0` it gives it back at once. Measured on Claude Code 2.1.336, six pairs of
sessions started side by side: about 40 MB less per idle session and 36 MB less per working one
(17%), so six sessions fit in the footprint five used to take. A heavy turn took the same wall time
and the same CPU time with it as without.

It is mimalloc's setting, not Claude Code's, and Claude Code's docs do not mention it. If a
release stops reading it, sessions are simply as big as they were before; nothing else changes.

**If you exported `MIMALLOC_PURGE_DELAY` yourself, your value wins.** ghostfleet marks its own
value in `CLAUDE_FLEET_PURGE_DELAY`, the way it marks the context ceiling, and uses the mark for
one more thing: an agent that is not Claude does not get ghostfleet's value even when a tmux
server started from a Claude session hands it down. It was measured for Claude only.

Processes Claude starts (hooks, MCP servers, the commands its Bash tool runs) inherit the
variable. bash and node do not read it; a program built with Bun would.

## Updating Claude Code under a fleet

Fleet sessions run with `DISABLE_AUTOUPDATER=1`. Claude Code's background-service
supervisor watches its own executable's mtime and self-restarts when it moves — but the
updater is still writing that ~300MB file, so the exec lands on a path that exists, has
a fresh mtime, and isn't executable yet:

```
[supervisor] binary at …/claude.exe changed (mtime changed) — self-restarting for upgrade
[supervisor] upgrade self-respawn failed to spawn: EACCES: permission denied … bg workers may be orphaned
```

The session then drops into the **agents view** carrying `Couldn't restart the
background service`. It self-heals in ~2s, which is why it persists as an annoyance
rather than getting fixed. A fleet makes it routine instead of rare: one update swaps
the binary under *every* live session at once, so they all lose the race together.

So update deliberately, with the fleet idle:

```bash
npm i -g @anthropic-ai/claude-code     # or however you installed it
```

The cost is real: **a long-lived fleet drifts behind the released version until you do.**
`CLAUDE_FLEET_AUTOUPDATE=1` opts back in.

## Extras

- `scripts/enable-zellij-resume.sh` — optional: make hand-started `claude` panes resurrect as
  `claude --continue` on zellij re-attach.
