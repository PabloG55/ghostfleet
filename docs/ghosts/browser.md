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
- **Its profile is `<ghost>/.browser/profile`**, so a sign-in survives a restart. The `.browser`
  folder is the ghost's but not its to touch: the guard refuses any tool call of the ghost's that
  names it, whether to read or to write (its cookies are sign-ins).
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

## 2. The tools (`mcp__ghost-browser__*`)

| tool       | arguments                                      | what it does                                         |
|------------|------------------------------------------------|------------------------------------------------------|
| `open`     | `url`, `tab?: "new"`                           | go to a page                                         |
| `tree`     | `depth?`                                       | the page as an accessibility snapshot, each element with a ref (`e12`) |
| `look`     |                                                | a screenshot, with secret fields masked              |
| `click`    | `ref`                                          | click an element                                     |
| `type`     | `ref`, `text`, `replace?`                      | type into a field                                    |
| `key`      | `key`, `ref?`                                  | press a key (`enter`, `tab`, `escape`, …)            |
| `wait`     | `text?`, `url?`, `timeout?`                    | wait for text on the page or a URL, at most 60 s     |
| `tabs`     |                                                | list the tabs                                        |
| `focus`    | `tab`                                          | switch to a tab                                      |
| `signins`  |                                                | this ghost's sign-ins: id, label, site, code method. Never a value |
| `password` | `signin`, `ref`, `username_ref?`               | fill the sign-in's password (and its username) into the page. Answers `filled` |
| `code`     | `signin`, `ref`                                | get the sign-in's one-time code and fill it. Answers `filled` |
| `done`     |                                                | close the browser                                    |

Refs come from the last `tree`, and a ref that is gone answers "read the page again". A page that
went elsewhere takes its refs with it.

A click lands on the centre of the element, in whatever frame it is in, and only if that element is
what is at that point: one with something laid over it is refused, not clicked.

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
            password: bool, otp: bool, secret: bool },   // what the tool read at the ref, never what the ghost said
  text?,            // typed text; never into a password, otp or secret field
  length?,          // how many characters were typed (always sent with type)
  key?,             // the key's name: 'enter', 'tab', 'ctrl+a', 'shift+tab'
  signin?, replace?, tab?: 'new', want? }   // want: the words of an address a wait waits for
→ { verdict: 'allow'|'hold'|'deny', reason?, text? }
```

After a press (`click`, `key`), the same body with `did: { effect, url? }` is one more audit row,
where `effect` is `navigated`, `changed` or `none`. That row allows nothing. While the owner has the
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
  - Enter in a form field submits, and so does Space or Enter on a focused button: each is judged
    as the press it is.
  - A control with no readable name is `unknown` and is held while any switch is on.
  - A submit is also an HTTP request, so the owner's method, host and path rules match it, and
    their `{click}` rules match the control's name.
- **Signing in is not held.** A submit of a form whose password field `password` just filled, for
  a sign-in of that same origin, is `signin`: allowed and audited.
- **Always** for a browser press adds `{ kind: 'browser', origin, action }`, which is per site and
  per action. A press with no name gets an Always for that exact press only (`{kind:'call', fp}`),
  as on the screen.
- **`password` / `code` into a frame whose origin is not the sign-in's own** is denied, not held.
  A password is never typed into another site.

A held call is a hold card in the ghost's chat box (`holdOrOnce`), with the words in
`lib/ghosts-model.mjs` and `web/ui/ghosts.jsx`.

## 4. How a secret reaches the page

```
source (ghostfleet store | op | bw | TOTP seed | IMAP | SMS inbox)
  → fleet-serve resolveFill()                    lib/ghost-signins.mjs
  → POST /api/ghosts/browser-secret response     loopback only, same uid, never paired, never logged
  → mcp/ghost-browser.mjs                        holds it for one call
  → CDP Input.insertText into the ref            the field is marked as secret for masking
  → tool result: "filled"
