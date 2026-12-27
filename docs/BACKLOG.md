# Backlog

The next concrete pieces of work, each sized to one PR. `ROADMAP.md` holds the ideas and the
evidence behind them; this is the queue those ideas turned into. Every entry says what went wrong, how it was seen, and what
"done" means — a line nobody can check is not a backlog item.

Example names below are the demo data in `web/fixtures/` (`acme-api`, `api-fix`, `master`…).

## Shipped since this list was written

- **Jarvis**, the queued "master of masters" — one session above every fleet — shipped in #1.
- The six 0.4.0 bugs that were listed here — `fleet-restart` resuming a stale or empty id
  and failing without a terminal, the suite leaking `fleet-serve` daemons, an edited PR
  body blocking its merge, fixed sleeps in two flaky groups, and the queued-work hook
  firing into idle sessions — and the two cleanups (the phone's `__diag` probes, the
  author's home path in fixtures) are fixed in #3.
- **#7, `ghostfleet update`** — the command (fast-forward or `npx`, install, restart the
  phone daemon, offer `fleet-restart --all`, say to relaunch the phone app) and the README's
  *Updating* section shipped earlier. The **Update button** in Settings finishes it for a
  person who never opens a terminal: a notice when a release is out, one tap, progress
  through the daemon's own restart, the new version confirmed, and sessions restarted only
  once they are idle. Owner only, and every tap or refusal is in the audit log.
- **#8, agents see and clear asleep sessions** — `fleet_list` shows them with their age, and
  the `fleet_stop` description names the case.
- **#11, a folder from the add-project browser** — `n` makes a new folder (and offers
  `git init`), and typing filters a long directory as you go.
- **Reviews: the paired machine's runs too** (was #9) shipped in #126, the PR after the one
  that wrote the entry. Each paired machine's runs are listed by the machine that recorded
  them, opened, played in ranges and given a verdict there (web/README.md, *Reviews*). The
  entry's "not in PAIR_READS yet" stopped being true then, and a brief written from it later
  asked for the feature again.

## Features

A new entry says what went wrong, how it was seen, and what "done" means.

- **A ghost that asks to send an email does not say to whom.** The box says "Send an email with Gmail" and why it
  asks, and the owner answers without knowing who gets it or what about. It was seen while the box was put in plain
  words: of the same mail sent by an app's tool, a command and a service's address, none named a person.
  - **Where it would be carried.** `actOf` (`lib/ghost-guard.mjs`) decides what a held call keeps in `.ghost.json` and
    sends the screen, and it keeps no command line, body or header, so that a key typed into one is not shown again.
    An address is none of those, but it is somebody's. So: a `to` on the act, of at most three addresses and a count of
    the rest, read by `mailsOut` for a command and from the tool's `to`, `cc` and `bcc` for an app's (the shapes differ:
    a string, a list, a list of `{ email }`); `holdOf` (`lib/ghosts.mjs`) passes it on as it is. Then one more line in
    `actPlain`, in `actWords` (`web/ui/ghosts.jsx`) and in the phone app's copy of it.
  - **To settle first.** Whether an address may be in a notification, which a locked phone shows. Always is for the
    program or the tool and not for a person, so the button has to say that next to a name, or it reads as
    "always to her". A subject may hold what the owner would not want kept, and it is not needed to answer.
  - **Done** when a held mail names its first recipient on every screen, an address that cannot be read says so instead
    of being left out, no verdict and no Always changes, and a row shows that nothing else of the call is kept.
- **#12, a ghost's shown window on a Mac without a debugging port.** Every ghost browser is
  driven over `--remote-debugging-pipe`, which only the process that started it can reach, except
  one: the window a Mac shows the owner (`show {how:'window'}`). It is started with `open -g -n`, so
  that it does not take the front, and `open` starts the app through launchd, which hands it no
  pipe. That window alone listens on a loopback port read from the profile's `DevToolsActivePort`,
  and while it is shown, any process of the owner's account can connect to that port and drive a
  browser signed in as the ghost. An independent review of the sign-ins work found it. The
  sign-ins PR names it under "What this cannot promise" and holds a command that reaches a loopback
  debugging port with only Once and No. Neither of those closes the port.
  - **The idea to measure, first:** start the browser's binary directly, as the headless engine
    does, with `--no-startup-window` over a pipe, then open the window through CDP
    `Target.createTarget` with `background: true`. Measure whether the window activates (comes to
    the front, takes focus) on a running desktop. Measure it only with a throwaway profile, and
    only once the owner has said a flash on their screen is fine, because a failed run takes the
    front of the screen they are working on.
  - **Done** when the shown window has no listening port (`lsof -iTCP -sTCP:LISTEN` for the
    browser's pid is empty, and the profile has no `DevToolsActivePort`), it never takes the front
    in the measurement above, and the guard's loopback-port hold stays for any other port.
