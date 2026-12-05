# Running Connect's MCP re-auth live, against a login of its own

`mcp-oauth-stub.mjs` is an MCP server with one tool, `whoami` (it returns `ok`), behind an OAuth
login that you can expire. No other session shares that login, so
[docs/CONNECT.md §11](../../docs/CONNECT.md#11-when-an-mcp-server-needs-a-sign-in) can be run for
real without signing anything else out.

## What Claude Code 2.1.336 does (read this first)

Observed in a scratch interactive session with its own config dir, against this stub.

- **A session started without a valid token** offers `mcp__<server>__authenticate` and
  `mcp__<server>__complete_authentication`, and not the server's tools.
- **A token that expires under a running session does not bring `authenticate` back.** The call
  fails with `needs you to sign in again (run /mcp to re-authenticate)`, and calling
  `authenticate` then answers `Its MCP server … needs the user to re-authorize it … Continue
  without this tool`. So that session raises **no** app re-auth. Restart it after expiring.
- **`complete_authentication` asks at the desk.** A permission dialog ("Claude submitted this
  URL. Approve only if you started this sign-in…"), default **No**, appears even with
  permissions bypassed, and neither an allow rule nor a PreToolUse or PermissionRequest hook
  that answers `allow` got past it. Somebody has to answer it, or the re-auth step does not end.
  Its keys: digits and `y` do nothing; Down, then Enter, approves; Escape declines.
  `PermissionRequest` fires at once, and the `permission_prompt` Notification about six seconds
  later (not at all when it is answered first). With the connection's sign-in switch on,
  ghostfleet answers it itself, in that connection's re-auth step only
  ([§11, "The sign-in prompt"](../../docs/CONNECT.md#the-sign-in-prompt)).
- **`claude -p` offers neither tool.**

## 1. Start the stub and give its sign-in page an https address

The app opens the authorize page on a phone, and the capture takes an `https` URL only. The stub
listens on `127.0.0.1` and nothing else, so forward **only** `/authorize` to it. With Tailscale
(check `tailscale serve status` first, and use a port nothing is serving on):

```sh
PORT=8765
STATE="$(mktemp -d)"
tailscale serve --bg --https=8443 --set-path=/authorize "http://127.0.0.1:$PORT/authorize"
node test/helpers/mcp-oauth-stub.mjs serve --port "$PORT" --state "$STATE" \
    --authorize-url "https://<this machine>.<tailnet>.ts.net:8443/authorize"
```

The token and registration routes are called by Claude Code on this machine and need no front.
Opening the authorize page **is** the approval: there is no form, so keep the front up only for
the test. The log is `$STATE/log` (logins, expiries and calls, no tokens).

## 2. Add it to one scratch session

Use a folder that holds that one session and nothing else, registered as a fleet project of its
own. `--scope local` writes the server under that folder only, in the profile's own config, so no
other session sees it. Run these from the folder, with `CLAUDE_CONFIG_DIR` set to the profile the
session runs under:

```sh
claude mcp add --scope local --transport http acme_stub "http://127.0.0.1:$PORT/mcp"
```

Then restart that session, so it reads the new config
(`fleet-restart -s <socket> --session <name> --no-continue`).

Give the app the tool: add `--mcp 'mcp__acme_stub__*'` to its registration
([§1](../../docs/CONNECT.md#1-register-the-app-on-the-machine-its-agent-runs-on), keeping its
other flags), then have the app sign in again and pick the scratch session. A token's scope is
copied when it is issued.

## 3. Run it

1. From the app: `Call the acme_stub whoami tool. If it needs a sign-in, call its authenticate
   tool.` The session has never signed in, so this already raises the re-auth. Finish it as in
   step 4 below; the reply is `ok`.
2. Expire the login, **then restart the session** (see above for why):

   ```sh
   node test/helpers/mcp-oauth-stub.mjs expire --port "$PORT"
   fleet-restart -s <socket> --session <name> --no-continue
   ```

3. From the app, send the same message.
4. What should happen:
   - the turn goes to `needs_auth`, `error.code` `mcp_auth_needed`, `error.server` `acme_stub`,
     with `error.auth.authorize_url` on the https address from step 1;
   - the app opens it; the page redirects at once to `http://localhost:<port>/callback?code=…&state=…`,
     which the app posts to `/api/connect/mcp-auth` and gets `202`;
   - at the desk, the scratch session shows the dialog for `complete_authentication`. **A person
     answers Yes** (Down, then Enter). Until then the app sees the turn `queued`. With the
     switch on for the app's connection (`fleet-connect approve-signin <token id> on`, at the
     desk), ghostfleet answers it within about a second instead, and the turns log says
     `approved <app>'s sign-in prompt for acme_stub (switch on)`;
   - the turn runs again and is `answered`, and `$STATE/log` ends with `login: a new token` and
     `call whoami: ok`.

To see the other direction, expire and restart, then ask for `whoami` **at the desk**: the
sign-in is the desk's own, and the app sees nothing.

## 4. Put it back

```sh
tailscale serve --https=8443 --set-path=/authorize off
claude mcp logout acme_stub
claude mcp remove --scope local acme_stub
```

Stop the stub (Ctrl-C), remove its state folder, and restore the app's registration.

## What the suite covers and what it does not

`./test/run.sh "connected apps: MCP re-auth"` runs the stub, expires it, and drives the real
capture, hooks, guard and handlers. The session there is a script
(`mcp-oauth-client.mjs` is its half of the login), so the three behaviours of the real
`claude` above are **not** covered by any test.
