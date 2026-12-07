# Ghosts for a company

Today [Ghosts](ghosts.md) serves one person on their own machine. This page is the plan, and the
contract between the pieces, for a company that installs it once on its own Linux VM and gives
each employee their own Ghosts from the browser. Nobody but the admin who installs it ever opens
a terminal.

It is part of the Team edition, so everything here lives in `ee/` (see
[LICENSING.md](LICENSING.md)). Without Team installed, one person's Ghosts works exactly as
[ghosts.md](ghosts.md) describes, and a suite row holds it to that.

## The shape in one paragraph

Each person gets **one container**: their own ghosts home, their own Claude Code login, their own
secrets store and their own limits. Inside it runs the same single-person Ghosts as today. The
**Team server** is the only door: it signs people in with a passkey, and it relays a person's
requests to their container and nobody else's. The **provisioner** is the only thing that can
talk to the container runtime. It is a small separate service with five verbs for one id, on a
unix socket that only the Team server can open. A **firewall table** gives every container the
internet and nothing else: not the host, not the other containers, not the VPC, not the cloud's
metadata address. Deleting a person deletes their container and their volume.

## Architecture

```
                         the internet
                              │  https://ghosts.acme.example
                              ▼
 ┌──────────────────────── the company's Linux VM ───────────────────────────────────────┐
 │                                                                                        │
 │   Caddy (container, pinned by digest, host network + host userns, NET_BIND only)       │
 │     :443 TLS: automatic certificate, or the company's own private-CA certificate       │
 │        │                                                                               │
 │        ▼ 127.0.0.1:8790                                                                │
 │   Team server  (systemd, user `ghostfleet`)                                            │
 │     passkeys, invites, roles, seats, usage, the admin's screens                        │
 │     /api/space/*  ──── relays the signed-in person's calls to THEIR container only ──┐ │
 │        │                                                                             │ │
 │        │ /run/ghostfleet-prov/provisioner.sock  (0660, group ghostfleet; + token)    │ │
 │        ▼                                                                             │ │
 │   Provisioner  (systemd, user `ghostfleet-prov`, the only member of `docker`)        │ │
 │     create · start · stop · archive · delete · status, for one id; audit.jsonl       │ │
 │        │                                                                             │ │
 │        ▼ docker CLI                                                                  │ │
 │   Docker Engine (userns-remap on)                                                    │ │
 │     ┌───────────── gft20001 ─────────────┐   ┌───────────── gft20002 ────────────┐   │ │
 │     │ gfc-ana   uid 20001, read-only /   │   │ gfc-ben   uid 20002, read-only /  │   │ │
 │     │  gate :8790  ◄───────────────────────────────────────────────────────────────────┘ │
 │     │   └► fleet-serve (Ghosts) :8797 lo │   │  gate :8790                       │     │
 │     │       tmux · claude · ghosts       │   │   └► fleet-serve · claude · ghosts│     │
 │     │ volume gfv-ana → /home/ghost       │   │ volume gfv-ben → /home/ghost      │     │
 │     └────────────────┬───────────────────┘   └────────────────┬──────────────────┘     │
 │                      │                                        │                        │
 │   nft table inet ghostfleet_team: from gft* only the internet; nothing to the host,    │
 │   to another gft*, to private, link-local (169.254/16), CGNAT or multicast addresses   │
 └──────────────────────┼────────────────────────────────────────┼────────────────────────┘
                        ▼                                        ▼
               api.anthropic.com, the web            (the same, and nothing else)
```

Arrows are the only connections that exist. The Team server opens connections to a container's
gate; a container never opens one to anything on the VM.

## The pieces and their contracts

Paths below are on the VM. `ROOT` is the installed release, `/opt/ghostfleet/current`.