```

- **`POST /api/ghosts/browser-secret`** takes `{ dir, by, signin, what: 'username'|'password'|'code',
  origin, since }` and returns `{ ok, value }`, or `{ ok: false, text }` with no value in it.
  - It is refused to any caller but a loopback process of this uid, and to every paired machine and
    every phone. It is not a `PAIR_VERB`, and it is not in the fan-out.
  - It refuses a sign-in that is not this ghost's, and an `origin` that is not exactly the
    sign-in's.
  - It refuses a ghost whose Use a browser is off, and a record on disk that no longer reads as a
    sign-in (409), so a hand-edited record never reaches a command.
  - Its audit row says who, which sign-in (by label), what (`password`/`code`) and where, and never
    the value.
  - The response is never written to any log.
- **`look` masks** every `input[type=password]`, every field with `autocomplete=one-time-code` or a
  name, id or label that reads as a code (`readsAsCode`), and every field a secret was typed
  into this session. Each is covered with a solid box before the capture, and the box comes off
  after it. A page that takes a box away while the picture is taken gets no picture.
  - "Reads as a code" goes by words, not letters: the name is split into its words
    (`verificationCode` is verification and code) and one of them is `otp`, `totp`, `hotp`, `2fa`,
    `mfa`, `code`, `pin`, `passcode`, `verification` or `verify`, or it says one-time. A substring
    match would cover `shipping` (pin) and `postcode` (code). `code` after a word that makes it an
    address or a price (`zip`, `postal`, `promo`, `coupon`, `country`…) is not one.
- **`tree` drops the value** of those same fields, and says `[secret]` instead.
- **A field a secret went into is kept out of the page's saved state**: the tool sets
  `autocomplete=off` on it before typing. Without that, the browser saves what a form's fields hold
  with each history entry, and `Default/Sessions` was measured holding the username and the code.
- **The leak test** (`test/helpers/ghost-browser-leak.mjs`; the browser's own suite group, in
  `test/helpers/ghost-browser-check.mjs`, already holds the tool's half: no value in a result, the
  tree, a check, stderr or the profile) plants one known value as a password,
  one as a TOTP seed and one as an emailed code. It drives every tool against the stub site, then
  greps every tool result, the serve log, the audit file, the push and Telegram outboxes, the
  ghost's `.ghost.json` and folder (the profile included) and the transcript. Not one byte of any
  of the three may appear.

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
  for the relaunch only.
- **The owner closing the window** gives it back: the tool is headless again, and its next call
  starts the browser.
- **With no display**, Show offers the live view instead: a screencast of the page
  (`Page.startScreencast`) in a sheet, into which the owner can click and type. This crosses the
  pairing, so it works from the phone.
- **Hide** puts it back to headless.
- **While it is shown, the owner has it.** Their input is theirs and is never held. The audit
  says when the owner took over and when they gave it back, and the ghost's tools answer "the
  owner has the browser" until then.
- **Control** is a unix socket, `<ghost>/.browser/control.sock` (0600, in a 0700 folder), owned
  by the MCP process. fleet-serve is its only client. It takes one JSON line per request:

```
{ op: 'state' }                        → { ok, mode: 'headless'|'visible'|'view', running, pid, url, title,
                                           tabs: [{ id, title, url, current }] }
{ op: 'show', how: 'window'|'view' }   → { ok, mode } | { ok: false, why, text }
{ op: 'hide' }                         → { ok, mode: 'headless' }
{ op: 'frames', on: bool }             → then { frame: <jpeg b64>, w, h } lines while on (only in 'view')
{ op: 'input', kind: 'mouse', type, x, y, button?, clickCount?, deltaX?, deltaY? }
{ op: 'input', kind: 'key', key } | { op: 'input', kind: 'text', text }   → { ok }   (only in 'view')
```

`running` says whether a browser is up (the tool is, or there would be no socket), so the roster
can say `stopped`. A failed `show` says why: `no-display`, `headless-shell`, `not-an-app`,
`no-browser` or `launch-failed`. The socket is made when the tool starts, before any browser, and a
socket's path is held in a fixed-size field (104 bytes on a Mac, 108 on Linux): a ghost folder
deep enough to pass that gets no socket, and the tool says so on stderr.

## 6. Sign-ins

- **Records, kept per ghost** in `<ghosts home>/.ghostfleet-signins.json`. The file is written
  only by the owner's routes and is protected like the screen's file:

```
{ <slug>: { created, signins: [ { id, label, origin, username: 'text' | { source, item },
    password: { source, item },
    otp: { method: 'none' }
       | { method: 'totp', seed: { source, item } }
       | { method: 'email', imap: { host, port, user, password: { source, item } }, from, pattern?, timeout? }
       | { method: 'sms', from?, pattern?, timeout? } } ] } }
