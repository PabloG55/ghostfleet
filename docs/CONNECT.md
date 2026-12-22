# Connected apps

A connected app is another program on the owner's phone that talks to ONE of their agents.
It signs in once, through the passkey the phone already uses for ghostfleet, and the owner
picks which session it may talk to. After that the app holds a bearer token that reaches that
one session and nothing else: no other session, no other project, and none of the fleet's
own routes.

Sections 1 to 8 cover signing in: registering an app, the sign-in page, the code and its
PKCE, the token, revoking it, and the one signed hop to a paired machine. Section 9 covers what
a turn the app starts may use: the guard that holds it to the **scope** the owner consented
to, the MCP tools, files and skills named at sign-in. Sending a turn and reading the answer
are the turn routes' own (they answer `501` until their handlers are installed).

The examples use the demo fleet's names: an app called `toolbox`, the projects `acme-api` and
`acme-web`, the sessions `api-fix` and `docs-pass`, and the paired machines `scratch` and
`billing-svc`.

## 1. Register the app, on the machine its agent runs on

```sh
fleet-connect client add toolbox --name Toolbox \
    --redirect toolbox://connect/done \
    --setup https://toolbox.example.com/setup \
    --mcp 'mcp__acme_api__*' --deny Bash --read ~/notes --skill toolbox
fleet-connect client list
fleet-connect client remove toolbox      # also revokes every token it was issued
```

- `--redirect` is matched **exactly**: not a prefix and not a pattern. `toolbox://connect/done/x`
  is a different redirect and is refused.
- `--setup` is optional. With it, Settings → Connected apps shows a **Connect Toolbox**
  button that opens `<setup>?base_url=<this server>`, so the app learns where to sign in
  without anyone typing an address. If the page has not hidden two seconds after the tap, the
  app did not come up, and a sheet says so: Toolbox did not open its Connect screen, it may not
  be installed or may be an older version without one, update it and try again. A page that
  hid in those two seconds gets no sheet. At a desk, a browser's own "Open Toolbox?" prompt
  does not hide the page, so a desk left on that prompt sees the sheet too.
- `--mcp`, `--deny`, `--read` and `--skill` are the scope. They are copied into each token
  when it is issued, and the turn's own guard enforces them (section 9). A `--read` root is stored
  resolved (`realpath`), so a symlink cannot later point it somewhere else. The consent
  sheet shows the scope in words (server names, folder names, skill names), never a whole path.
  Two roots with the same name are shown with just enough parent folders to tell them apart
  (`notes/setup.md`, `skills/setup`). The token response's `scope.read` carries the same labels.
  They are for reading: no route takes them back.

Files live in `~/.config/ghostfleet/connect/` (`GHOSTFLEET_CONNECT_DIR` overrides it):
`clients.json`, `tokens.json` and `codes.json`, mode `0600` in a `0700` directory. Tokens
and codes are stored as their sha256 only, and compared in constant time. None of the three
files holds anything that opens a session.

## 2. Sign in: `GET /connect`

The app opens the sign-in page in an in-app browser session (on iOS,
`ASWebAuthenticationSession`):

```
GET <base>/connect?client_id=toolbox
                  &redirect_uri=toolbox://connect/done
                  &response_type=code
                  &code_challenge=<b64url(sha256(verifier))>
                  &code_challenge_method=S256
                  &state=<at least 22 b64url characters>
```

1. **The request is checked before anything is shown.** `S256` only. `state` must be 22 to
   512 b64url characters. The client must be registered with exactly that redirect, on this
   machine or on a paired one. If any of that fails, the answer is a `400` error page, and
   **never a redirect**: an unregistered redirect is exactly the address an attacker would
   like a code sent to, so nothing is sent to it, not even an error.
2. **The passkey**, the same gate the phone app uses (`/api/auth/challenge`,
   `/api/auth/assert`). The in-app browser does not share the phone app's storage, so the
   page offers every enrolled passkey and lets the platform pick, rather than the one id the
   app remembers. On this computer over direct localhost, local trust stands in for the
   sign-in, as it does everywhere else, but not for Allow once a passkey is set up (step 4).
3. **The picker.** It lists live sessions in the owner's own profiles, on this machine and
   on every paired machine where the app is registered with the same redirect. It never
   lists the work profile. A project's lead is left out unless "Show project leads" is on,
   because a lead runs the whole project, and an app that talks to one by accident has been
   handed the fleet. Each row shows the session's status colour and whether it is asleep,
   idle or busy. A search field sits above the list. It matches session and project names,
   ignoring case and accents, and finds leads too, with the switch left as it was. Clearing it
   gives back the list the switch asks for. On a keyboard, typing anywhere goes into it, and
   Enter on a single match opens its consent; it never allows.
4. **Consent**, a modal on a desktop and a bottom sheet on a phone. It names the app, the
   session, and what the app may use. **Allow** redirects to
   `toolbox://connect/done?code=<code>&state=<state>`. **Cancel**, from the picker or the
   sheet, redirects to `toolbox://connect/done?error=access_denied&state=<state>`.
   On this computer's own local trust, Allow is one of the windows that make something
   lasting (docs/ghosts/browser.md §8): alone only while no passkey is set up here, and after
   the first with this browser's passkey touched for `connect-app`, with user verification,
   asked inside the tap. Without it the answer is 428 `enrolled` and no code is issued;
   touched for something else, 400 `purpose`. When this computer has no passkey of its own
   for this address, the sheet says so, shows the terminal command that makes one, and Allow
   stays off. A phone's Allow is unchanged: its sign-in was the passkey.

The page asks `/api/connect/check` again before it draws anything, because a copy served from
the phone's cache would otherwise carry an older answer. The authorize `POST` behind Allow
follows the same rules as every other `POST`: same origin, and a live passkey session.