| Piece | Where in the repo | Runs as | Owner tonight |
|---|---|---|---|
| Provisioner | `ee/ghosts-team/provisioner/` | `ghostfleet-prov` | sub-lead |
| Firewall table | `ee/ghosts-team/net/` | root, oneshot | sub-lead |
| Space image, entry, gate | `ee/ghosts-team/space/` | the person's uid, in the container | sub-lead |
| Team server: spaces relay | `ee/team/server/spaces.mjs` | `ghostfleet` | sub-lead |
| Team server: people (invites, passkeys, leave, usage) | `ee/team/server/people.mjs`, `passkey.mjs` | `ghostfleet` | worker `gt-people` |
| Connect Claude | `ee/ghosts-team/space/login.mjs`, its Team route and sheet | both | worker `gt-people` |
| Installer | `ee/install/`, reached from `bin/npx-install.mjs` | root, once | worker `gt-install` |
| Caddy (HTTPS) | written by the installer | uid 0 holding only `NET_BIND_SERVICE` | worker `gt-install` |

**Caddy and user namespaces.** With `userns-remap` on, Docker refuses `--network host` unless the
container also takes `--userns=host`, so Caddy cannot be remapped like a space. It runs pinned by
digest with `--network host --userns host`, `--cap-drop ALL --cap-add NET_BIND_SERVICE`,
`no-new-privileges`, a read-only root, its Caddyfile and certificate mounted read-only, its data in
a labelled volume bound to `/var/lib/ghostfleet/caddy` (root:root 0700), and no Docker socket. It
stays uid 0 because a non-root Caddy cannot bind below 1024 here: the installer's rig measured
uid 65534 refused on :444 with `no-new-privileges` on AND off, so the image's file capability on
`/usr/bin/caddy` does not take effect under `--userns host` on a remapped daemon, and Docker grants
a non-root user no ambient capability. As uid 0 without `DAC_OVERRIDE` it writes only what root
owns, which is why its data directory is root's and 0700. The alternative, for the owner to
choose: Caddy's release binary pinned by checksum, run by systemd with `DynamicUser=yes` and
`AmbientCapabilities=CAP_NET_BIND_SERVICE`, which drops the uid 0.

### 1. The provisioner

A node script with no dependencies. It listens on **one unix socket and nothing else**: no TCP
port, ever.

- **Socket:** `/run/ghostfleet-prov/provisioner.sock`. The directory is `0750
  ghostfleet-prov:ghostfleet`, the socket `0660`. So only the provisioner's own user and the Team
  server's group can connect; every other local user gets `EACCES` from the kernel before a byte
  is read.
- **Token:** every request carries `Authorization: Bearer <token>`, compared in constant time.
  The token is in `/etc/ghostfleet/provisioner.token` (`0440 ghostfleet-prov:ghostfleet`). A
  request without it is refused with 401 and audited. The socket mode is the wall; the token is
  the second lock, so a mistake in one does not open the door.
- **Config:** `/etc/ghostfleet/provisioner.json`, root-owned, read at start. It names the image
  **by content** (the bare image id `sha256:…` that `build.sh` prints, or `name@sha256:<digest>`), the limits, and the state and audit paths. Nothing
  in a request can change any of it.

The API is HTTP/1.1 with JSON bodies. Every verb takes one **id** and nothing else:

| Verb | Request | Answer |
|---|---|---|
| create | `POST /v1/spaces/<id>/create` | `201 {id, state:"running", uid, address, gateToken}`; `409` if the id exists |
| start | `POST /v1/spaces/<id>/start` | `200 {id, state:"running", address}`; recreates the container from the kept volume if it was archived |
| stop | `POST /v1/spaces/<id>/stop` | `200 {id, state:"stopped"}` |
| archive | `POST /v1/spaces/<id>/archive` | `200 {id, state:"archived", archivedAt}`: container and network removed, volume kept |
| delete | `POST /v1/spaces/<id>/delete` | `200 {id, state:"absent"}`: container, network and volume removed |
| status | `GET /v1/spaces/<id>` | `200 {id, state, uid, address, gateToken, archivedAt}` |
| list | `GET /v1/spaces` | `200 {spaces:[{id, state, archivedAt}]}` (no tokens) |

- **An id** is `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$` (1 to 32 characters) and is the Team server's user id. Anything else
  (a slash, a dot, `..`, a capital, a space, an empty string, 33 characters) is refused with 400
  before anything else happens. An id the provisioner has no record of is 404 for every verb but
  create. A second create of the same id is 409.
- **The body is ignored.** There is no field for an image, a path, a mount, a flag, a command or
  an environment variable. A request with a body of any kind other than empty or `{}` is refused
  with 400, so a caller who thinks it can pass one finds out.
