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
 │   Docker Engine (userns-remap on), every space in gVisor                             │ │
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
| Team server: people (invites, codes, passkeys, leave, usage) | `ee/team/server/people.mjs`, `codes.mjs`, `passkey.mjs` | `ghostfleet` | worker `gt-people` |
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
  in a request can change any of it. Two more, both optional: `"disk": "2g"`, each person's share of
  the disk (needs `host/disk.sh`; without it there is no limit, and the provisioner says so at every
  start), and `"subnets": "10.213.0.0/16"`, the private /16 the spaces' networks are cut from. An install keeps
  a `subnets` that was written there by hand. And how long a gate may be silent before its space is ended,
  `"quietSeconds": 600`, with `"askSeconds": 60` for each answer ("A space that hangs"). Under 300 and 30 it
  refuses to start, but for a test rig that says it is one (`GHOSTFLEET_RIG=1`); its first line in the log has both.
- **Its network:** unix sockets, and IP to that /16 alone (`IPAddressDeny=any`, `IPAddressAllow=` in its unit),
  to ask a space's gate whether it answers. It reaches nothing else, this machine's own loopback included.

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
  never a body. A refused id is cut to 40 characters and stripped to printable ASCII. A line lives 30
  days: it would otherwise outlast the person's own wish to be deleted.
- **State** is `/var/lib/ghostfleet-prov/spaces.json` (`0600`): per id, its uid, gate token,
  state and `archivedAt`. Uids are handed out once each, from 20001 up, and never reused.

What `create` does, all of it fixed in code (`provisioner/spec.mjs`):

1. `docker network create --driver bridge --internal=false -o com.docker.network.bridge.name=gft<uid>
   --subnet <a /28 picked by the uid> --label ghostfleet.team=1 gft-<id>`. The bridge's name is what the
   firewall matches. The subnet is ours because Docker's own pools end at about thirty networks, and
   from then on nobody on the machine can make one.
2. `docker volume create --label ghostfleet.team=1 [--opt size=<disk>] gfv-<id>`, then a one-shot container on
   `--network none` with only `CAP_CHOWN` that makes the volume's root `0700` and owned by the
   person's uid.