**The code** is 43 b64url characters and lives for 120 seconds. It is bound to the client, the
exact redirect, the challenge and the session picked, and it works **once**: the first attempt
to redeem it deletes it, whether that attempt succeeds or not.

## 3. The token: `POST /api/connect/token`

```http
POST <base>/api/connect/token
Content-Type: application/json

{ "grant_type": "authorization_code", "code": "…", "code_verifier": "…",
  "client_id": "toolbox", "redirect_uri": "toolbox://connect/done" }
```

```json
{ "access_token": "gfapp_…",
  "token_type": "Bearer",
  "base_url": "https://scratch.example.ts.net",
  "agent": { "id": "cf-personal-acme-web/api-fix", "name": "api-fix", "project": "acme-web", "color": "#87d787" },
  "scope": { "mcp": ["acme_api"], "read": ["notes"], "skills": ["toolbox"] },
  "expires_at": null }
```

- A wrong verifier, a reused code, an expired code, another redirect or another client is
  `400 invalid_grant`, and the app starts over.
- The token is `gfapp_` followed by 43 b64url characters. It has no fixed lifetime
  (`expires_at: null`). It **stops working after 90 days unused**, and the moment it is
  revoked.
- **`base_url` is opaque.** The app sends every later request to `base_url` + the route, and
  never builds the address itself. For a session on this machine it is this server's
  address. For one on a paired machine it is `<this server>/host/<machine>` (section 6).
- **`base_url` never ends in `/`**, wherever it is handed out: the setup link Settings opens,
  `/api/connect/apps`, and this response. An origin configured with a trailing slash is
  trimmed when the base is built. An app that adds a slash of its own anyway is still
  served: a doubled slash where the base meets the route (`<base_url>//api/connect/agent`,
  `<this server>/host/billing-svc//api/connect/agent`, `<base>//connect?…`) is folded to one
  before the request is parsed, so it reaches the same route with the same answer. Only that
  junction is folded. A doubled slash anywhere else in a path is not.

## 4. Using it: `GET /api/connect/agent`

Every app route takes `Authorization: Bearer <token>`:

```json
GET <base_url>/api/connect/agent
{ "agent": { "id": "cf-personal-acme-web/api-fix", "name": "api-fix", "project": "acme-web", "color": "#5fd7d7" },
  "state": "busy", "reachable": true }
```

`state` is one of three:

| state    | the session is                                                  |
|----------|-----------------------------------------------------------------|
| `asleep` | parked or asleep; a turn wakes it first                          |
| `busy`   | working, starting, or waiting on the owner; a turn queues behind |
| `idle`   | ready for a turn                                                 |

`color` is the session's status light as a hex value, the same colour the grid draws:
working `#5fd7d7`, waiting on the owner `#ff5f5f`, ready `#87d787`, starting or at a limit
`#ffd75f`, asleep or unknown `#8a8a8a`.

The turn routes (`POST /api/connect/turns`, `GET /api/connect/turns`,
`GET /api/connect/turns/<id>`) and `POST /api/connect/mcp-auth` check the bearer the same
way. They answer `501 not_implemented` until their handlers are installed.

### Photos and voice notes

A photo goes up on its own first, and the turn names it by id. A voice note is heard on the
agent's machine and comes back as words. The app shows the words for the owner to send or
change, so a note is never a turn by itself.

**`POST /api/connect/attachments`** stores one photo:

```json
POST <base_url>/api/connect/attachments
{ "kind": "photo", "mime": "image/jpeg", "data": "<base64, with no data: prefix>" }
→ 201 { "id": "att_…", "bytes": 286, "expires_at": "2026-12-06T09:00:00.000Z" }
```

- `mime` is `image/jpeg`, `image/png`, `image/heic` or `image/webp`. The bytes are sniffed,
  and they must be what `mime` says.
- A photo is at most 6 MB decoded, in a body of at most 9 MB.
- It is stored the way a photo from the phone's own chat is, by `lib/attach.mjs`: in the
  session's attachment folder, in that session's own profile, under a name the server makes up,
  with a HEIC converted, and counted against the session's quota, which deletes the oldest
  first. `bytes` is the size as stored, after any conversion.
- The id belongs to this token, and it is good for 24 hours. The file is deleted at expiry,
  when the token is revoked, when the app signs out, or when the quota drops it.
- The app is never told the path, and no route serves the bytes back.

**`POST /api/connect/turns`** takes up to four of those ids in `attachments`:

```json
{ "client_msg_id": "m-41", "text": "what is in this photo", "attachments": ["att_…"] }
```

- `text` may be empty when there is at least one attachment. The body is still at most 32 KB.
- Every id must belong to this token and still be alive. One that is not is
  `410 attachment_expired`, and nothing is queued.
- The agent gets the words and then each photo's path, the way the phone's chat writes them:
  `what is in this photo [Image 1: /…/attach/<socket>.<session>/<id>.png]`.
- That turn, and only that turn, may read exactly those files (§9).
- A photo deleted after the turn was taken, and before the turn is handed to the session,
  fails the turn with `turn_failed`, not retryable.

**`POST /api/connect/hear`** turns a voice note into words:

```
POST <base_url>/api/connect/hear
Content-Type: audio/wav
<RIFF/WAVE: 16 kHz, mono, 16-bit PCM, at most 600 s>
→ 200 { "text": "…" }
```

- A note is at most ten minutes, the same ten minutes the phone's own recorder stops at and a
  Telegram voice note may be (one constant, `NOTE_MAX_S` in `lib/transcribe.mjs`). The body is
  at most 19,204,096 bytes: 600 s × 32,000 bytes a second, plus 4,096 for the header. A note
  over 600 s that still fits the byte cap is `413` by its length.