- **Every call leaves exactly one audit line** in `/var/lib/ghostfleet-prov/audit.jsonl`, written
  before the answer is sent: `{ts, verb, id, status, ms}`, plus `why` when refused. Never a token,
  never a body. A refused id is cut to 40 characters and stripped to printable ASCII.
- **State** is `/var/lib/ghostfleet-prov/spaces.json` (`0600`): per id, its uid, gate token,
  state and `archivedAt`. Uids are handed out once each, from 20001 up, and never reused.

What `create` does, all of it fixed in code (`provisioner/spec.mjs`):

1. `docker network create --driver bridge --internal=false -o com.docker.network.bridge.name=gft<uid>
   --label ghostfleet.team=1 gft-<id>`. The bridge's name is what the firewall matches.
2. `docker volume create --label ghostfleet.team=1 gfv-<id>`, then a one-shot container on
   `--network none` with only `CAP_CHOWN` that makes the volume's root `0700` and owned by the
   person's uid.
3. `docker run -d` with every one of these, and no way to add another:

   | Flag | Why |
   |---|---|
   | `--user <uid>:<uid>` | not root; a uid of its own, so even an escape lands on a host uid that owns nobody else's files |
   | daemon `userns-remap` | container uids are unprivileged host uids; the installer refuses a daemon without it (or a rootless one) |
   | `--cap-drop ALL`, `--security-opt no-new-privileges:true` | no capabilities, and a setuid file cannot raise them |
   | default seccomp and AppArmor | never `unconfined` |
   | `--read-only`, `--tmpfs /tmp:size=512m,nosuid,nodev`, `--tmpfs /run:size=16m,nosuid,nodev,noexec` | the root filesystem cannot be written; the volume and two bounded tmpfs can |
   | `--mount type=volume,src=gfv-<id>,dst=/home/ghost,volume-nocopy` | the only mount: no host path, no Docker socket; `nocopy` so the image's `/home/ghost` cannot reset the volume's owner and mode |
   | `--pids-limit 512`, `--memory 2g --memory-swap 2g`, `--cpus 1` | a fork bomb or a leak stops at its own walls |
   | `--network gft-<id>`, `--hostname ghost` | its own bridge, which the firewall reduces to "the internet" |
   | `--init`, `--restart unless-stopped` | zombies are reaped; a stopped person stays stopped across reboots |
   | `--label ghostfleet.team=1 --label ghostfleet.space=<id>` | everything we make can be found and removed by label |
   | `sha256:<image id>` | only the image in the config, pinned by content |

### 2. The firewall table

`ee/ghosts-team/net/firewall.sh apply | remove | status`, run as root by a oneshot systemd unit
before Docker's own rules matter. It loads one nftables table, `inet ghostfleet_team`, whose
chains sit at priority `-10` on the `forward` and `input` hooks. In nftables a `drop` in any table
is final, so this holds whatever Docker writes into its own tables, and it does not depend on
Docker's `DOCKER-USER` chain or its firewall backend.

- `forward`: from `gft*` to `gft*`: drop. From `gft*` to `0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10,
  127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15,
  224.0.0.0/3`: drop. Any IPv6 from `gft*`: drop.
- `input`: from `gft*`, an established or related packet (the answer to a connection the Team
  server opened) is accepted; everything else is dropped. That covers every address the host
  has, the Team server's port, Caddy, sshd and anything else listening.