```

- **Edited by the owner only**, and on the machine the ghost runs on, like the rest of its
  settings. The owner adds, edits and removes them in the ghost's settings, in a sheet.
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
- **The work profile.** `usableDir` still refuses `~/.claude`, unless the owner has opted that
  profile in, which is off by default.
  - `fleet-secret work-profile on|off|status` runs from the owner's own terminal. It is refused from
    a ghost's session, and the guard refuses it in every spelling, with Use this computer on or off.
  - The setting is `~/.config/ghostfleet/secret-profiles.json`, keyed by the profile's canonical
    path. That is outside every fleet dir and every ghost's folder.
  - Turning it on prints the threat model: where the store's key is kept, and who else could read
    it.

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
- **SMS** (`lib/otp-sms.mjs`): an in-memory inbox in fleet-serve. A code is kept until it is used
  or for 10 minutes, whichever comes first, and is never written to disk or to a log. It comes in
  two ways:
  - **The iPhone.** A Shortcuts personal automation POSTs the message text to
    `POST /api/sms` with `Authorization: Bearer gfsms_…`, an owner-scoped token minted in the SMS
    setup sheet. The token is listed and revocable in Settings → Connected apps.
  - **The Mac.** When the owner turns it on, the Mac reads the newest messages from
    `~/Library/Messages/chat.db` with `/usr/bin/sqlite3 -readonly`. It needs Full Disk Access.
  - **Across the pairing.** The machine the ghost runs on asks its own inbox and each paired
    machine's inbox (`POST /api/sign-in-codes/take`, signed with `peerRequest` and checked with
    `verifySigned`). It asks for a message newer than `since` that matches the sign-in's sender
    and pattern, and a take removes the code from that inbox, so it is used once.

## 8. Settings

- **Use a browser** (`.ghostfleet-browser.json` beside the ghosts, `{ <slug>: { created, at, by } }`)
  is set by the owner only, off by default, and sits beside Use the screen. Turning it on needs a
  passkey, as Use the screen does. On, the browser server is written into the ghost's `.mcp.json`
  and `enabledMcpjsonServers`, and the ghost restarts on the same chat to load it. Off, both come
  out and the profile is left alone.
- **Routes**, all under `/api/ghosts/<verb>`:
  - `browser {slug, on}`
  - `browser-check` (the tool's)
  - `browser-secret` (the tool's)
  - `browser-signins` (the tool's: `{ dir, by }` → `{ signins: [{ id, label, origin, code }] }`,
    where `code` is `none|totp|email|sms`; no username and no ref)
  - `browser-show {slug, how?}` / `browser-hide {slug}` (the owner's)
  - `signins {slug}` (the owner's list, without values)
  - `signin-save {slug, signin, values?}` (the owner's; `values` go straight into the store)
  - `signin-remove {slug, id}`
  - `sms-token` / `sms-token-revoke`
  - `sources` / `source-save`

## 9. What the screens call

Each verb below is `fleet.ghostVerb(verb, body)` → `POST /api/ghosts/<verb>`, and each is the
owner's.

- **The roster** (`GET /api/ghosts`):
  - It carries `browser_here: 'ok'|'none'` and `browser_install` (the words for what to install).
  - Each ghost carries `guard.usesBrowser` and `browser: { mode: 'off'|'stopped'|'headless'|'visible'|'view' }`.
- **The switch and the window:**
  - `browser {slug, on}` → `{ on, restart }`
  - `browser-show {slug, how: 'window'|'view'}` → `{ mode }`
  - `browser-hide {slug}` → `{ mode }`
- **Sign-ins:**
  - `signins {slug}` → `{ signins: [{ id, label, origin, username, password: { source, item, set },
    otp: { method, …, seed?: { source, item, set }, imap?: { host, port, user, password: { source, item, set } } } }],
    sources: [{ id, label, ready }] }`. A ref of the ghostfleet store is `item` (its name) with
    `set: true|false`, and its value is never returned.
  - `signin-save {slug, signin, values?: { password?, seed?, imap_password? }}` → `{ signin }`. A
    value goes straight into the store under a name the server makes, and the record keeps the ref.
  - `signin-remove {slug, id}`
- **Secret sources:**
  - `sources` → `{ sources: [{ id, label, ready, command, server?, secrets: { <field>: { name, set } } }] }`.
    `server` is Bitwarden's only.
  - `source-save {id, command?, server?, values?}` → `{ source }`. A `command` or `server` of `null`
    clears it, and `values` go straight into the store under the source's names.
- **SMS:**
  - `sms` → `{ tokens: [{ id, at, last }], mac: { here: bool, on: bool, fda: bool }, url }`
  - `sms-token` → `{ id, token, url }`. The token is shown once and is never readable again.
  - `sms-token-revoke {id}`
  - `sms-mac {on}`
  - The tokens are also rows in Settings → Connected apps, each with a Revoke.