- `text` is `""` when nothing was heard.
- It is the phone's own `/api/voice/hear`, behind the app's token: the same function, the
  same queue and the same whisper.cpp call. A note waits behind one the phone is having heard.
- Nothing is kept: not the audio and not the words. The log line has sizes only.
- One note at a time per token. A second note while the first is being heard is
  `429 rate_limited`.
- A machine with no whisper.cpp, or no model, answers `503 no_transcriber`, not retryable.

### A spoken answer

A turn the owner spoke is answered out loud, the way the Telegram channel answers a voice note,
with the same voice. The app asks for it with `voice: true` on the turn:

```json
POST <base_url>/api/connect/turns
{ "client_msg_id": "m-42", "text": "is the acme-web deploy done", "voice": true }
```

- `voice` is `true` or `false`, or absent. Anything else (`"yes"`, `1`, `null`) is
  `400 bad_request`, and nothing is queued.
- The agent is told what a Telegram voice note's turn is told, in the same words (one constant,
  `HEARD` in `lib/speak-reply.mjs`): the answer will be heard, so it is written to be heard, in
  the language the owner spoke, with no markdown.
- A turn without `voice: true` is exactly what it was before: the same prompt, no `speaking`
  state, and no `audio` key in its reply.

**The states.** A turn goes `queued` (and `waking`, for an asleep session), then `running`,
then `answered` or `failed`. A voice turn has one more, between `running` and `answered`:

| state      | the turn                                                                         |
|------------|----------------------------------------------------------------------------------|
| `speaking` | is answered in words, and its clip is being made. `reply.text` is already there; `reply.audio` is not |
| `answered` | has its words, and `reply.audio` is the clip, or `null` with `reply.audio_error` |

`speaking` ends in `answered` either way: with a clip, or with `audio: null` and the code that
says why (§7). The text is always there, so the app shows the bubble as soon as the turn is
`speaking` and adds the player when it is `answered`. `speaking` lasts at most 270 seconds after
the answer (the speaker's 180, the transcoder's 60, and 30 to spare). Past that the turn is
`answered` with `speak_timeout`. A long-poll (`?wait=`) wakes on the change, like every other one.

**Who speaks it, on the agent's machine.** The first of these that is there:

1. **The owner's speak command**, the `speak_cmd` the Telegram channel uses, read from the same
   config by the same loader. It is given the same 180 seconds and the same 50 MB, and it must
   write Ogg/Opus, as it must for Telegram.
2. **The built-in voice**, the Kokoro that reads replies aloud on the phone, with the same
   voice: `af_heart` for English and `ef_dora` for Spanish, at speed 1.05.

With neither, the turn is `answered` with `no_speaker`. What is spoken is the answer with its
links taken out, as Telegram does it. The links stay in `reply.text`.

**The clip** is AAC in an MP4 container (`.m4a`, `audio/mp4`), one channel. It is transcoded on
the agent's machine: with `afconvert` on a Mac, otherwise with `ffmpeg`. A machine with neither
answers `no_transcoder`. `duration_ms` is the length of the speech. A player may read the
container as about 0.1 s longer, which is AAC's start-up padding. A clip is at most 50 MB.

```json
GET <base_url>/api/connect/turns/t_…?wait=25
→ 200 { "turn": { "id": "t_…", "state": "answered", "created_at": "…",
                  "reply": { "text": "Yes. The acme-web deploy finished at 09:12.", "created_at": "…",
                             "audio": { "id": "au_…", "mime": "audio/mp4", "duration_ms": 2840, "bytes": 18211 } } } }
```

or, when it could not be spoken:

```json
"reply": { "text": "Yes. The acme-web deploy finished at 09:12.", "created_at": "…",
           "audio": null, "audio_error": "speak_failed" }
```

**`GET /api/connect/audio/<id>`** serves the clip:

```
GET <base_url>/api/connect/audio/au_…
Authorization: Bearer <token>
Range: bytes=0-                                  (optional)
→ 200  Content-Type: audio/mp4, Content-Length, Accept-Ranges: bytes, Cache-Control: private, no-store
→ 206  with Content-Range: bytes 0-18210/18211, for a Range
→ 416  with Content-Range: bytes */18211, for a range past the end
```

- The clip belongs to the token whose turn made it. Another token, even of the same app, gets
  `404 audio_gone`, the very answer an unknown id gets.
- It is kept for 24 hours, as a photo is, and deleted at expiry, when the token is revoked, or
  when the app signs out. A revoked token is `401 auth_revoked` at once, and its clips are
  already gone.
- It is made and kept on the agent's machine only. Through a paired box (§6), the box carries
  it and keeps no copy.

## 5. Signing out and revoking

| who            | how                                                   | effect                        |
|----------------|-------------------------------------------------------|-------------------------------|
| the app        | `DELETE <base_url>/api/connect/token` with its bearer | `204`; that token is dead     |
| the owner      | Settings → Connected apps → Revoke                     | after a confirm, the token is dead |
| the owner      | `fleet-connect tokens`, then `fleet-connect revoke <id>` | the same, from a terminal     |
| nobody         | 90 days without a request                              | the token is dead             |

All four take effect on the **next request**, on the running server, with no restart. A
revoked token answers `401 auth_revoked`, and the app drops it and offers to connect again.
Settings lists each token by app, session, project, machine and last use. Neither Settings nor
`fleet-connect tokens` ever shows a token or its hash.

## 6. Several machines: the one signed hop

The phone signs in on one machine (call it the box, `scratch`). The session the owner picks
can run on a paired machine (`billing-svc`). The rule is that **the machine where the agent
runs decides**. The box carries requests and decides nothing.

- **The code** is issued and redeemed on the box. That is where the owner signed in, and
  where the app's `POST /api/connect/token` arrives.