Name resolution goes through Docker's resolver for a user-defined network, which answers inside
the container's own network namespace. It asks the upstream resolver from the host's namespace
only when that resolver is on the host's loopback; any other upstream it asks from the
container's, through the bridge and so through this table. A VM whose resolver is a private or
link-local address (a VPC resolver, `169.254.169.254`) therefore has to allow that one address
on port 53: see [the first checks on a real VM](#the-first-checks-on-a-real-vm).

### 3. The space: image, entry and gate

`ee/ghosts-team/space/Dockerfile` builds `ghostfleet-space`, from a `node` base pinned by digest:
tmux, git, jq, curl, the `claude` CLI at a pinned version, and the ghostfleet runtime copied to
`/opt/ghostfleet` (read-only, like the rest of `/`). Setuid and setgid bits are stripped from
every file. `/etc/passwd` has a `ghost` entry for each uid from 20001 to 21000, all with home
`/home/ghost`, because the root filesystem cannot be written at run time and some tools ask who
they are.

`entry.sh` runs as the person's uid: on the first start it lays out `/home/ghost` (the ghosts
home, `CLAUDE_CONFIG_DIR`, the secrets store, the fleet's config) from the read-only runtime; on
every start it starts `fleet-serve` in Ghosts mode on `localhost:8797`, with local trust on, and
then the gate.

**The gate** (`space/gate.mjs`) is the container's only listener on its network, port 8790.

- It answers only a request with `Authorization: Bearer <gateToken>` (the token the provisioner
  made and passed to this container alone). Anything else is 401.
- It forwards an allowlist and nothing more, to `localhost:8797`, as a loopback request from the
  same uid with only the headers fleet-serve accepts from a browser on localhost:
  `GET /api/ghosts`, `POST /api/ghosts/<verb>`, `GET /api/session`, `GET /api/pane`,
  `GET /api/grid`, `POST /api/act` (a fixed set of tools, all on the `ghosts` project),
  `POST /api/attach`.
- It serves two things of its own: `/gate/login/*` (Connect Claude, below) and `GET /gate/usage`
  (numbers only: tokens per day and the last turn's time, read from the transcripts here).

The token only lets the Team server in. Somebody inside the container already is in, so knowing
it gains them nothing.

### 4. The Team server

Spaces mode is on when `GFW_SPACES=1`. Then:

- There is no host fleet. The app is Ghosts and Settings for everyone (`uiMode` is fixed to
  `ghosts`), and the admin has Administration as well. Every Ghostfleet-only route answers 404.
- **`spaces.mjs`** (`createSpaces({dir, socket, tokenFile, clock})`) is the provisioner's client
  and the relay. Its surface, which `people.mjs` calls:

  ```js
  spaces.create(userId)  → {state, uid}          // at sign-up
  spaces.start(userId)   → {state}               // reactivate
  spaces.stop(userId)    → {state}               // deactivate, at once
  spaces.archive(userId) → {state, archivedAt}   // deactivate, after the stop
  spaces.remove(userId)  → {state:'absent'}      // delete now, or the retention sweep
  spaces.status(userId)  → {state, archivedAt} | {state:'absent'}
  spaces.list()          → [{id, state, archivedAt}]
  spaces.gate(userId, path, {method, body})  → {status, json}   // /gate/login/*, /gate/usage
  spaces.relay(req, res, me, path, opts)     // a browser request → `me`'s gate, for `me` only
  spaces.route(req, res, url, me, deps)      // spaces mode's routes, after sign-in
  ```

  The browser calls the **same paths as the one-person app**: `GET /api/ghosts`,
  `POST /api/ghosts/<verb>`, `/api/session`, `/api/pane`, `/api/grid`, `/api/models`,
  `/api/attach`, and `/api/act`, which becomes the space's `/api/verb`. So the Ghosts client runs unchanged. The
  routes spaces mode adds are its own: `GET /api/space/state` answers
  `{state: running|stopped|archived|absent, archivedAt, ready}`, where `ready` means the space's
  gate answered its health check (on a first start that comes a few seconds after `running`,
  and it is what "Setting up your space…" waits on), and `/api/space/login/{start,code,status}`
  is Connect Claude. Neither carries the space's address or gate token.

  The relay takes the container from the **signed-in person**, never from the request: there is
  no parameter that names whose space. A deactivated person has no login, so no relay.
- **`people.mjs`** owns accounts in spaces mode: invites, sign-up with a passkey, sign-in with a
  passkey, deactivate, delete now, the retention sweep, and the per-person usage the admin sees.
  It takes `spaces` and a `clock` as arguments, so its rows run against a fake of each.

The Team server's own rules do not change: one company per process, loopback bind behind Caddy,
the Host check (the public name is in `GFW_HOSTS`), `X-GFW` on every write, an audit row per write.
Behind HTTPS the cookie also gets `Secure`. The client address used for sign-in limits is
`X-Forwarded-For` only when the request came from loopback and `GFW_TRUST_PROXY=1`, and then only
its last hop, the address Caddy saw. When another proxy of the company's sits in front of Caddy
(`--trusted-proxies` at install, `GFW_TRUSTED_PROXIES` in `team.env`), Caddy keeps the header a
listed proxy sent, and the server reads it right to left, stepping over each listed proxy, to
the first address that is not one. Unlisted, everyone behind that proxy shares one sign-in limit.

### 5. People come and go

- **Invite.** Administration → Users → **Invite**, a sheet: a name and a role. It makes a link,
  `https://<host>/join#<token>`, valid for 7 days and once. Only the token's hash is stored. The
  seat check runs here, as it does today when an account is added.
- **Sign up.** The link opens one screen: their name, and **Create a passkey**. The passkey's
  `rp.id` is the public host. On success the account exists, `spaces.create` runs, and the person
  lands on Ghosts while the space starts ("Setting up your space…", then their first ghost).
- **Sign in** is a passkey assertion. No passwords in spaces mode. The first admin is made by the
  installer as an invite link printed once on the console.
- **Deactivate** (a confirm sheet). In this order: the account is marked disabled, its logins
  are dropped, its passkeys stop being accepted, `spaces.stop`, then `spaces.archive`. The data
  is kept for `GFW_RETENTION_DAYS` (30 by default), and the sheet says until when.
- **Reactivate** within the window: `spaces.start` brings the container back from the kept
  volume.
- **Delete now** (a confirm sheet where the admin types the name): `spaces.remove`, then the
  account is removed. The seat is freed.
- **The sweep** runs hourly: every archived space older than the window is removed, one audit row
  each. Its clock is a parameter, which is how a row proves it.
- **What the admin sees** per person: state, tokens today and this month, their cap, and when
  they were last active. Never a ghost's name, a message, a file or a key.

### 6. Connect Claude

The admin picks one of two ways in Administration → AI account: **each person connects their own
Claude account** (the default), or **the company's API key**.

Signing in to Claude stays Anthropic's screen. **Settings → Claude account → Connect** opens a
sheet:

1. The Team server asks the person's gate for `POST /gate/login/start`. The gate starts Claude
   Code's own login inside the container (in a tmux session of its own, `_login`), and reads the
   official sign-in address from what Claude Code prints. Only an address on
   `claude.ai` or `console.anthropic.com` (and their `https` forms) is passed back; anything else
   is refused as "unexpected".
2. The sheet shows that address as a button. The person signs in there, on Anthropic's pages, and
   is shown a code.
3. They paste the code into the sheet. It goes `POST /api/space/login/code` → `POST
   /gate/login/code` → typed into that one process, followed by Enter. The Team server relays the
   body as bytes. It is not logged, audited, stored, echoed in an answer or put in an error; the
   audit row says "login code relayed", nothing more. The gate clears the pane's history after
   typing it.
4. The gate reports `connected` (with the account's email, which Claude Code prints) or
   `failed`. The credentials are written by Claude Code itself, in the container's own config
   dir on its own volume.

A sign-in left at step 2 or 3 ends by itself after 15 minutes: the gate stops the login process
and its tmux server, and the sheet says to start again.

**A company API key** is the second option, set by the admin in Administration → AI account. It
is stored encrypted (AES-256-GCM, with a key in `/etc/ghostfleet/team.key`, `0400`, which the
backup of `GFW_DATA` does not contain). **It never enters a container.** Containers get a
per-person token for the key gateway instead, which holds the real key, counts each person's
tokens from the responses, and refuses a person over their cap (the account's `tokenCap.monthly`,
which the admin sets in Users and AI account). A key handed to a container
could be read by the ghost and used anywhere with no cap at all; that is why the plan does not
do it, even though "give the key to the containers" was the first idea. The gateway is the one
service every space can reach, so it is the one place outside a space that a hostile ghost can
talk to: it forwards only to `api.anthropic.com`, only `POST /v1/messages` and
`/v1/messages/count_tokens`, and it is its own container on every person's network with no route
between them.

**Not in this release: the gateway.** The key can be saved (encrypted, shown back only by its last
four characters) and each person's cap can be set, both kept for when the gateway lands, but
nothing hands the key's use to a space or enforces a cap yet. So in spaces mode the company key
cannot be chosen: the server refuses it, and Administration → AI account says why. Each person's
own Claude, through Connect Claude, is what works today.

## Threat model

Every ghost is treated as hostile code inside its container, because it runs commands, and so
does anything it downloads, and so does anyone who can talk it into something.

| A hostile ghost tries to… | What stops it | Proved by |
|---|---|---|
| read another person's files | their volume is not mounted here; it is not on the network; the volumes are owned by different host uids | rig row "A cannot read B's volume" |
| reach another person's container | `forward` drop `gft*`→`gft*`; Docker's own bridge isolation | rig row, both directions |
| reach the host: sshd, Caddy, the Team server, anything listening | `input` drop of every new connection from `gft*`; the Team server listens on loopback anyway | rig row, by the bridge gateway and by the host's other address |
| reach the provisioner or the Docker socket | neither is mounted or on any network; the provisioner has no TCP port | rig row |
| reach the cloud's metadata service or the VPC | `forward` drop of link-local, private and CGNAT ranges | rig row to `169.254.169.254` and a private address |
| become root | non-root uid, no sudo, no setuid bits, `no-new-privileges`, no capabilities, userns-remap | rig row: `CapEff` 0, `NoNewPrivs` 1, `su` fails |
| fork-bomb or fill the machine | pids, memory and CPU limits; bounded tmpfs | rig row: the bomb stops at the limit and the other space still answers |
| write outside its volume | read-only root | rig row: `/`, `/etc`, `/opt`, `/usr` refuse |
| reach the provisioner through the Team server | the relay has no route to it; the provisioner takes no free-form field | provisioner rows |
| be another person in the browser | the relay picks the space from the signed-in person; passkeys are per person; a deactivated person's passkey is refused | Team server rows |
| take the company API key | it never enters a container; the gateway holds it | design; gateway rows when built |
| read the Claude login code | it goes to its own process; the Team server keeps no copy | stub-claude row: the code is in no log, audit, file or response |
| change its own limits | the spec is fixed in code; requests carry only an id | provisioner rows |
| poison a later image | images are pinned by digest; the provisioner runs only the digest in its config | provisioner row |

The provisioner and the Team server are trusted. A bug in either is the way across, which is why
the provisioner is small, takes nothing free-form, and writes down every call.

## What stays out of scope

- A kernel or container-runtime escape. The layers above make one less likely to matter
  (unprivileged host uid, its own uid, no capabilities) but nothing here detects one.
- Egress filtering by name. A ghost can reach any public address, so it can send its own data
  anywhere. That is a person's own data and a person's own ghost; a company that needs more puts
  an egress proxy of its own in front.
- More than one VM. One install is one machine; a company outgrowing it is a later design.
- Podman. The installer finds it and says it is not supported yet: the firewall table is written
  for both, but only Docker has been proved.
- Single sign-on (Google Workspace, Microsoft Entra). Passkeys first; SSO plugs in on the same
  user ids later.
- Backups of the volumes. The admin's own VM backups cover them; restoring one is not a feature
  yet.
- Anything about a person's ghosts reaching another person's ghosts. They cannot, by design.

## Follow-ups with Anthropic

Nothing here waits on these. Other harnesses already run the unmodified Claude Code with each
person's own login (the person signs in on Anthropic's own screen, and the harness never sees the
credentials), and this one does the same, one person per container. Worth confirming as the
product grows:

1. Claude Team and Enterprise seats used this way, one container per seat holder.
2. One company API key behind a gateway that meters and caps each person, or a key per person.
3. A supported way to start Claude Code's login and pass the code without reading its screen.

## How to run it

On the VM, as an admin (Ubuntu 22.04 or 24.04, Debian 12; x86_64 or arm64):

```bash
# 1. Docker Engine with user namespaces on. The installer checks, and says how if not.
# 2. Node 20 or newer (npx).
npx ghostfleet-cli install --dry-run        # prints every step and changes nothing
npx ghostfleet-cli install                  # asks which kind of HTTPS, shows the plan, asks y/N
```

It asks for the name people will use (`ghosts.acme.example`) and how to get its certificate:

- **public**: the name points at this VM and ports 80 and 443 are open; Caddy gets the
  certificate on its own;
- **private**: the company's own CA; give the certificate and key files (`--cert`, `--key`).

Only if another proxy of yours sits in front of the VM (a load balancer, the host's reverse
proxy), name it with `--trusted-proxies 10.0.0.0/8,192.0.2.10` (addresses or CIDRs); otherwise
every sign-in seems to come from that proxy and shares one limit. Nobody else's
`X-Forwarded-For` is believed, and `--trusted-proxies none` takes the setting out.

At the end it prints the first admin's invite link, once. Open it, create a passkey, and invite
the rest from Administration → Users.

```bash
npx ghostfleet-cli install                  # again: changes only what differs (idempotent)
npx ghostfleet-cli uninstall                # removes the units, the table, the containers,
                                            #   networks and volumes it made (asks first;
                                            #   --keep-data keeps the volumes and GFW_DATA)
```

`npx ghostfleet-cli` with no argument is still the one-person install, as before. `install` and
`uninstall` are the company install, and on macOS they say so and stop.

### The first checks on a real VM

What no test here can do, run once by a person on the first real install:

1. **A real passkey over HTTPS**, signing up on a phone and signing in on a laptop.
2. **Connect Claude with a real account**, from a real space: Settings → Claude account → Connect.
3. **DNS from inside a space.** The table drops every private and link-local destination from a
   space's bridge, and Docker's embedded DNS forwards a space's lookups from the space's own
   network namespace. On a cloud VM whose resolver sits at a private or link-local address (a
   VPC resolver at `10.x`, or `169.254.169.254`), every lookup is dropped and the space has no
   internet at all. Check it:

   ```bash
   sudo docker ps --filter label=ghostfleet.team=1 --format '{{.Names}}'   # gfc-<id>, one per person
   sudo docker exec gfc-<id> getent hosts api.anthropic.com                # must print an address
   ```

   If it prints nothing, find the VM's resolver (`resolvectl dns`, or the `nameserver` lines in
   `/run/systemd/resolve/resolv.conf`) and let the spaces reach that one address on port 53 only:

   ```bash
   sudo nft insert rule inet ghostfleet_team forward iifname "gft*" ip daddr 10.0.0.2 \
     meta l4proto { udp, tcp } th dport 53 accept                         # 10.0.0.2: your resolver
   ```

   `insert` puts it ahead of the drops. It lasts until the table is next loaded (a reboot, or a
   re-install), so making a resolver allowance part of the installer's answers is a follow-up.

   **Oracle Cloud.** The resolver is `169.254.169.254`, the same link-local address as the
   instance metadata service, so on an Oracle Cloud VM this allowance is always needed and is
   always that address. `/etc/resolv.conf` does not show it: the `127.0.0.53` there is
   systemd-resolved's local stub, and Docker forwards to the upstream behind the stub, which is
   this address:

   ```bash
   sudo nft insert rule inet ghostfleet_team forward iifname "gft*" ip daddr 169.254.169.254 \
     meta l4proto { udp, tcp } th dport 53 accept
   ```

   It opens port 53 and nothing else: the metadata service on the same address (HTTP, port 80)
   stays dropped for the spaces.

## Proof

The rows, and where each runs:

| Row | Runs in |
|---|---|
| provisioner: refuses an unknown id, path characters, a second create, a body, no token; one audit line each | the suite (`ee/ghosts-team/test`), with a recording fake of `docker` |
| provisioner: the `docker run` it builds carries every flag in the table, and nothing from the request | the suite |
| firewall: the table it loads has every range, both hooks, priority `-10` | the suite (reads the ruleset text) |
| isolation, from inside A | `ee/ghosts-team/test/isolation-rig.sh`: a privileged Ubuntu container with its own Docker (userns-remap) and nftables, so the VM is real and the Mac's own Docker is untouched |
| Team server: a person sees only their own ghosts; deactivated is stopped and refused; the sweep with an injected clock | the suite |
| Connect Claude with a stub `claude` | the suite |
| solo Ghosts unchanged without Team | the suite |
| installer: `--dry-run`, then a real install up to HTTPS with a local CA, then `uninstall` leaving nothing | `ee/install/test/vm-rig.sh`, the same kind of scratch Ubuntu container |

The rig rows need Docker and a privileged container, which CI's runners are not set up for; they
are run by hand, and the PR says what they printed. A real Claude login cannot run anywhere but
by a person: it is in [the first checks on a real VM](#the-first-checks-on-a-real-vm).