3. `docker run -d` with every one of these, and no way to add another:

   | Flag | Why |
   |---|---|
   | `--user <uid>:<uid>` | not root; a uid of its own, so even an escape lands on a host uid that owns nobody else's files |
   | daemon `userns-remap` | container uids are unprivileged host uids; the installer refuses a daemon without it (or a rootless one) |
   | `--cap-drop ALL`, `--security-opt no-new-privileges:true` | no capabilities, and a setuid file cannot raise them |
   | `--runtime ghostfleet-space` | gVisor, with a brake on the line ([what holds a space](#what-holds-a-space)); a machine without it refuses to start a space |
   | `--security-opt seccomp=space/seccomp.json` | Docker's default and the three calls Chrome's sandbox makes, never `unconfined` |
   | `--mount type=bind,src=/etc/ghostfleet/space-resolv.conf,dst=/etc/resolv.conf,readonly` | the name servers; the one file of the host in a space, the same for everybody |
   | `--shm-size 256m` | room for a browser's pictures |
   | `--log-driver none` | any program in a space can write to its first process's output, and Docker would put that on the machine's own disk, past the person's share and speed. So `docker logs` of a space says nothing. To read one that does not come up: `docker stop gfc-<id>`, then `docker start -a gfc-<id>` |
   | `--cgroup-parent`, `--device-read-bps`, `--device-write-bps` and the two for operations | only where `host/disk.sh speed` was set ([below](#how-fast-a-space-may-use-the-disk)) |
   | `--read-only`, `--tmpfs /tmp:size=512m,nosuid,nodev`, `--tmpfs /run:size=16m,nosuid,nodev,noexec` | the root filesystem cannot be written; the volume and two bounded tmpfs can |
   | `--mount type=volume,src=gfv-<id>,dst=/home/ghost,volume-nocopy` | the only place it can write: no host folder, no Docker socket; `nocopy` so the image's `/home/ghost` cannot reset the volume's owner and mode |
   | `--ulimit nproc=512`, `--pids-limit 1280` | the space's own kernel refuses the 513th process and goes on; the second number only stands clear above what gVisor needs to run that many |
   | `--memory 2g --memory-swap 2g`, `--cpus 1` | a leak stops at its own walls, and nothing of a person goes to swap |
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
  224.0.0.0/3`: drop, but for port 53 of the name servers in `space-resolv.conf`. Any IPv6 from
  `gft*`: drop.
- `leaving`, for what is left, which is the internet. The machine's address is everybody's, so one
  space must not spoil its name: no mail (25, 465, 587); no UDP but names, time and the web (53, 123,
  443); new connections per space 300 a minute to the web (400 at once), 30 a minute to any other port
  (30 at once), 1000 open at a time; 8 MB/s each way after a first 64 MB.
- `input`: from `gft*`, an established or related packet (the answer to a connection the Team
  server opened) is accepted; everything else is dropped. That covers every address the host
  has, the Team server's port, Caddy, sshd and anything else listening.

**The brake is not here.** An upload from gVisor that runs into a limit that drops packets does not slow
down, it stops for good. So a space is slowed to 4 MB/s at its own network card, by gVisor
(`host/gvisor.sh`), and the 8 MB/s above is the wall behind it.

**Name servers.** Docker's own resolver works by address translation inside the container, which gVisor
does not apply. So `firewall.sh apply` writes `/etc/ghostfleet/space-resolv.conf` from the machine's real
name servers (what stands behind `127.0.0.53`), unless the file is there already, and opens port 53 to
the addresses in it. A machine that names only itself, as a container on a network of its own does, gives
it nothing to write: it stops and says so, and puts no public server in their place, because whoever
answers sees every name the people's ghosts look up. On some clouds the name server and the metadata service are one address
(`169.254.169.254`); port 53 is then open there and nothing else.

**In a box** (an install that is itself a container beside other work) a second table,
`inet ghostfleet_box`, closes the metadata address to the box too, but for port 53.

### 3. The space: image, entry and gate

`ee/ghosts-team/space/Dockerfile` builds `ghostfleet-space`, from a `node` base pinned by digest:
tmux, git, jq, curl, the `claude` CLI at a pinned version, Chrome for Testing pinned by a checksum for
each processor, fonts, and the ghostfleet runtime copied to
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
- It serves four things of its own: `/gate/login/*` (Connect Claude, below); `GET /gate/usage`
  (numbers only: tokens per day and the last turn's time, read from the transcripts here);
  `/gate/relay` (the space's place on the relay and a link that pairs a phone); and `/gate/screen`.
- `/gate/screen` is Claude Code's own sign-in menu, for whoever pays another way than a subscription:
  `POST open`, `GET` for the text on it, `POST type` with one `text` or one `key`, `POST close`. Only
  `claude /login` runs in it. What is typed can be an API key: no log and no error repeats it, and the
  Team server must not either. A page shows the lines as text and links nothing but `link`.

The token only lets the Team server in. Somebody inside the container already is in, so knowing
it gains them nothing.

**Its last bit of room** (`space/room.mjs`, run by the gate). *Disk:* under 200 MB left, new ghosts,
check-ins and routines are refused in words and each ghost is told with every prompt; what the person
writes always goes through, because on a phone a ghost is the only way to delete anything. 64 MB are held
in a file and given back when the rest is gone, so the conversation is still written down and a full
space still starts. *Memory:* under 256 MB left, the biggest program that is not the space itself is
ended. Without that, a program that reads into memory ends gVisor and every ghost with it (seen three
times of three). When that was a page, the ghost is told so with its next look, and opens it again.

### What holds a space

Two people are on one kernel, and what a ghost runs is hostile until proven otherwise. From the inside
out, what somebody would have to get through:

1. **Chrome's own sandbox**, for a page: its process has its own user, pid and network namespaces and a
   filter of its own. It needs three calls that Docker's seccomp profile refuses; `seccomp.json` adds
   those and none that mounts.
2. **The space's own user**: no capabilities, no setuid file, a read-only root.
3. **gVisor.** The program talks to a kernel of the space's own, written in Go, and not to the machine's.
4. **What gVisor runs as**: `nobody`, who owns no file on the machine but `/dev/null` (gVisor hands it to
   him when a space starts), in a user namespace of its own, no capabilities, a seccomp filter, an empty
   root folder and the space's network alone. It opens no file of the machine itself (`--directfs=false`):
   a second process does, and hands over single files, already open. By default it would hold the folders
   too, from which it can open whatever else is there, and one published way out of gVisor went through
   such a folder. The price is time where there are many files, about 2 s on the 6 s that npm needs to put
   8190 in place; a page and Claude start as fast as before. It is kept that low by letting gVisor remember
   a space's files (`--file-access-mounts=exclusive`), and that has a rule: see "A person's files, from
   outside".
5. **The machine's kernel.** From here a hole in it is needed.
6. **In a box, the box's own flags** (`host/box.sh args`): the machine's disk, its modules and its reboot
   are out of reach of the box's root, and `host/ghostfleet-box.apparmor` closes the files of `/proc`
   that would run a program on the machine. This last one is for whoever got into the box by another way
   (the provisioner, the Team server): a hole in the kernel steps over it. SYS_ADMIN stays, because the
   inner Docker, gVisor and the people's disk all mount, so root in the box is still nearly root on the
   machine, and nobody but the machine's owner should have it.

There is one runtime and no fallback: a space that started on plain `runc` would look the same with
wall 3 missing.

### The machine's own parts

| Script, as root | What it does | Way back |
|---|---|---|
| `host/gvisor.sh install` | downloads gVisor, pinned by checksum, and gives it to Docker as `ghostfleet-space`; sets up `ghostfleet-end.timer`; reloads Docker, restarts nothing | `remove` |
| `host/gvisor.sh end gfc-<id>...` | ends spaces whose gVisor is dead, which Docker cannot; `ghostfleet-end.timer` does it by itself | the provisioner starts them again |
| `host/disk.sh setup 40G [--move]` | takes a file of that size at once, puts an XFS with quotas on it and mounts it where Docker keeps volumes, before Docker at every start. Every container must be stopped first | `undo`, with the files kept |
| `host/disk.sh speed all <read> <write> each <read> <write>` | holds all spaces together, and each, to a part of the disk's speed; from the next line on, and before Docker at every start | `speed off` |
| `host/box.sh args`, `profile` | in a box: the flags to start it with instead of `--privileged`, and its AppArmor profile | start it as before |
| `host/box.sh note`, `check` | in a box, from outside: one line that says whether every space answers, every wall is there, and what stands beside is as it was. It can go to a phone as it is; the details are on stderr | |

**Going back does not need `disk.sh undo`.** What mounts the disk is a copy outside the releases
(`/usr/local/lib/ghostfleet/disk.sh`), so an older release, one without the script too, runs on with the disk
as it is. `undo` is for taking the disk away: every space starts without a limit then, and `"disk"` has to go
from the provisioner's config, or no new space can be made. The sizes are set aside, and a later
`setup --move` gives them back; it refuses until the old disk's file and `volumes.before` are removed, which
are copies of people's files.

#### How fast a space may use the disk

For a machine that somebody else works on too. One person who writes a big file takes the whole disk, and every
commit of the neighbour's waits behind it: 250 ms where it was 0.5, on a disk of 48 MB/s, for as long as they
write. So, after `disk.sh setup`:

    ee/ghosts-team/host/disk.sh speed all 16/2000 8/1000 each 12/1000 6/500

Every number is MB/s and operations a second, first for reading, then for writing. The kernel counts the two apart,
so the ones after `all` have to be added: here 24 of 48 MB/s stay for others even when all spaces read and write at
once. Two things decide whether this helps or does harm, and `speed` refuses where one is missing:

- **The people's files are on a disk of their own.** On the machine's ext4, whoever makes a file longer waits for its
  journal, and the journal waits for whoever is held back: a commit of the neighbour's then took 9 s once.
- **That disk's loop device writes straight through** (`losetup --direct-io=on`; `disk.sh` does that at every mount,
  and `speed` does it for a disk an older one made, while it is mounted). Through the machine's memory a write is in
  nobody's name: a space held to 12 MB/s wrote 101.

It holds the spaces and not the whole box. With a limit on the box its own services stand in the line behind the
spaces: half a second for a commit, and five where both limits were set. With the spaces held alone, the
neighbour and the box's own services both wrote as if nobody else did (31 and 32 ms at most, over 20 s).

`speed` counts for the spaces together at once, and for each from when its container is made: for one that is there,
`archive` and then `start`. Do that for every space after `speed off` too, before an `undo`: one that has a limit of
its own looks for the disk's node, which is not made any more after that, and does not start. `disk.sh status`
says no when it does not hold. A disk that cannot be held at a start is not given to Docker, so the spaces wait and
do not run without it.

**The first minute after a restart of the machine is slow.** Nothing is in memory then, and a space reads its programs
at the speed it is held to. So the provisioner reads the image's programs once when it starts, inside the limit on all
spaces together (`warm` in `spec.mjs`). Where no speed is set it reads nothing: the spaces are quick enough there, and
it would take the neighbour's disk. Measured on a disk of 48 MB/s, with the numbers above and 2048 kB read ahead:

| | the gate answers | a page is open |
|---|---|---|
| one space, in the same moment as the reading | 15 s | 68 s |
| five at once, in the same moment | 14 s | 73 s |
| five at once, after the reading (60 s, 1 GB) | 5 s | 14 s |
| one space that is started again later | 0.4 s | 4 s |

A browser may take 75 s to start in a space, where it is 30 elsewhere, so a page in that minute comes late and does
not fail. The programs stay in the machine's memory until it needs the room, and count as no space's and no service's.

All of them have `status` or say what is missing in one sentence. Order on a new machine: Docker with
userns-remap, `gvisor.sh install`, `disk.sh setup`, `firewall.sh apply`, the provisioner. `gvisor.sh status`
also says no when root's copy of the script or Docker's line is another release's, so ask it with every
upgrade and run `install` again when it does.

**A person's files, from outside.** gVisor remembers a running space's files, and what a ghost writes goes to
the machine's disk at once. So reading them from outside is right at any moment, also when gVisor is killed in
the next. Changing them is not: the space goes on with the old size and the old names, and what it then
appends lands in the middle of the other's text. Stop the space first, or go through it (`docker exec`). Who
touches them:

| Who | What | The space |
|---|---|---|
| the provisioner | gives the empty volume its owner; removes it on delete | not made yet; container gone |
| `disk.sh setup --move`, `undo` | copies every volume | all containers stopped, or it refuses |
| the disk's share | counted by the machine's kernel as the bytes arrive | runs; the count is right |
| `box.sh check`, the Team server | ask Docker, the provisioner and the gate | runs; no file is read |
| the name servers' file | read when a program looks up a name | runs on with the old one until it is started again |
| a copy of the whole machine, as a VM's snapshot | as after a power cut | see below |

**When the machine's memory runs out** the kernel ends a program, and the server's own are the last it takes: the
units of the relay, its door, the Team server, the provisioner and Caddy say `OOMScoreAdjust=-500`, and Caddy's
process, which is in a container, gets the same after its start. So it is somebody's space that ends, most likely
the one that filled the memory, and the way in stays open for everybody else. A box may not lower the number itself,
so it is made with it (`host/box.sh args`, and [why](#how-many-people)). In one that was not, it is 0 and all of
them run as before; `cat /proc/<pid>/oom_score_adj` says which it is.

**When the power goes** nobody asks gVisor to finish. What a program had flushed (`fsync`) is there; of the
rest the last seconds are missing: 5 and 7 in two cuts on the people's own disk, the first with gVisor's
default line and the second with ours. So it is the machine's kernel that had not written yet, as for any
program on Linux. A snapshot of a running machine is the same. For a copy with nothing missing stop the
spaces first.

### What a person costs

Measured on arm64 under gVisor, one space of the default size, with a stand-in for Claude's API:

| State | Memory | Processor |
|---|---|---|
| no ghost | 96 MB | under 1% of a core |
| one ghost, idle | 190 MB | 2% |
| answering, eight tool calls | 209 MB | 24% |
| opening a page | 690 MB | all of its core, a few seconds |
| the page open | 600 MB | 24% |

On disk: 15 MB when made, about 40 MB after a ghost and a few turns, and 64 MB held back. The image, once
for everybody, is under 2 GB.

**A space that hangs** is started again, about 17 minutes after it began (measured: 1013 s). Docker asks each gate
from inside once a minute. After three times without an answer, about five minutes, the provisioner asks the
gate too, from outside, with a minute for each question; and only when there was no answer at all for ten
minutes, and none once more, it ends the space and starts it. Each is a `revive` line in its audit, with what
was seen in those minutes: the answers, the processor, the processes and the memory. The person loses the turn
that was running, as in a restart.
  An answer counts however late it comes: a question stays open until the ten minutes are over. Ten, because
busy is not dead. Where a ghost's programs want the whole of a space's one core, its gate and every new
program wait their turn among them: Docker's question took 48 s beside 64 programs, and beside 200 the gate
itself took 19 to 60 s for as long as that was measured. A healthy space was ended for that, twice, with
all its work, by rules that counted seconds. A start that was not needed costs somebody their work, a dead
space found late costs minutes, so one answer, however slow, begins the ten minutes again. In between
`box.sh check` calls the space busy, and its line says how many were ended and started again in a day.
  The provisioner needs TCP to the spaces' addresses for that and nothing else of the network. Without it every
gate is silent to it, a busy space is taken for a dead one after ten minutes, and it says so in its log. A
space that somebody paused is let be.
  That is enough where a program in the space hangs. Where gVisor hangs, or only the programs under it, Docker
cannot end the space: gVisor's own kill waits for ever, and every other question about that container hangs
with it. The provisioner tries once, writes it down (`stuck` in the space's status, a `revive` line with
status 500, and its name in the file `stuck` beside its state) and does nothing more to it, also after a
start of its own; everybody else's space goes on as before. Root ends it: `ghostfleet-end.timer`, which
`gvisor.sh install` sets up, looks at that file every minute, and the provisioner starts the space again
within the next. A name counts only when it is a container of ours that Docker gives no answer about, and
each end is a line in `/var/lib/ghostfleet-end/log`.
  Both do it three times an hour for a space and no more. After that it stays down, `stuck`, until a person
ends it with `host/gvisor.sh end gfc-<id>`. `box.sh check` names such a space and that command, and also
calls a box wrong that brought its spaces back more than three times in a day.
  While a space is `stuck`, start, stop, archive and delete of it answer 503, since none of them would be
true: a delete that says 503 has removed nothing. Docker does finish a delete it was asked for once root has
ended the space, but only the container goes; the provisioner makes it anew on the same files. And a machine
that is only too busy makes Docker silent too, so after ten minutes, and every ten after that, the
provisioner asks once whether the space answers again, and gives it back if it does.

**What a sign-in brings.** Signed in with a subscription, Claude Code fetches by itself what the person's
claude.ai account has: connectors (their mail, their calendar), skills and plugins, and it can publish pages
there. A ghost runs without Claude's own permission questions, and its guard asks before a tool that sends or
changes, not before one that reads. So all four are off in a space (`space/managed-settings.json`, on the
read-only root, which no file in the person's home can loosen). A ghost that shall read somebody's mail does
it by a sign-in of its own that they gave it. It stays a setting and not a wall: the sign-in itself lies in
the space, where whatever a ghost runs can read it.

**A space does not sleep.** One nobody uses goes on costing what the table says, about 190 MB and 2% of a
core with an idle ghost: twenty of them are 4 GB. Stopping it would give that back, and it answers again in
a second or two when it is started, its ghost in about 40. What is missing is somebody to start it. A
ghost's timers and heartbeat run inside its space, so a stopped one misses the seven o'clock routine, and
nothing outside knows that there was one. Before a space may sleep, it has to tell the provisioner when it
is next needed, and the provisioner has to start it then, a minute early.

**When the machine or the box restarts** the spaces that were running come back by themselves, at the
same address, and one that was stopped stays stopped. A ghost is back with its conversation in under a
minute. A turn that was in the middle is not taken up again: the question is there, without its answer.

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
  spaces.status(userId)  → {state, archivedAt, stuck} | {state:'absent'}
  spaces.list()          → [{id, state, archivedAt, stuck?}]
  spaces.gate(userId, path, {method, body})  → {status, json}   // /gate/login/*, /gate/usage
  spaces.relay(req, res, me, path, opts)     // a browser request → `me`'s gate, for `me` only
  spaces.route(req, res, url, me, deps)      // spaces mode's routes, after sign-in
  ```

  The browser calls the **same paths as the one-person app**: `GET /api/ghosts`,
  `POST /api/ghosts/<verb>`, `/api/session`, `/api/pane`, `/api/grid`, `/api/models`,
  `/api/attach`, and `/api/act`, which becomes the space's `/api/verb`. So the Ghosts client runs unchanged. The
  routes spaces mode adds are its own: `GET /api/space/state` answers
  `{state: running|stopped|archived|absent|stuck, archivedAt, ready, fresh, quiet, restart}`, where `ready`
  means the space's gate answered its health check (on a first start that comes a few seconds after
  `running`, and it is what "Setting up your space…" waits on), `fresh` that this server started it less than
  two minutes ago, `quiet` that it runs, is not fresh and has been asked in vain for 20 seconds, and
  `restart` is what follows below or null. It is answered within three seconds whatever the space does: one
  question to the gate is open for each person, for a minute, and a space that is only busy is let in when it
  answers. `/api/space/login/{start,code,status}`
  is Connect Claude. Neither carries the space's address or gate token.

  **A space whose sandbox is dead** (`stuck`, the provisioner's word) runs as far as Docker knows, nothing in
  it answers, and only root can end it. Every verb for it is a 503. So it is never said to start: the
  person's page says that their space does not answer, and goes on by itself when it is back. In the app it
  is `failed` with `stuck: true`. Administration says **Down** and
  shows the line that ends it. The Team server tells nobody unasked. **On a server
  for people the page says that you have been told, so see to it that you are:** run `host/box.sh check`
  every few minutes from outside the box, and have it write to you when it ends with anything but 0.

  **"Restart my space"** (`restart.mjs`). The provisioner ends a space that hangs by itself, but only after
  about 17 minutes, because one that is busy is silent too. Its person need not wait for that: the
  page that waits for the space offers it once the space is `stuck` or `quiet`, asks once before (what is
  running is cut, the files stay), and calls `POST /api/me/restart`, which is `spaces.stop` and then
  `spaces.start`. Whose space is who is signed in; the request is not read. It answers
  `202 {restart: {working, going, failed, since, late, wait}}` within six seconds and goes on by itself:
  - `going`: asked for, and the space has not answered since. The page says that it is being restarted, also
    where the stop was refused with 503. That stop is what has a dead space written down as dead, root ends it
    within a minute or two, and the provisioner starts it. After five minutes (`late`) a space that is still
    dead is said to be stopped by a failure on the server, as above.
  - `429 {wait}`: it was asked for less than ten minutes ago. For each person, and kept in memory only.
  - `502`: it could not be asked for at all. That does not cost the ten minutes; the next try is 30 s later.
  - One `space_restart` line in the audit for each that was begun. A space that answers is restarted as well,
    but the page does not offer it. An account closed or deleted during the stop is not started again.

  The relay takes the container from the **signed-in person**, never from the request: there is
  no parameter that names whose space. A deactivated person has no login, so no relay.
- **`people.mjs`** owns accounts in spaces mode: invites, sign-up with a passkey, sign-in with a
  passkey, deactivate, delete now, the retention sweep, and the per-person usage the admin sees.
  It takes `spaces` and a `clock` as arguments, so its rows run against a fake of each.
- **`codes.mjs`** keeps the codes people come in with, and **`app-door.mjs`** is the same way in from
  the phone app (§5). It puts a space on the relay through **`relay-door.mjs`**, which speaks to the
  relay's own second door, a unix socket: `ee/relay/door.mjs`.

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
- **A code**, for somebody nobody made a link for. Administration → Users → **Make a code**: a label
  only admins see, how many people it lets in (1), and how long it works (7 days). It is ten letters
  and digits in two groups (`XXXXX-XXXXX`) that cannot be taken for one another, read in any case and
  with or without the hyphen, so it can be said aloud; the same sheet copies or shares it with a link,
  `https://<host>/code#XXXXX-XXXXX`, which carries it in the fragment a server never receives. It is
  shown once and kept as a salted hash (`codes.json`). The list says how many came in, who, and until
  when, and **Turn off** ends it at once; whoever came in stays. On the VM's console:
  `admin-cli.mjs make-code <label> [--people N] [--days N]`, `codes`, `code-off <id>`.
  - Whoever opens the page signed out sees two ways: sign in, or **I have a code**. Then what they
    need before they start (a paid Claude plan of their own, and that whoever runs the server could
    read what is on it, with a link to `GFW_PRIVACY_URL` when it is set), their name, and the
    passkey. **Nothing is spent before the passkey is made**, so they can stop there and come back.
    Two people on the last place at the same moment: one gets in.
  - A code that is not right is told only that, whatever the reason. A **real** code that is used up,
    past its day or turned off is told which, because a person holding one needs to know whom to ask.
    So an answer other than "not right" does say that a code was real, and what keeps that harmless
    is the arithmetic: 22 letters in ten places are 2.7 × 10¹³ codes; wrong ones are limited to 10
    in 15 minutes for one address (one /64 of IPv6) and 60 for everybody together, 2.1 million a
    year if somebody never stops. Against a hundred codes on the server, open or finished, that finds
    one of them once in 126,000 years; against the one that is open, a hundred times less.
  - The price of the limit for everybody: somebody with six addresses who keeps guessing keeps the
    door for newcomers busy ("try again in N minutes"). Signing in has its own limits and goes on.
- **From the app.** On a server for people whose relay runs on the same VM, the phone app has a way in
  for somebody with no computer: the code and a name, and nothing else. No passkey, because the phone's
  own pairing is what lets it in.
  - `POST /api/app/start {v, code, name, lang, claim}` spends the code, makes the account and the space,
    puts the space on the relay by an invite as any computer joins, and answers with the link that one
    phone pairs with. The app repeats the call until it says `ready`. From there it speaks to the space
    through the relay, with the protocol of docs/relay.md and no other. `/api/app/state` says what is
    true of a space that does not answer (waking, off, gone), `/api/app/browser` gives a link that adds
    a browser to the same account, `/api/app/restart` starts the space again, and `/api/app/delete` deletes
    the account and all in it.
  - `POST /api/app/restart {v, claim, confirm: true}` is "Restart my space" (§4) for the space of that claim.
    The app offers it when the state is `failed`, with `stuck` or without, and asks the person once before.
    `202 {state: "waking", restarting: true, again}`: it is under way, also when the space is dead. From then
    on `/api/app/state` answers the same until the space is up (`ready`), and `failed` again if it is still
    dead after five minutes, or starts and does not come up in three. `restarting` is exactly `true` or
    absent, and an app that does not know it reads the `waking` it always had. Refused: `400 confirm`,
    `429 limited` with `wait` in seconds (once in ten minutes, the page and the app counted together),
    `502 space` (it could not be asked for; ask again after 30 s), `409 new-phone`, `409 not-paired` (a code
    for a lost phone that has not paired one yet), `410 off`, `410 gone`.
  - The **claim** is 32 random bytes the app makes first. It says "the same phone is asking again", so an
    answer lost on the way costs nothing. It is a key: only its hash is kept. It gives a link until an
    hour after its phone paired, and nothing at all once a newer phone of that person has.
  - **A lost phone.** Administration → Users → the person → **Code for a new phone** (console:
    `make-code --for <id>`). That code lets in that one person, to the space they have.
    Once the new phone is paired, every phone and browser they had before is out, with the links those
    had asked for. Until the space itself has said so the relay takes no link of it (`hold`), so a space
    that slept while its phone was lost does not wake with that phone still in it.
  - An app too old for the server is told `426`, and shows where to update.
  - **What takes a passkey of the space itself is done from the app.** The page's passkey is the Team server's,
    and the space knows nothing of it: it answers `428`. So where the page has the switch that lets a ghost
    use a browser, it says to turn it on in the app, or, on a server without the relay, that it cannot be.
    Turning it off works from both.
- **Room.** `GFW_MAX_PEOPLE` in `team.env` is how many people the server holds (0, the default, is no
  limit). It counts beside the seats: accounts and links not used yet. When it is full a good code
  says so and is not spent, and Administration says how many more fit.

  <a id="how-many-people"></a>**The number has to come from the memory, and nothing checks it yet.** Each space may
  use 2 GB. All of them together, plus 450 MB for Docker, the relay, the Team server and the provisioner, plus 1 GB
  that stays free, have to fit into the machine's memory, or the box's where it is one. So 12 GB are 5 people:
  10 + 0.45 + 1 = 11.45. Five spaces, all of them just under their 2 GB at once in a box of that size, read
  nothing from the disk and nobody was ended; all five past it at once, each was ended at its own limit, came
  back within seconds, and nothing beside them stood still.
  With more people than that, the box can be full before anybody is at their limit. The kernel then ends a program,
  or for want of one worth ending throws out the programs' own files and reads them again without end, a gigabyte a
  second on a fast disk. It cannot see how much a space under gVisor holds, and took Docker once and the relay
  twice. That is why a box is made with `--oom-score-adj -500` (`host/box.sh args`), which everything in it
  but the spaces keeps: then it was a space that held too much in eight of eight runs. It is the net and not the
  wall. Whoever is ended loses the turn that was running, the open page and `/tmp`; files and conversations stay.
- **Sign up** by an invite. The link opens one screen: their name, and **Create a passkey**. The passkey's
  `rp.id` is the public host. On success the account exists, `spaces.create` runs, and the person
  lands on Ghosts while the space starts ("Setting up your space…", then their first ghost).
- **Sign in** is a passkey assertion. No passwords in spaces mode. The first admin is made by the
  installer as an invite link printed once on the console.
- **Deactivate** (a confirm sheet). In this order: the account is marked disabled, its logins
  are dropped, its passkeys stop being accepted, `spaces.stop`, then `spaces.archive`. The data
  is kept for `GFW_RETENTION_DAYS` (30 by default), and the sheet says until when. This is the way to
  close a space. On a server for people it is kept at least 30 days, whatever that setting says, since
  their privacy page says so. If the space cannot be stopped the person is out all the same, the admin
  is told, and the server tries again every minute until it is put away.
- **Reactivate** within the window: `spaces.start` brings the container back from the kept
  volume.
- **Delete now** (only for somebody already deactivated, and a confirm sheet where the admin types the
  name): `spaces.remove`, then the account is removed. The seat is freed. Nothing is kept, so it is for a
  person who asked for it; both buttons say which of the two they are.
- **Leaving by oneself.** Settings → **Delete my account**, one confirmation and the passkey: the
  container, the volume, the passkeys, the sign-ins, the relay's record of the space and the account, at
  once and with no window. Each step is written down before it is done, so a restart goes on with it. The
  only admin cannot. A space that cannot be removed keeps its account, and the page says that nothing was
  deleted. In the app its own Settings have it, and `/delete` is a page that says how and does
  it with no app at all.
- **The sweep** runs hourly: every archived space older than the window is removed, one audit row
  each. Its clock is a parameter, which is how a row proves it.
- **What the admin sees** per person: state, tokens today and this month, their cap, and when
  they were last active. Never a ghost's name, a message, a file or a key.

### A server for people

`--hosted` (`GFW_HOSTED=1`) is for a server somebody runs for other people, and not a company for its
own. What it changes:

- **Only a code lets somebody in.** There is no Invite in Administration, and its routes answer 404. The
  one link left is `invite-admin` on the console, which makes the first admin.
- **The words speak to a person.** No "your company" and no "your admin": they write to
  `GFW_CONTACT`, which the install requires. `GFW_TRIAL=1` says that the server is free while it is a
  trial, beside the sentence that Claude is not: the person needs a plan of their own that includes
  Claude Code, and reads that before the code is spent.
- **Nothing shows one person to another.** Sharing a copy of a ghost is off, and so is a key of ours that
  would pay for everybody.
- **The machine under it.** The relay takes every space from the one address they all have, with its own
  limits for a stranger (docs/relay.md §10). The system's log forgets after 30 days, or at 200 MB (`/etc/systemd/journald.conf.d/ghostfleet.conf`),
  as the other records of a person do. And **Docker does not start without the firewall**: Docker starts
  by itself every space that was running, so it loads the walls before anything else
  (`docker.service.d/ghostfleet-walls.conf`), and when they cannot be loaded no space comes up. Loading
  them again, which each upgrade does, replaces the table in one step and never takes it down.

Its places come from a key like any other server's, since two accounts are free and no setting changes
that: whoever runs it makes a key pair (`node ee/seats/mint.mjs keygen`), puts the public half in
`ee/seats/public-key.mjs` of the package they install, and signs a key for as many people as it has room
for. A key signed by anybody else is refused there, as theirs is everywhere else.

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

**A sign-in runs out**, and Claude does not say so until something uses it. Settings then says "Ran out"
and not "Connected", from the ghost whose last turn ended on it (`signin.ran` in `GET /api/ghosts`), with
**Sign in again**. While a change of account has failed or is not finished, an older sign-in that still
works goes on counting (`signedIn` in the gate's answer): a ghost can be made with it.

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
| reach the cloud's metadata service or the VPC | `forward` drop of link-local, private and CGNAT ranges; in a box, the box itself is refused too | rig rows to `169.254.169.254`, from a space and from the box, and to a private address |
| use the machine's kernel against it | gVisor: it meets a kernel of its own | rig row: which kernel it sees |
| send mail, scan or flood from the shared address | the `leaving` chain | rig rows against a stand-in for the internet, open again with the table gone |
| break out of the page it opened | Chrome's own sandbox, on | rig rows: what `chrome://sandbox` says, and the page's own namespaces |
| fill the disk everybody writes to | a size on each volume, on a disk apart | rig rows, on a kernel with XFS |
| become root | non-root uid, no sudo, no setuid bits, `no-new-privileges`, no capabilities, userns-remap | rig row: `CapEff` 0, `NoNewPrivs` 1, `su` fails |
| fork-bomb or fill the memory | process, memory and CPU limits; bounded tmpfs; the gate ends the biggest program first | rig rows: both stop, that space goes on and the other still answers |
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

- A hole in gVisor together with one in the machine's kernel. [What holds a space](#what-holds-a-space)
  says what stands before that; nothing here detects one.
- Reading what is left of a deleted file on the disk itself. A deleted space's files are gone from every
  program at once; the bytes stay on the machine's disk until something is written over them, for whoever
  can read that disk directly.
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

**A server for people** adds its own answers:

```bash
npx ghostfleet-cli install --domain app.acme.example --https public --admin Ana \
  --relay --relay-domain relay.acme.example --hosted --contact hello@acme.example \
  --privacy-url https://acme.example/privacy --max-people 20 --trial
```

- `--relay-domain` gives the relay a name of its own on the same Caddy: only `/relay/v1/*` answers
  there, and `--domain` serves the pages alone.
- `--old-domain ghosts.acme.example` keeps a name this VM had before. The computers that joined the
  relay under it go on working there, and its pages send people on. An upgrade that leaves an old name
  out is refused until it is given, or dropped with `none`, because a computer signs the relay's address
  into every sign-in. A passkey belongs to the name it was made at: after a new `--domain`, the install
  prints the line that makes an admin's new link. A site or a path that somebody wrote into the Caddyfile by
  hand is asked about in the same way, since the file is written whole: the relay's under `--relay-domain`
  or `--relay`, and anything else has to be taken out first. So is an address that somebody gave the relay
  by hand in `relay.env`: that file is what the relay goes by and what its computers signed, so a run that
  would put another one there stops and names it. `--relay-domain` with that name keeps those computers joined.
- `--space-disk 2g` is each person's share of the disk, once `ee/ghosts-team/host/disk.sh setup` has made
  the disk for all of it.

**Going back to the release before** is two runs: this package's `install --no-hosted --no-trial --max-people 0
--domain <the old name> --relay-domain none --old-domain none`, and then that release's own `install`. The
release before is kept for it, but only one is: copy its folder out of `/opt/ghostfleet/releases` first, and run
`bin/npx-install.mjs install` from the copy. Where the relay had its own name by hand before the upgrade, put
`relay.env` and the Caddyfile back from a copy after that, and start both again: a release from before
`--relay-domain` writes the pages' name into them, and the computers that joined at the relay's own are refused. With people inside, know what it does to them: their accounts, their spaces and
their files stay, and they are there again after the next upgrade, but until then nobody gets in. A passkey
belongs to the name it was made at, and a release from before the app's door does not know the app.

**A relay put in by hand between two releases.** When the relay needs a mend before the next release, it can be put
beside the installed one: its files in `/opt/ghostfleet/relay-<the first 12 of its commit>`, and
`50-relay-fix.conf` in `/etc/systemd/system/ghostfleet-relay.service.d`, whose `ExecStart` starts it from there. That
file goes over the unit, whatever release is installed. So the next install, which has the mend in its own relay, takes
it away, starts the relay again and asks which program runs; the folder it leaves, and names. A release from before the
mend does not know the file. Going back to one, put the file and the folder there again before its `install`, and that
release's own relay never runs. Any other file beside that unit is named by the install and left as it is.

**The name servers the spaces ask** are the VM's own, written to `/etc/ghostfleet/space-resolv.conf` before
the first service starts. Where the VM names only itself (a container does), the install stops and says
which file to write. Once it is there, no install touches it.

**If Docker does not start after a reboot**, on a server for people the walls are the first thing to ask
about: `journalctl -u docker -n 20` has the firewall's own words. Put right what they say, then
`systemctl reset-failed; systemctl start ghostfleet-firewall docker ghostfleet-provisioner ghostfleet-team ghostfleet-caddy`.
A reload of the machine's own nftables rules (`systemctl reload nftables`) empties every table there is,
ours too: run `systemctl restart ghostfleet-firewall` right after it.

At the end it prints the first admin's invite link, once. Open it, create a passkey, and invite
the rest from Administration → Users.

```bash
npx ghostfleet-cli install                  # again: changes only what differs (idempotent)
npx ghostfleet-cli uninstall                # removes the units, the tables, the containers,
                                            #   networks and volumes it made (asks first;
                                            #   --keep-data keeps the volumes and GFW_DATA)
```

After an uninstall with `--keep-data`, the next install brings each person's space back when they come in.

`uninstall` takes the sandbox out of Docker's list and undoes the people's disk as well. With `--keep-data` the
old disk's file stays, with a copy of everybody's files on it, and the last lines name it. `volumes.before`, which
the disk's `--move` left, is never deleted for you: it holds the volumes of every program on that Docker.

`npx ghostfleet-cli` with no argument is still the one-person install, as before. `install` and
`uninstall` are the company install, and on macOS they say so and stop.

### The first checks on a real VM

What no test here can do, run once by a person on the first real install:

1. **A real passkey over HTTPS**, signing up on a phone and signing in on a laptop.
2. **Connect Claude with a real account**, from a real space: Settings → Claude account → Connect.
3. **Names from inside a space.** `firewall.sh apply` says which name servers it gave the spaces. Check
   that one answers:

   ```bash
   sudo docker ps --filter label=ghostfleet.team=1 --format '{{.Names}}'   # gfc-<id>, one per person
   sudo docker exec gfc-<id> getent hosts api.anthropic.com                # must print an address
   ```

   If it prints nothing, write the right servers in `/etc/ghostfleet/space-resolv.conf` and run
   `firewall.sh apply` again: the file is never written over, and the opening follows it. A space that runs
   goes on with the old file, so start them again: `sudo docker restart $(sudo docker ps -q --filter
   label=ghostfleet.team=1)`.

## Proof

The rows, and where each runs:

| Row | Runs in |
|---|---|
| provisioner: refuses an unknown id, path characters, a second create, a body, no token; one audit line each | the suite (`ee/ghosts-team/test`), with a recording fake of `docker` |
| provisioner: the `docker run` it builds carries every flag in the table, and nothing from the request | the suite |
| firewall: the table it loads has every range, both hooks, priority `-10` | the suite (reads the ruleset text) |
| isolation, from inside A, each row again with its guard taken away | `ee/ghosts-team/test/isolation-rig.sh`: an Ubuntu container with the flags of `host/box.sh`, its own Docker (userns-remap), gVisor and nftables, so the VM is real and the Mac's own Docker is untouched |
| a person's share of the disk | the same rig, on a kernel with XFS and quotas (a stock Ubuntu's); on Docker Desktop's it says SKIPPED |
| Team server: a person sees only their own ghosts; deactivated is stopped and refused; the sweep with an injected clock | the suite |
| Connect Claude with a stub `claude` | the suite |
| solo Ghosts unchanged without Team | the suite |
| installer: `--dry-run`, then a real install up to HTTPS with a local CA, then `uninstall` leaving nothing | `ee/install/test/vm-rig.sh`, the same kind of scratch Ubuntu container |
| a server for people: the released package with a computer on its relay, this one over it at new names, a code from the console, a person in from outside in a phone-sized browser as far as Connect Claude, the same code refused to a second one, their account deleted, nothing of them left | `ee/install/test/vm-rig.sh hosted`; on a machine that had nothing before, `vm-rig.sh hosted clean` |
| no space is up without the walls, at a boot, at a boot where they cannot be loaded, while they are loaded again, and with two people's spaces when Docker is started again by hand; and the watcher sees one with the units as they were | the same, watched from before Docker (`rig/watch.mjs`) |
| back to the released package with somebody living there, and forward again: their account, their space and the file in it | the same, or only this with `vm-rig.sh hosted back` |
| "Restart my space" of a sandbox that is really dead, by the phone of its person: started again long before the ten minutes are over, their file in it | `vm-rig.sh hosted hung` |
| a code: wrong, used up, ended, turned off, the last place, the limits | the suite; its screens in a browser in both languages, `ee/team/test/code-door.test.mjs` |

The rig rows need Docker and a container that may mount, which CI's runners are not set up for; they
are run by hand, and the PR says what they printed. A real Claude login cannot run anywhere but
by a person: it is in [the first checks on a real VM](#the-first-checks-on-a-real-vm).