- **The token** is minted on the agent's machine, by one signed `POST /api/connect/mint`
  over the pairing. That machine checks that the app is registered there with the same
  exact redirect, and that the session is one it offers to that pairing. The token comes
  back to the box and is passed straight on to the app, and the box keeps no copy and no
  hash. `base_url` is `https://scratch…/host/billing-svc`.
- **Every later request** arrives at the box as `/host/billing-svc/api/connect/…`. The box
  checks only that a token is present, then forwards ONE signed
  `POST /api/connect/hop {method, path, query, body, bearer, range}` to `billing-svc`.
  `billing-svc` checks the signature, then the bearer against its own store, then serves the
  route. The answer goes back to the app unchanged.
- **The hop is one hop.** The forwarded path must be an app route on the receiving machine;
  a `/host/…` inside it is refused, never forwarded again. A request that reaches the box
  with a pairing or on-behalf header of its own is refused. A token exchange under `/host/`
  is refused. The hop's timeout is 40 seconds, longer than a turn's 25-second long-poll.
- **A photo or a voice note is checked for size at the box.** A photo over 6 MB decoded or a
  body over 9 MB, and a note over 600 seconds or a body over 19,204,096 bytes, are `413` at the
  box and never forwarded. The type is checked on the agent's machine, and its `415` comes back
  through the box unchanged. A note crosses the hop as base64 inside the JSON.
- **The hop is sized for them.** A signed request is otherwise held to 1 MB. A hop from a
  pairing the machine holds may carry up to 9 MB, and the route's own cap still applies to the
  body inside it, so a turn that arrives by hop is still held to 32 KB. A photo's hop waits as
  long as the phone's own forwarded photo does: 30 seconds plus one per 256 KB of base64.
- **A note has a hop of its own**, `POST /api/connect/hop?for=hear`. It may carry 25,671,000
  bytes, a ten-minute note as base64 plus room, and it carries `POST /api/connect/hear` and
  nothing else: any other route inside it is `400 bad_request`. Every other signed request keeps
  its cap. It waits for the note's transfer, plus the time its hearing is given (60 s, plus the
  note's own length). For a ten-minute note that is 128 + 660 = 788 seconds, about 13 minutes.
  That is the ceiling, not the expected time: on the machine this was built on, whisper.cpp
  heard a ten-minute note in 15 seconds.
- **A spoken answer's clip comes back through the hop.** `GET /api/connect/audio/<id>` is served
  on the agent's machine, `Range` included, and its bytes cross back as base64 inside the JSON
  with only their content headers. The box decodes them and answers the app with the same
  status (`200`, `206` or `416`) and headers. It keeps no copy.
- **A machine that does not answer** is `503 agent_offline`, which is retryable: the token
  stays good. A machine no longer paired is `410 agent_gone`.

What that buys: a token minted on the box is worthless on `billing-svc`, and a token revoked
on `billing-svc` is dead through the box at once. Nothing the box holds can stand in for the
agent's machine.

## 7. Errors

Every refusal an app route gives has one shape, so the app acts on `code` without reading the
prose:

```json
{ "error": { "code": "agent_offline", "message": "billing-svc did not answer …", "retryable": true, "retry_after_ms": 5000 } }
```

`retry_after_ms` is also sent as `Retry-After` (in seconds). A `too_large` also carries
`limit_bytes`, the cap it hit, and its `message` names that cap.

| status | code              | meaning                                             | the app should                       |
|--------|-------------------|-----------------------------------------------------|--------------------------------------|
| 400    | `invalid_grant`   | the code is wrong, used, expired or bound elsewhere | start the sign-in again              |
| 400    | `bad_request`     | the request is malformed; more than 4 attachment ids; a `kind` other than `photo`; a `voice` that is not `true` or `false` | fix the request |
| 401    | `auth_revoked`    | no token, or one that was revoked or idle 90 days   | drop the token and offer to connect  |
| 403    | `bad_request`     | an identity header, or a hop that is not one hop    | nothing: this is never a normal call |
| 404    | `audio_gone`      | an audio id that is unknown, another token's, past its 24 hours, or deleted | show the text; the clip is gone |
| 410    | `agent_gone`      | the session, project or pairing no longer exists    | connect again and pick another       |
| 410    | `attachment_expired` | an attachment id that is unknown, another token's, past its 24 hours, or deleted | upload the photo again |
| 413    | `too_large`       | a body over its route's cap: 32 KB; a photo of 6 MB decoded or a 9 MB body; a note over 600 s or 19,204,096 bytes | send less; `limit_bytes` is the cap |
| 415    | `bad_type`        | a photo that is not a JPEG, PNG, HEIC or WebP, or not what `mime` says; a note that is not 16 kHz mono 16-bit PCM WAV | send another encoding |
| 429    | `rate_limited`    | too many requests or refused exchanges              | wait `retry_after_ms`                |
| 501    | `not_implemented` | the route's handlers are not installed here         | say so; do not retry                 |
| 503    | `agent_offline`   | the agent's machine or fleet cannot be reached now  | retry after `retry_after_ms`         |
| 503    | `no_transcriber`  | the agent's machine has no whisper.cpp or no model  | say so and let the owner type; do not retry |

A whisper.cpp run that fails on a machine that has one is `503 agent_offline`, retryable: it
is a failure of that run, not of the note.

A voice turn that was answered and could not be spoken is not an error status. It is
`answered`, with its text, `reply.audio: null`, and `reply.audio_error` set to one of these:

| `audio_error`     | meaning                                                                 |
|-------------------|-------------------------------------------------------------------------|
| `no_speaker`      | no speak command is set and the built-in voice is not installed         |
| `speak_failed`    | the speaker exited with an error, wrote nothing, or wrote something that is not Ogg/Opus; or the transcoder failed |
| `no_transcoder`   | the agent's machine has no `afconvert` (a Mac) and no `ffmpeg`          |
| `audio_too_large` | the speaker's file, or the clip, is over 50 MB                           |
| `speak_timeout`   | the speaker took over 180 s, the transcoder over 60 s, or the whole over 270 s |

None of them is worth asking again for the same turn: the app shows the text.

A turn that was accepted and then failed carries the same `code`, `message` and `retryable` in
its `error`, with `code` `turn_failed`. `retryable` is `false` when sending the message again
cannot succeed (the session no longer exists, or the app was disconnected) and `true` otherwise
(a wake that failed, a busy or locked queue, a turn that ran out of time).

A message from the app is delivered even to a session whose task has shipped: the refusal
`fleet-send` gives a lead for that does not apply to the owner talking through an app.

## 8. Threat model

| threat                                              | what stops it                                                     |
|-----------------------------------------------------|-------------------------------------------------------------------|
| a page sends the owner to `/connect` with its own redirect | the redirect must exactly match a registration; otherwise an error page, and nothing is sent anywhere |
| a code is intercepted on its way to the app         | PKCE S256: the code is useless without the verifier, which never left the app |
| a code is replayed                                  | one attempt, 120 seconds, bound to the client, redirect, challenge and session |
| a page on another origin POSTs the authorize form    | the same-origin rule and passkey session every `POST` here has     |
| a process on this computer allows an app on local trust | once a passkey is set up, Allow takes one touched for `connect-app` now; an empty install is the bootstrap browser.md §8 leaves open |
| the app asks for more than one session              | a token names one session; every route serves only that one       |
| an app is pointed at a work-profile session or a lead | the work profile is never offered or accepted; a lead only when the owner switches leads on |
| a stolen token                                      | revoke from Settings or the terminal, live on the next request; 90 days unused ends it anyway |
| the token store is read                             | sha256 only, `0600`; the store opens nothing                       |
| a compromised or curious box in the middle          | the agent's machine checks every bearer; the box holds no token or hash |
| a forged hop or identity header                     | the hop is signed with the pairing's key; an unsigned on-behalf header is refused on every route |
| a token in a log                                    | `gfapp_` tokens are redacted everywhere `redact()` runs            |

What this does not cover: a phone that is unlocked and in someone else's hands is the owner, as
far as the passkey can tell, the same as for the phone app itself.

## 9. What a turn an app started may use

A message from an app runs as a turn in the session you picked, and that session usually has
a shell and your files. So the turn the app starts is held to the scope you agreed to, and
everything outside it is refused **for that turn**. The turns you start at the desk are
unchanged.

**How a turn is known to be an app's.** The connect dispatcher delivers the app's message with
the prefix `[app:<client> <turn id>] `. The prompt hook sees that and writes a mark,
`<fleet dir>/<socket>.<session>.app`. It is one JSON line:

```json
{"client":"acme-web","turn":"t_…","allow":{"tools":["mcp__acme_docs__*","mcp__claude_ai_Acme_Docs__*"],"deny":["*__complete_authentication"],"read":["/Users/you/notes/acme.md","/Users/you/skills/acme-docs"],"skills":["acme-docs"]}}
```

The turn's `Stop` removes the mark. The next turn that is not the app's also removes it, because
an Esc ends a turn without a `Stop`.

**A photo widens `read` for one turn.** A turn that carries photos (§4) has each photo's
absolute path added to the `read` in its mark. A root that is a file covers that file alone, so
the turn may read its own photos and nothing else in the attachment folder, and may not search
the folder. The next turn's mark is written from the token's scope again, so a photo cannot be
read by a turn that did not carry it. The token's stored scope never changes.

**The guard.** `hooks/fleet-telegram-guard.sh` is the PreToolUse hook that already holds a
Telegram turn to its allowlist. It runs on every tool call in every session and looks for a
mark on the session's socket. When this session has an app mark, it hands the call to
`lib/connect-guard.mjs`, which decides. A refusal is exit 2 with the reason on stderr. The model
reads that reason, which says what the turn may use, and answers in words. A refused tool is
not an error for the app.

A call is allowed when one of these holds:

- **`ToolSearch`.** It always runs. It only loads tool schemas, and a deferred MCP tool cannot
  be called until it has.
- **An MCP tool that matches a `tools` glob and no `deny` glob.** `*` matches any run of
  characters and `?` matches one. Every other character, `[` included, is itself. A `deny`
  glob refuses a name whatever else would allow it. The fleet's own tools (`mcp__ghostfleet__*`)
  never run in an app turn, even under `mcp__*`. A `fleet_send` to the same session would run
  later as an ordinary turn with every tool. `tools` grants MCP tools only, so a scope that
  says `Bash` or `*` still opens no built-in tool.
- **`Read`, `Glob`, `Grep` or `LS` inside a `read` root.** Every path the call touches must
  resolve inside a root.
- **`Skill`, for a name on `skills`.**

Everything else is refused: the shell, file writes and edits, notebooks, subagents, web fetch
and search, the todo list, questions to the desk, and every other MCP.

**How paths are checked.**

- Each root is resolved once, after symlinks. A path is inside it when its real path is the
  root or under it. A root that is a file covers that file alone. A root written as
  `<folder>/**` means the folder.
- A root at your home directory or above covers nothing. Such a scope would hand the app
  `~/.ssh` under the name of reading your notes.
- Refused before anything is resolved:
  - A relative path.
  - A path with a control character in it.
  - A path with `..` anywhere in it, even one that stays inside a root.

  **Why every `..` is refused.** Take `a/link/../b`. A tool that tidies the path before
  opening it reads `a/b`. The kernel follows `link` first, then goes up from wherever that
  landed. One of those readings can stay inside a root while the other leaves it. So a path
  the two could read differently is refused instead of guessed at. Give the path without the
  `..`.
