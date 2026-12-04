# Connected apps

A connected app is another program on the owner's phone that talks to ONE of their agents.
It signs in once, through the passkey the phone already uses for ghostfleet, and the owner
picks which session it may talk to. After that the app holds a bearer token that reaches that
one session and nothing else: no other session, no other project, and none of the fleet's
own routes.

This document covers the sign-in half: registering an app, the sign-in page, the code and its
PKCE, the token, revoking it, and the one signed hop to a paired machine. What an app does with
its token, sending a turn and reading the answer, is the turn routes' own (they answer `501`
until their handlers are installed). The examples use the demo fleet's names: an app called
`toolbox`, the projects `acme-api` and `acme-web`, the sessions `api-fix` and `docs-pass`,
and the paired machines `scratch` and `billing-svc`.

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
  without anyone typing an address.
- `--mcp`, `--deny`, `--read` and `--skill` are the scope. They are copied into each token
  when it is issued, and the turn's own guard enforces them. A `--read` root is stored
  resolved (`realpath`), so a symlink cannot later point it somewhere else. The consent
  sheet shows the scope in words (server names, folder names, skill names), never a path.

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
   app remembers. On this computer over direct localhost, local trust stands in for it, as
   it does everywhere else.
3. **The picker.** It lists live sessions in the owner's own profiles, on this machine and
   on every paired machine where the app is registered with the same redirect. It never
   lists the work profile. A project's lead is left out unless "Show project leads" is on,
   because a lead runs the whole project, and an app that talks to one by accident has been
   handed the fleet. Each row shows the session's status colour and whether it is asleep,
   idle or busy.
4. **Consent**, a modal on a desktop and a bottom sheet on a phone. It names the app, the
   session, and what the app may use. **Allow** redirects to
   `toolbox://connect/done?code=<code>&state=<state>`. **Cancel**, from the picker or the
   sheet, redirects to `toolbox://connect/done?error=access_denied&state=<state>`.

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
  `POST /api/connect/hop {method, path, query, body, bearer}` to `billing-svc`.
  `billing-svc` checks the signature, then the bearer against its own store, then serves the
  route. The answer goes back to the app unchanged.
- **The hop is one hop.** The forwarded path must be an app route on the receiving machine;
  a `/host/…` inside it is refused, never forwarded again. A request that reaches the box
  with a pairing or on-behalf header of its own is refused. A token exchange under `/host/`
  is refused. The hop's timeout is 40 seconds, longer than a turn's 25-second long-poll.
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

`retry_after_ms` is also sent as `Retry-After` (in seconds).

| status | code              | meaning                                             | the app should                       |
|--------|-------------------|-----------------------------------------------------|--------------------------------------|
| 400    | `invalid_grant`   | the code is wrong, used, expired or bound elsewhere | start the sign-in again              |
| 400    | `bad_request`     | the request is malformed                            | fix the request                      |
| 401    | `auth_revoked`    | no token, or one that was revoked or idle 90 days   | drop the token and offer to connect  |
| 403    | `bad_request`     | an identity header, or a hop that is not one hop    | nothing: this is never a normal call |
| 410    | `agent_gone`      | the session, project or pairing no longer exists    | connect again and pick another       |
| 413    | `too_large`       | a body over 32 KB                                   | send less                            |
| 429    | `rate_limited`    | too many requests or refused exchanges              | wait `retry_after_ms`                |
| 501    | `not_implemented` | the route's handlers are not installed here         | say so; do not retry                 |
| 503    | `agent_offline`   | the agent's machine or fleet cannot be reached now  | retry after `retry_after_ms`         |

## 8. Threat model

| threat                                              | what stops it                                                     |
|-----------------------------------------------------|-------------------------------------------------------------------|
| a page sends the owner to `/connect` with its own redirect | the redirect must exactly match a registration; otherwise an error page, and nothing is sent anywhere |
| a code is intercepted on its way to the app         | PKCE S256: the code is useless without the verifier, which never left the app |
| a code is replayed                                  | one attempt, 120 seconds, bound to the client, redirect, challenge and session |
| a page on another origin POSTs the authorize form    | the same-origin rule and passkey session every `POST` here has     |
| the app asks for more than one session              | a token names one session; every route serves only that one       |
| an app is pointed at a work-profile session or a lead | the work profile is never offered or accepted; a lead only when the owner switches leads on |
| a stolen token                                      | revoke from Settings or the terminal, live on the next request; 90 days unused ends it anyway |
| the token store is read                             | sha256 only, `0600`; the store opens nothing                       |
| a compromised or curious box in the middle          | the agent's machine checks every bearer; the box holds no token or hash |
| a forged hop or identity header                     | the hop is signed with the pairing's key; an unsigned on-behalf header is refused on every route |
| a token in a log                                    | `gfapp_` tokens are redacted everywhere `redact()` runs            |

What this does not cover: a phone that is unlocked and in someone else's hands is the owner, as
far as the passkey can tell, the same as for the phone app itself.

## 9. Tests

`./test/run.sh "connected apps: authorize and token"` runs real servers on their own ports,
with a fake home each, and checks every row above in both directions:
`test/helpers/connect-check.mjs authorize` covers one machine, and `pair` covers a box and the
machine the agent runs on.