- The path must then resolve, by the kernel's own answer (`realpath`). A file that does not
  exist, or a link that points nowhere, is refused.
- A symlink is followed:
  - one inside a root that leads outside is refused;
  - one outside that leads into a root is allowed.
- `Grep` and `Glob` with no `path` search the working directory, so that directory must be
  inside a root too.
- A folder that `Grep`, `Glob` or `LS` searches is walked first. Every symlink under it must
  land inside a root, and the walk follows a link into its target folder. Claude Code's `Glob`
  follows links in some modes, so a link to `~/.ssh` inside a root would otherwise put
  `~/.ssh` in the search. A folder of more than 20,000 entries is refused as too large to
  check.
- A `Glob` pattern, or `Grep`'s `glob`, may not start with `/` or `~` or contain `..`. Claude
  Code rebases an absolute pattern onto another folder. Give the folder as `path` and a
  relative pattern.

**It fails closed.** A mark the guard cannot trust refuses everything except `ToolSearch`.
That covers a mark that:

- does not parse;
- holds more than one record;
- is empty or a dangling link;
- has no `allow` object;
- has a field that is not a list of plain strings.

A `deny` the guard cannot read must not turn into "deny nothing". So one bad field makes the
whole mark bad, not just that field empty. An empty list grants nothing. A machine with no
`node` refuses every call in an app turn, and so does a runtime missing
`lib/connect-guard.mjs` or a check that crashes. The only way a call gets through is a check
that ran and allowed it.

**One turn with two marks.** If a turn carries a Telegram mark as well, a call must pass both.
So two marks never add up to more than either one allows.

**What it costs.** A tool call in a session with no mark pays one pass over the fleet
directory in the C locale, about 1 ms. It does not start a process. That pass replaced the two
per-kind globs the Telegram guard had, which cost 4 to 5 ms under a UTF-8 locale on bash 3.2.
The whole hook, measured on a 2100-entry fleet dir, went from 12.2 ms to 8.5 ms per call. A
call in an app turn also pays one `node` start.

**What it is not: a sandbox.** An MCP tool the scope names runs with that MCP's own authority,
its write tools included. The guard decides which tools the turn may call. It does not decide
what those tools do.

To see what an app's turn may use, in the words the refusal uses:

```bash
node lib/connect-guard.mjs --may <fleet dir>/<socket>.<session>.app
```

### Under codex

codex runs the same guard: `hooks/codex-fleet-event.sh` hands it every PreToolUse, and codex
blocks a call when the guard exits 2. Three things differ:

- **`write_stdin` is not checked.** It types into a process an earlier turn left running, and
  codex sends no PreToolUse for it. An app turn cannot start a shell, but it could type into
  one a desk turn left open. This is the same gap
  [the Telegram guard has](TELEGRAM.md#3-link-a-session-and-wire-the-guard).
- **Reading files and skills give a codex session nothing.** codex reads files with its shell
  and has no `Read`, `Glob`, `Grep`, `LS` or `Skill` tool. Its shell is refused, so under
  codex an app turn can use only the scope's MCP tools.
- **The model calls tools from a script.** Each tool a script calls goes through the guard on
  its own, and a refused one fails the script with the guard's reason.

## 10. Tests

`./test/run.sh "connected apps: authorize and token"` runs real servers on their own ports,
with a fake home each, and checks every row above in both directions:
`test/helpers/connect-check.mjs authorize` covers one machine, and `pair` covers a box and the
machine the agent runs on.

`./test/run.sh "connected apps: photos and voice notes"` runs
`test/helpers/connect-media-check.mjs` the same way, `local` and then `pair`, over every route
and error code in §4 and §7. Its whisper-cli is a stub that writes a marker word, so the rows can
search every file afterwards for the word and for the audio's bytes. Its notes are generated
tones, a ten-minute one among them, never a recording. Then `voice` and `voice-pair` do the
same for a spoken answer, on one machine and through a box. The speaker is a stub that writes a
real one-second Ogg/Opus, and the built-in voice is a stub worker that writes a tone. The clip is
made by the machine's real transcoder and read back by a real player (`ffprobe` or `afinfo`).
Those two modes are skipped on a machine with no transcoder or no player. The per-turn `read` is
checked in `"connected apps: turns queue and reply"`, which runs the real guard hook against the
mark a photo turn writes.

`./test/run.sh "connected apps: Settings' switch on a paired machine and the setup link, in a real browser"`
runs `test/helpers/connect-settings-check.mjs` on the fixture backend, at a phone's width and a
desk's. It covers the paired machine's switch with and without the pairing's permission, a
refusal and a machine that does not answer, and the setup link's sheet, with and without the
page hiding. The daemon's half of the remote switch is in the `pair` run above.

## 11. When an MCP server needs a sign-in

A turn an app started may find that an MCP server in its scope needs a login. At the desk,
Claude Code answers that with a tool, `mcp__<server>__authenticate`, whose result is an authorize
URL for a person to open in a browser. In an app's turn nobody is at the desk, so the URL goes
to the app, which signs in on the phone with one tap. The turn waits for it and then runs again.

1. **The capture.** The agent calls `mcp__<server>__authenticate`, which the turn's scope must
   allow (the guard above decides). `<server>` is what sits between `mcp__` and the last `__`,
   so both spellings work: `mcp__acme_docs__authenticate` for a server set up on this machine,
   and `mcp__claude_ai_Acme_Docs__authenticate` for a claude.ai connector. The mod's PostToolUse
   hook (`mods/ghostfleet/hooks/login-capture.mjs`, through its copy of `lib/connect-reauth.mjs`) reads the
   authorize URL from the tool's result and puts the turn in `needs_auth`:

   ```json
   {"state": "needs_auth",
    "error": {"code": "mcp_auth_needed", "message": "acme_docs needs a sign-in", "server": "acme_docs", "retryable": true,
              "auth": {"id": "a_…", "authorize_url": "https://…/authorize?…&redirect_uri=http%3A%2F%2Flocalhost%3A47123%2Fcallback&state=…",
                       "expires_at": "…"}}}
   ```

   The sign-in is pending for **10 minutes**. In an app's turn it goes to the app only: the
   desk's own pending-login record and its Telegram notice are not written, because the code
   the sign-in ends with works once, and two surfaces offering it would race for it.
2. **The hold.** The run then ends. Its `Stop` does not answer the turn and does not fail it:
   the agent's last message ("open this link") is not the reply. The app keeps long-polling the
   same turn id and sees `needs_auth`. While a turn is held, the agent's line waits behind it,
   since the next turn would ask the same server to sign in again. If 10 minutes pass with no
   sign-in, the turn fails with `turn_failed`.
3. **`POST /api/connect/mcp-auth {"auth_id": "a_…", "redirect": "http://localhost:47123/callback?code=…&state=…"}`.**
   The app sends the callback its sign-in ended on. It is taken only when all of these hold:
   - the `auth_id` is pending for this token, which means this token's agent;
   - it has not expired;
   - the redirect is `http(s)://localhost` or `http(s)://127.0.0.1`;
   - its origin and path are the `redirect_uri` in the pending `authorize_url`;
   - it carries one `state`, equal to that URL's.

   An `auth_id` that belongs to another token is `400 auth_mismatch`, exactly like one that
   never existed, and so is one already used. Expiry is `409 auth_expired`. Success is
   `202 {"turn": …}` with the held turn back in `queued`, and the sign-in is used up. The
   redirect is **never fetched**: nothing listens there.
4. **The step.** One step is delivered to the agent through the same line and the same wake
   path as a turn. Its prompt starts `[app-auth:<client> <turn id>] ` instead of
   `[app:<client> <turn id>] `. Its handoff has `kind: "auth"`, and the prompt hook takes a
   handoff only for the prefix of its kind. Its mark allows one tool,
   `mcp__<server>__complete_authentication`, for the same server. The guard always lets
   `ToolSearch` through, so the tool's schema can load. The prompt says to call that tool with
   the callback URL and do nothing else. The URL goes last, on a line of its own. The step's
   `Stop` writes `<turn>.authed`, naming the sign-in it finished. It is never read as the turn's
   answer.
5. **The re-run.** After the step, the held turn's own text and context are delivered again as
   the same turn id: `queued`, then `running`, then `answered`. If the login did not take, the
   re-run asks for it again, and that is a new `needs_auth` with a new `auth_id`. At most two
   sign-ins per turn: the third time the turn asks, it fails with `turn_failed` and says the
   sign-in did not take.

**Claude sessions only.** The capture is a Claude Code tool and a PostToolUse hook in the
ghostfleet mod. A codex session has no `authenticate` tool, so its app turns never reach this.
With the mod switched off (`CLAUDE_FLEET_MOD=off`), nothing captures the URL either. The turn
is then answered in words, the link included.

**A claude.ai connector that has no URL.** A connector's `authenticate` can answer with
`{"status": "unsupported", "message": "…run /mcp…"}` and no URL at all: that connector signs
in only at the desk. Nothing is held then. The turn goes on and is answered in words, as for a
tool its scope does not reach.

**One limit, observed on Claude Code 2.1.336.** A token that expires under a running session
does not bring `authenticate` back, so that session raises no re-auth until it is restarted.
Details, and how to run this section live against a throwaway server:
[test/helpers/mcp-oauth-stub.md](../test/helpers/mcp-oauth-stub.md).

`./test/run.sh "connected apps: MCP re-auth"` drives the real hooks, the guard and the handlers
against a scripted session in a real tmux server, one expirable login of its own included. It covers each row above in both directions,
for both spellings.

### The sign-in prompt

Before `mcp__<server>__complete_authentication` runs, Claude Code asks at the desk. The
default is **No**, and no hook or allow rule answers it:

```
 Tool use
 acme_docs — Complete Authentication Tool: (MCP)
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 callback_url:
   │ http://localhost:47123/callback?code=…&state=…
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 …
 Do you want to proceed?
 ❯ No
   Yes
 Esc to cancel · Tab to amend
```

Digits and letters do nothing in this dialog. Down, then Enter, approves it, and Escape
declines it. Left alone it is a need-you, like every other permission dialog: Claude Code fires
its permission Notification about six seconds in. So by default the step waits for the owner
at the desk, and a one-tap re-auth is not one tap.

**A switch per connection, off by default.** With the switch on, the server's connect
dispatcher answers that one dialog itself. It does so only when every one of these holds,
checked in this order on every tick while the step is out. Anything else is left on the pane
and stays a need-you.

1. **The switch is on for this connection, and only the owner turned it on.** The switch is
   `approve_signin` on the token's own row in `tokens.json` (`lib/connect-auth.mjs`,
   `setSigninSwitch`). A new token starts with it off, so connecting the app again turns it
   off. It is on for **one** connection at a time: turning it on for a second one is refused,
   naming the first. The owner turns it on in one of two ways:
   - **Settings → Connected apps → the app's row → "Approve its sign-in prompt"**, confirmed,
     then a passkey touched for it (`POST /api/connect/apps/approve-signin`). Local trust does
     not stand in for the passkey here. A token on a paired host is flipped from here, over the
     pairing (below).
   - **`fleet-connect approve-signin <token id> on`**, which asks at its own terminal
     (`/dev/tty`, never stdin) for the app's id to be typed. With no terminal it refuses.
   - Turning it **off** takes neither: `fleet-connect approve-signin <token id> off`, or the
     same switch in Settings.

   The app's own bearer cannot reach the route, cannot read the switch, and gets nothing that
   names it. The fleet guard refuses an agent's attempt to turn it on, by either route, or to
   write `tokens.json` by hand (`hooks/fleet-guard.sh`).

   **A token on a paired machine.** The phone signs in on the box (`scratch`), and the token
   lives on the machine its agent runs on (`billing-svc`). Settings on the box lists it, and its
   switch is flipped there over the one signed hop that revoke also uses:
   - **On** is checked for a passkey on the box, which is the machine it was enrolled on, and
     only then sent, as a signed `POST /api/connect/signin-switch {id, on, passkey}` that says
     the passkey was checked there. Without a fresh passkey the box answers `400` with
     `needs: "passkey"` and sends nothing.
   - `billing-svc` takes an on only from a pairing it lets act on it: the same per-pairing
     switch that lets the box's fleet tools send, interrupt and spawn there, off by default, and
     turned on **on `billing-svc`** with `fleet-serve pair --agents on scratch`. Without it the
     answer is `403` with `needs: "agents"` and that command, and the box passes both on.
     Settings reads the permission before any tap: where it is off, the switch is drawn off and
     dimmed, and a tap opens a sheet with the command and where to run it. An on that does not
     say a passkey was checked is refused there too.
   - **Off** crosses with neither a passkey nor the permission.
   - The route is for a paired host only. The signed-in owner, an unsigned or forged request, and
     a session's fleet tools on the box (`agent:` on-behalf) are all refused.
   - Both ends audit, as `connect_signin_switch`. The box's row carries `via: "proxy"`, the
     machine's key as `host`, and `confirmed: "passkey"` for an on. The row on `billing-svc`
     carries `via: "proxy"`, the box as `origin_host`, the asking client as `origin_client`, and
     `confirmed: "passkey@scratch"` for an on, which says where the passkey was checked.
   - A machine that does not answer, or one that refuses, is said in a toast (the pairing's
     refusal opens the sheet instead), and the switch goes back to what the list reads. The box
     answers `502` with `unreached: true` for a machine that does not answer, never a `401`,
     which would sign the phone out.
2. **It is the step's own dialog.** `lib/permission-dialog.mjs`, `signinDialog`, reads the
   pane. It must find this dialog and no other: the kind line `Tool use`, the heading
   `<server> — Complete Authentication Tool: (MCP)`, exactly one argument, `callback_url`, and
   the No/Yes menu at the bottom of the pane with no input box after it. The tool it names must
   be `mcp__<server>__complete_authentication` for the server **this step** is signing in to,
   and the URL it shows must be the callback the app posted. That URL is the one check the
   dialog's own warning asks a person to make. Another server's prompt is left alone, and so is
   another callback.
3. **The step is in flight.** The turn's step record names the sign-in, and its `auth.json`
   agrees. The agent's mark allows exactly this one tool for this turn. Its armed line says this
   step, this sign-in, was submitted. The step has not ended (`<turn>.authed`). The sign-in's
   own 10-minute window has not closed.
4. **Once per sign-in.** A claim file, `<turn>.approved-<auth id>`, is created with `O_EXCL`
   before any key is sent. A second dialog in the same step, or a second server process, finds
   it and leaves the dialog alone.
5. **Logged.** Every approval is recorded in four places:
   - a line in the turns log, naming the turn, the token, the app and the server;
   - an audit row, `connect_signin_approve`, whose subject is `<token id>:<server>`;
   - a `connect.approve` event in the agent's fleet memory, with the connection, app, client,
     server, turn and time;
   - `approve_signin.last` on the token's row, which Settings shows as "approved its sign-in
     prompt at 15:42 (acme_docs)".

   None of them carries the callback.
6. **Not the fleet-wide setting.** This is the owner's standing answer to one question, for one
   connection. It does not read, set or rely on "agents can approve tool calls", and
   `fleet-answer` still refuses to approve a permission dialog for an agent, as before. For this
   dialog it refuses every key to everyone (an agent, `--human-approved`, the phone): the general
   reader knows it as a sign-in prompt (`lib/permission-dialog.mjs`, exit 13), and its refusal, the
   phone's card and the inbox's line all say it is answered at the desk or by this switch. That
   includes the bottom of one the pane is too small to show whole, which is how a detached
   session (80×24) draws it: read as a sign-in it cannot name, with no server and no callback,
   and refused the same way. Only the dispatcher's own three steps below send it a key, and they
   read the whole prompt, never the cut one.

**Never blind.** The keys go the way `fleet-answer` sends them, to the session's own pane, and
only after reading it:
1. Down.
2. A second read, which must show the same dialog (the same fingerprint) with Yes highlighted.
3. Enter.

If the pane changed in between, no Enter is sent, and the claim is already spent: a crash costs
the step its one answer, never a second one.

The dispatcher answers within about a second, which is before Claude Code's Notification, so an
approved prompt raises no need-you. A prompt left alone gets one line in the turns log saying
why: `a prompt for mcp__acme_kb__complete_authentication`, `answered once`, `window closed`,
`not this connection`.

`./test/run.sh "the MCP sign-in prompt"` proves the detector against captures of the real
dialog, at full width, at 56 columns and cut off by a pane too small for it, in both directions. `./test/run.sh "connected apps: MCP
re-auth"` runs the dialog in the scripted session against these cases:
- the switch off;
- the switch on, which goes through the expirable login;
- another server's prompt;
- a second prompt;
- a closed window;
- what is logged.

`./test/run.sh "connected apps: authorize and token"` covers who can turn the switch on, against
a real `fleet-serve`.
