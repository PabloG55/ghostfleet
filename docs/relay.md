# Relay: a phone reaches its machine without Tailscale

**Status:** design, reviewed and approved by the lead; the answers to its open questions are in
[Decisions](#decisions) at the end, and one of them is still open. Phase 2a built the core, the
relay and the machine's side. Phase 2b is the phone's bootstrap in `web/relay/` (§7, "The
bootstrap as built"); the bridge that runs the phone client inside it is phase 2c. The
Tailscale route ([mobile.md §5](mobile.md#5-transport-reachable-from-anywhere-routable-from-nowhere))
does not change, and it stays the recommended one wherever Tailscale can be installed.

Some people cannot or will not put Tailscale on their machine and their phone. For them, the
machine dials out to a relay we run, the phone connects to the same relay, and the relay passes
bytes between them. [mobile.md §1](mobile.md#1-the-constraint-everything-else-follows-from)
says why that is not a small change: the endpoint is remote code execution by design, and §5
rejected quick tunnels because they publish it. A relay is acceptable only if **a compromised
relay host still cannot read, inject, replay or act**. Each section below ends by saying what
someone who holds the relay host can do once that section's choice is made. That sentence is
the test each section has to pass.

The examples use the demo fleet's machines, `laptop` and `vm` (`web/fixtures/paired.json`), and
two placeholder hosts: `<pilot-host>`, where the relay runs, and `<client-host>`, which serves
the phone's bootstrap (§7). The client host is `connect.ghostfleet.pablogarces.dev` (decision 1);
the placeholder stays where the point holds for any host that serves the bootstrap. The relay for
whoever runs none of their own is `relay.ghostfleet.pablogarces.dev` (`lib/relay/join-code.mjs`). The
pilot relay's host stays a placeholder everywhere, and examples that need one use `relay.example`.

## 1. Four things must hold, and the relay may control none of them

1. **The channel.** The phone and the machine encrypt end to end with keys the relay never
   sees. The phone checks the machine's key against one it took from the machine's own screen
   (§6).
2. **The code.** The relay host does not serve the JavaScript that holds the phone's keys (§7).
   If it did, point 1 would be decoration: the relay would serve a page that reads everything
   before it is encrypted.
3. **The person.** A passkey proves the person is there, and the machine verifies it, never the
   relay (§8).
4. **The pairing.** A phone can be added only with a one-time code shown on the machine's
   screen (§6.2). If the relay could pair a phone, points 1 to 3 would protect the relay's
   phone.

The difference from what §5 rejected is what reaches the machine from the internet before
anyone is authenticated:

| route | reaches the machine before authentication | who can read the traffic |
|---|---|---|
| a quick tunnel (§5, rejected) | the whole HTTP router: every route, its parser, its sign-in | the tunnel's operator, in plain text |
| this relay | one 96-byte handshake message, which the machine answers only if it decrypts to a phone it paired | only the phone and the machine |

## 2. The shape

```
 phone                                   the VPS                                  the person's machine
 ┌────────────────────────────┐          ┌───────────────────────────────┐        ┌───────────────────────────┐
 │ bootstrap, <client-host>   │   wss    │ outer Caddy (not ours)        │  wss   │ fleet-serve               │
 │  device key, pins, passkey │─────────►│  └► the pilot box's Caddy     │◄───────│  relay link (dials out)   │
 │  ┌──────────────────────┐  │          │       /relay/v1/* ─► relay    │        │  relay listener ─► router │
 │  │ vm's UI, sandboxed   │  │          │       (ee/relay, loopback)    │        │  noise.key, link.key      │
 │  └──────────────────────┘  │          └───────────────────────────────┘        └───────────────────────────┘
 └────────────────────────────┘
       ▲                                                                                       ▲
       └──────────── Noise IK, end to end: the relay carries it and cannot open it ────────────┘
```

| | holds | never holds |
|---|---|---|
| the machine | `noise.key` (its identity, X25519), `link.key` (its sign-in at the relay, Ed25519), the public keys of its paired phones and of their passkeys, sha256 of live session tokens | a phone's private key |
| the phone | the machine's public key, pinned from the QR; its own device key, non-extractable; the session token | the machine's private keys |
| the relay | each enrolled machine's link public key, a label, when it was last seen, byte counts | any private key, any phone's identity, any token, any plaintext |

## 3. Setup, end to end

1. The owner, on the pilot box: `relay-admin invite --label vm --url https://<pilot-host>/relay`.
   It prints a one-time invite, valid for 24 hours, and under it a **join code** that carries
   the invite with everything else the machine needs (below).
2. The person, on their machine, pastes the join code in one of two places:
   - the app: Settings → Phones → **Connect a phone** → **Use it from anywhere**. It is a
     paste-only field, and nothing else is asked;
   - or a terminal: `fleet-serve relay join <join-code>`. The three-argument form,
     `fleet-serve relay join https://<pilot-host>/relay <invite> --client https://<client-host>`,
     still works.

   The machine makes its two keys, enrols `link.key` at the relay, and is on it as `vm`.
3. **Connect a phone** now opens on the relay's QR, with its five-minute countdown, in the sheet
   that draws the Tailscale one. Where the machine has a tailnet address too, that QR is one tap
   away and the relay's one tap back. `fleet-serve relay pair` shows the same QR in a terminal.
   Either is good for one use, for five minutes, and is shown only to the clients allowed to see
   it (§9).
4. The phone's camera opens `https://<client-host>/#…`. The person adds it to the home screen,
   opens it, and it pairs and asks for Face ID to create a passkey. The fleet appears.

**The join code** (`lib/relay/join-code.mjs`) is base64url of `{"v":1,"r":<relay URL>,"i":<invite>,
"c":<client origin>}`, about 200 characters. It replaces three strings that had to be copied
separately, each a chance to paste the wrong one, with one. Nothing in it is a key: the invite is
its only secret, and that secret is good once, for 24 hours, and was already handed from one
person to another. `relay-admin invite` prints a code only when it knows the relay's public URL
(`--url` or `GFR_URL`). The client origin comes from `--client` or `GFR_CLIENT`, and defaults to
the client host. Whitespace anywhere in a pasted code is dropped, because a terminal wraps it and
a chat adds a line break. A code is refused with a reason the app puts into plain words:
- `empty`;
- `bad`: not a code, or only part of one;
- `version`: made by a newer ghostfleet. The version is read before the fields, so a later code
  is answered "update", not "that is not a code".

The app takes a code only for the official page or one this machine lists (§9, "A code pasted into
the app"); a code for a page of your own needs `relay_client_origins`, or the terminal.

The app checks the code's shape before it asks for anything, so a code cut short never reaches
the machine, a passkey or the relay.

After that, opening the app connects through the relay, and it asks for Face ID under the same
rule as today: after 15 minutes without a request.

**Without an invite.** Steps 1 and 2 are for whoever runs a relay or was invited to one. For everybody else,
pressing **Connect a phone** is all there is: the machine joins the relay of `DEFAULT_RELAY` by itself (§5.1), and
the sheet opens on that relay's QR, with "Use Tailscale instead" as a link under it. Nothing joins before that press,
and `fleet-serve relay pair` is the same press in a terminal. The sheet says that it goes through us and what we see
of it. When the relay has no room, it says so and leads to Tailscale.

It is **off** until an app that reads the QR is in the stores. The switch is one line, `RELAY_BY_ITSELF` in
`lib/relay/join-code.mjs`. `relay_self` in serve.json is one installation's own word: `true`, `false`, or the URL of a
relay of its own, whose client page is then the first in `relay_client_origins`. A person's space on a Team server never
joins by itself, whatever either of them says: it comes by its server's invite, and is held and taken off by the name in
it. Before the line is turned on, the relay has to run this version with `relay-admin signup open`: an older one refuses
such a machine, which the sheet can only call a failure.

## 4. Where it runs for the pilot

**One process in the pilot box.** `ee/relay/server.mjs` runs as a systemd unit beside the Team
server's, under its own user (`ghostfleet-relay`), with the installer's usual hardening, plus
`MemoryMax=256M`, and with its data in `/var/lib/ghostfleet/relay` (0700). It listens on a
loopback port (8791 unless that is taken). The box's Caddy sends `/relay/v1/*` there and
everything else to the Team server, as now. The port belongs behind such a front and is never opened to the
internet: the front reads whole requests before it passes one on and gives the relay the caller's address, and what an
address is held to (§10) is worth nothing without it.


```
<pilot-host> {
	handle /relay/v1/* {
		reverse_proxy 127.0.0.1:8791 {
			header_up -Cookie
			header_up -Authorization
		}
	}
	handle {
		reverse_proxy 127.0.0.1:8790 …    # the Team server, unchanged
	}
}
```

Why each part:

- **Its own unit, not a route inside the Team server.** Anyone on the internet can open a relay
  socket, and the Team server holds the pilot's passkeys, sessions and seats. A bug in the relay
  should cost the relay. And "the relay holds nothing worth stealing" (§2) can only be checked
  if the relay has its own process and its own files.
- **From the installer, not a hand edit.** `install` rewrites the Caddyfile and the units on
  every run (`ee/install/lib/layout.mjs`: "a re-run rewrites it"). A route added by hand would
  vanish at the next install, with no error, and every machine would go offline. So the route
  and the unit come from `install --relay` (decision 4).
- **`Cookie` and `Authorization` are stripped.** The relay's path is on the Team app's host, so
  a browser holding a Team session for `<pilot-host>` could send its cookie along. The `gfw`
  cookie is `SameSite=Strict`, so the bootstrap's cross-site socket does not carry it today.
  Stripping it at Caddy means the relay never receives one even if that changes.
- **It serves no page, script or file, and sets no cookie.** It answers WebSocket upgrades on
  `/relay/v1/machine` and `/relay/v1/phone`, and 404 to everything else.
- **It opens no outbound connection.** So no network change is needed, and nothing on the host
  changes: no port, no container, no edit to the outer Caddy.

**What the outer Caddy sees.** The host's outer Caddy belongs to another product. It terminates
TLS for `<pilot-host>` and forwards to the box. It sees the request line
(`GET /relay/v1/phone`), the client's address, and then ciphertext. No machine id appears in any
URL, so its access log cannot say which machine a phone reached. The design assumes it forwards
every path of `<pilot-host>` to the box, WebSocket upgrades included, with no idle timeout under
60 seconds. The lead checks that at deploy with a read-only upgrade request, and goes through its
owner if anything there must change (decision 3).

**The origin is shared, and that settles §7.** Everything at `https://<pilot-host>` is one
browser origin: the Team app, the relay's path, and anything that the outer Caddy, the box's
Caddy or the relay process chooses to answer there. Three parties can serve script on that
origin, and one of them belongs to another product. A phone page there would share its storage
with the Team app and would have to trust all three. So no phone code runs on that origin (§7),
and no passkey is made for it (§8).

**Holding the relay host** (root in the box, the relay process, or the outer Caddy): it sees
which machine links are up and from where, how many phone sockets open to each and when, and how
many bytes cross. It can refuse or cut any of them. Sections 6 to 9 are why it can do nothing
more.

## 5. The protocol

### 5.1 The machine's link

The machine dials `wss://<pilot-host>/relay/v1/machine` and keeps one WebSocket open.

1. The relay sends a challenge: 32 random bytes.
2. The machine answers `auth {v: 1, machine: <id>, sig}`. `sig` is an Ed25519 signature by
   `link.key` over `"ghostfleet-relay-link/1" ‖ <the relay URL as configured> ‖ challenge`.
3. The relay checks `sig` against the public key it enrolled for `<id>`, and checks that `<id>`
   is not disabled. The link is live. Anything else, or no answer within 10 seconds, closes the
   socket.

An unknown id and a bad signature get the same answer on the wire, `unknown`, so a stranger
cannot use the answer to learn which ids exist. The relay's own log keeps the real reason.
`disabled` is said only after a signature that verifies: only the machine can learn it is
disabled. So is `held`, for a machine that may not link for the moment and asks again every 5 seconds: a
person's space whose lost phone has not been put out yet (docs/ghosts-team.md §5). A phone asking for an unknown, disabled or offline machine gets the same `offline`,
and `last_seen` is given only for a machine that exists and is enabled.

Joining is the same exchange with `join {v: 1, invite, link_pub, sig}` in place of `auth`. The
relay checks the invite (stored as its sha256, one use, 24 hours). It stores `link_pub` under a
new random 128-bit machine id with the invite's label, and answers with the id.

**Without an invite**, it is `signup {v: 1, link_pub, sig}`. The message carries a key and a signature and nothing
else: no name, no label, nothing about the computer. The id is not random here but the first 16 bytes of
sha256(`"ghostfleet-relay-id/1" ‖ 0 ‖ link_pub`), so a machine that comes back is itself again and its phones find it.
An id whose key was rotated is not given to the old key. The relay takes such machines only while `relay-admin signup
open` is in force, which it is not by default, and within the numbers of §10. Every refusal is one answer,
`no_room`; only the log has which number it was. A refused stranger makes the relay write nothing but that line.

Such a place is lent. It is given back after 24 hours if no phone has used it, and after 60 days if nobody has seen
it. "Used" is the machine's first answer to a phone, which it gives only to one that holds the QR's code or a paired
key. A machine that lost its place asks for it again if it has phones, and is otherwise on no relay until the next
press. `relay-admin signup close` ends the taking in one command, and those that joined stay. `signup clear` closes
nothing: it removes those that no phone uses, and `clear --all` all of them. So `close` comes first, or a machine with a
phone asks again and is back at once. Both, in that order, belong before an older relay is put in the place of this one:
it knows nothing of this and would take such machines for invited ones. Invited machines are touched by none of it, and
an invite gets in however full it is. What such a machine used this month stays counted when it leaves, since it can
be back a moment later.

Why this shape:

- **A signature, not a shared secret.** The relay stores only public keys, so a copy of its
  database lets nobody sign in as any machine. The signed text includes the relay's URL, so a
  signature made for one relay cannot be replayed at another. A relay that moves to a new address would
  refuse every machine it has, with the right key, so it can be told the ones it had before
  (`GFR_OLD_URLS`, `--old-url`): they stay good for the machines on its list, and nobody new joins at one.
- **A WebSocket on 443.** It passes both Caddys unchanged, needs no port, and gets out through
  company proxies that allow HTTPS.
- **The link key is not the identity key.** `link.key` only signs the machine in at the relay.
  The phone pins `noise.key`, which never signs anything for the relay. Losing `link.key` lets
  someone take this machine's place at the relay. It does not let them pass as this machine to a
  phone.
- **The newest link wins.** A second link with the same id replaces the first, and the first
  link's streams close. Without this, a laptop that slept would leave a half-open socket that the
  relay holds until it times out, and the machine would stay offline that long. The cost:
  someone with a stolen `link.key` can keep knocking the real machine off. The machine logs each
  time it is replaced (§11), and `fleet-serve relay rotate` replaces the link key.

**Holding the relay host:** it learns each machine's link public key, label, address and
connection times, and it can refuse a link. It cannot sign in as a machine anywhere, and it
learns nothing a phone pins.

### 5.2 How the phone finds its machine

The machine id is in the QR (§6.2). The phone opens `wss://<pilot-host>/relay/v1/phone` and sends
one first frame, `{v: 1, machine: <id>}`. The relay looks for a live link with that id:

- **found:** it answers `ok`, sends the machine an `OPEN` with a new stream id, and from then on
  passes frames;
- **not found:** `offline {last_seen}`. An unknown or disabled id gets the same answer, so the
  relay does not confirm which ids exist;
- **over a limit:** `busy {retry_after, limit}` (§10), where `limit` is `streams`, `new_streams` or
  `month`. The phone says something different for the month (§11).

These answers are the relay's word and nothing authenticates them, so the phone shows them as
"the relay says" (§11). The id goes in the first frame and not in the URL, so the outer Caddy's
log never records it.

**Why an unguessable id rather than a name.** It is the routing key and nothing more. Without
it, a stranger cannot even make a machine do a handshake. It is not what protects the machine;
the pinned key is. A leaked id costs the machine at most some failed handshakes, and those are
rate-limited (§10).

**Holding the relay host:** it can send a phone to the wrong machine, or say a machine is offline
when it is not. The first fails the handshake, because the machine that answers does not hold
the pinned key, and the phone says so and sends nothing (§11). The second is denial of service,
which a relay can always do.

### 5.3 Framing

The relay sees two kinds of socket, and adds only a stream id.

On a **phone socket**, after the first frame, each binary message is exactly one Noise message
(§6.3), at most 65,535 bytes.

On the **machine link**, each binary message is:

```
byte  0     type: 1 OPEN (relay → machine) · 2 DATA (both ways) · 3 CLOSE (both ways)
bytes 1–4   stream id, uint32 big-endian, chosen by the relay, never reused on one link
bytes 5–    DATA: one Noise message, unchanged · CLOSE: one reason byte · OPEN: nothing
```

The relay copies each Noise message from one socket to the other without reading it. A CLOSE
says why: the phone left, the machine closed it, idle, slow reader, a limit, or the link was
replaced.

**Why so little.** Every byte the relay parses is a byte it can get wrong, and nothing it could
parse would be trusted by either end anyway. There are no flow-control frames: a stream whose
reader is slow gets 1 MB of buffer at the relay and is then closed (§10). One person's few
streams share a link, so one stream holding up the others behind it is acceptable for the pilot.

**Holding the relay host:** it can drop, delay, duplicate, cut short or change any frame, or open
streams of its own. Each of those either fails decryption at the far end, which closes the
session, or arrives as a handshake from a key the machine does not know (§6.3, §6.4).

### 5.4 Inside the tunnel

Once the handshake is done, the phone and the machine exchange records, one per Noise message:

- `req {id, method, path, headers, idem?, beat?}` with its body in chunks of up to 32 KB, and
  `res {id, status, headers}` with its body the same way. These are fleet-serve's own HTTP
  routes, unchanged (§9);
- `ws {id, path}`, `wsmsg`, `wsclose`: the terminal's WebSocket, carried as records;
- `recheck {id, idem, beat}` and `rechecked {id, ran, sure}`: after a drop, what the machine kept
  for a change it may already have run (§5.5). `ran: true` is followed by that change's stored `res`.
  `ran: false` says only that the machine holds no such change, unless it is also `sure`;
- `beat`: a mark from the machine's own clock, on every answer it gives (`pong`, `res`, `auth_ok`,
  `need_passkey`, `paired`). A change (a `req` with an `idem`) names the last one its phone saw, and
  so does what is typed (`wsmsg`), which is how the machine knows how old it is (§5.5);
- `ping {n}` and `pong {n}`, every 15 seconds while the app is in front (§5.5). A ping is not a
  request: the machine answers it before it looks at any token, so it never extends the sign-in;
- `auth {token}`, `need_passkey {challenge, allow}`, `assert {…}`: the unlock (§8). An `auth` with
  no token is the lock;
- `pair {name}`, `paired {device, challenge, left}` and `register {…}`: pairing (§6.2), on a session
  the code opened or one opened by a phone that has not made its passkey yet.

Every record is padded to a multiple of 256 bytes before it is sealed.

**Why.** The machine's router, sign-in and audit log are reused, not written a second time for a
second transport. That is the reason fleet-serve itself is a transport over code that already
exists (mobile.md §3). The padding means the relay cannot tell a small read from a small write,
or a stop from a list, by its size. It still sees timing: keystrokes in a terminal cross as they
are typed.

**Holding the relay host:** it sees how many records cross, their padded sizes and their timing.
It cannot tell which route a record is for.

### 5.5 Reconnects

- **The machine's link** reconnects after 1 second, doubling to at most 60, with 20% jitter. A link
  that held takes one doubling back for each half minute it was up, so on a poor line that is cut
  every minute the machine is back in a second each time, and a relay that drops every link it is
  given is still asked once a minute at the most in the end. A link whose place another connection
  took takes nothing back until it has been up for 5 minutes: two machines with one key hold the
  place for as long as the other waits. It also reconnects at once when the clock
  jumps, which means the machine just woke. That is asked of every record before it is looked at, and
  not only of a timer: a change the relay had ready for that moment would otherwise run after the
  phone was told that it did not (below), for its refusal ends by the same clock. It sends a WebSocket ping every 25 seconds, and the
  relay closes a link that sent nothing for 75. 25 seconds is under the idle timeouts that
  proxies and home routers commonly use.
- **The phone** reconnects when the app comes forward, because iOS suspends an app's sockets in
  the background, and never before. That is a new socket and a new handshake (one round trip
  through the relay), then `auth {token}` inside. If the token is still live (15 minutes since the
  last request, as today), there is no Face ID. There is no session-resumption ticket: a fresh
  handshake costs two key agreements, and a ticket would be one more thing someone could replay.
- **A page nobody is looking at does not reconnect.** The machine takes an `auth {token}` as use,
  like any request, so each one starts the 15 minutes again. A hidden page that made its session
  again every time the machine ended it (45 seconds, below) kept the sign-in alive for as long as
  it stayed open, and hours later let in whoever picked the phone up. The machine's page stops its
  own repeated reads while it is hidden, for the same reason; the ones that go on end by
  themselves (a pairing code being watched for its five minutes, an update that is running).
  "Hidden" is the browser's word for it: the app behind another, a tab behind another tab, a
  minimised window. A window that is in view and only not the one being typed in is not hidden.
  So on a computer too, a tab left in the background for 15 minutes asks for the passkey again.
- **A request in flight when the connection drops:** a read is sent again, and so is a change
  none of which had left the phone. A change that had left is never sent again: on the new
  session the phone sends `recheck {idem, beat}` and shows "Checking whether vm got it…" (§11). The
  machine answers from what it kept for that `idem`: the stored answer when the change ran. A
  change cut off partway through its body is forgotten on the machine and never ran, and it says
  so. `recheck` needs no sign-in, only the paired phone's own key, so a change is settled even when
  the sign-in ran out meanwhile. (Sending it again with the same `idem` would be safe too, because
  the machine answers a repeated `idem` from what it stored (§6.4); asking instead means the phone
  never has to decide whether that holds for a body that arrived in pieces.)
- **A change the machine does not hold is not, for that, one that did not run.** The relay may have
  kept the frame, cut only the phone's side, and be waiting for the answer to deliver it to the
  session it was sent on, which is still open. Or the machine ran it and started again since. A
  person told "it did not run" sends it again, and it runs twice. So, asked about a change it does
  not hold, the machine does two things. It refuses that `idem` from then on, for 65 minutes, which
  is longer than any session it could still arrive on. And it says whether it is `sure`: only when
  its list has held every change since the beat this one named. The list begins when the machine's
  link does, and what it lets go of moves that beginning on: an answer 10 minutes after its change
  finished, and the oldest past 256. When it is not sure, the phone says that vm can't say (§11).
  - **One list for each phone,** and a change is entered in it only when the phone that sent it is
    signed in. In one list for all, a paired phone pushed out what another had sent, even locked.
  - At most 1,024 are refused for one phone at a time. Past that the machine is not sure of any more.
- **How old a change may be: 45 seconds, by the machine's clock alone.** The change names the last
  beat its phone saw. One that names an older beat, or one from before the machine started again, is
  answered `408` with `x-relay-not-run` before any route sees it, and the phone says that it did not
  run. A change with a long body (a photo) must also be whole within 2 minutes of its first record,
  which is as long as the phone waits for its answer. What is typed in a terminal has the same 45
  seconds; past them it is not typed, and the terminal closes. The phone's clock decides nothing. It
  is used to save an honest change from being refused: over a connection quiet for 20
  seconds, the phone asks for a new beat before it sends one, and it sends no more while 256 KB
  still wait at its socket, where a beat would grow old behind a photo.
  - **That age begins when the change leaves,** so the phone counts the time before it too, by its own
    clock. A change that could not leave for 45 seconds after the press (there was no connection, or
    no room on it) is not sent when it could, and the phone says that it did not run. None of it left,
    so that is certain.
  - **A photo that was refused, or not answered in time, stops where it is.** The machine lets go of a
    body that is not whole after its 2 minutes, and refuses the change.
  - **A photo goes up no further ahead than the machine has said it holds,** by a `ping` behind it and its
    `pong`: half a second's worth at the pace the line shows, 64 KB at least and 256 KB at most
    (`lib/relay/flow.mjs`). The phone's own socket says what the relay has taken, and a machine that takes
    a photo in more slowly than the phone sends it left the rest at the relay, which closed the stream at
    1 MB (§10). Less than that on a slow line, because what is pressed meanwhile waits behind it, and so
    does the phone's word of what it has taken (below). Long bodies go one after another. An upload
    (`/api/attach`) that waits behind another does not grow old while the line moves: it does nothing in a
    session by itself. It does grow old when the line stands still, or the phone sleeps, and so does
    anything else in it.
- **What the machine sends up is a short queue, and its phones take turns in it** (`lib/relay/uplink.mjs`).
  With everything sealed as it came, a film on a computer with 60 KB/s up put 10 MB before the next
  beat. The beat was minutes old when the phone got it, and 15 of 19 honest messages were refused, with
  nobody attacking.
  - *How much is let go at a time:* half a second's worth at the pace the line has shown, and what goes by
    on the way there and back; at least 64 KB. It is counted by WebSocket pings to the relay, one every 16 KB, whose pongs say what has
    arrived. The machine's own socket says nothing of what the system and the router still hold.
  - *What goes next:* whoever has been given the least bytes, first among the phones and then among
    what one phone is being told. A short answer goes before the next piece of a long one. A phone
    that asks for all it can get, locked or not, on one session or several, has its share and no more.
    The records of one request, or of one terminal, keep their order.
  - *The order is chosen before a record is sealed,* because a sealed record has its number, and the
    phone ends a session in which one is missing. The beat is put in at that moment too.
  - *What waits:* a long answer waits at its route while 256 KB of its session do, and a terminal's
    program is read no faster than the machine's own line takes it. A session with 4 MB waiting, which only
    a flood of requests makes, is closed. A `bye` goes before all that waits, and nothing of its session after it.
  - *A phone slower than its machine.* A pong says that the relay has the bytes, and not that the phone
    does. The relay closes a stream once 1 MB waits for it (§10), so 3 MB printed in a terminal, to a
    phone at 300 KB/s, ended the session. The phone now says how much it has taken: the bytes of every
    record since the handshake, as `took` on a `ping`. No more of its session is on its way than half a
    second's worth at the pace it shows and what goes by on the way, 64 KB at least and 512 KB at most.
    - It is said as the session opens, after every 16 KB, at most twenty times a second, and on every
      other ping. The first kind has a number of its own (`n: -2`), is not answered, and does not
      count as the phone being there: a session nobody is at ends after its 45 seconds as before.
    - The number is the phone's to write. One that is no whole number, goes back or is more than was sent is
      passed over. A session whose window is shut is passed over too, and nobody waits for it; when it
      opens it has its turn and does not make up for the time. A `bye` passes a shut window. A phone that
      pings and has taken nothing for 45 seconds, with something on its way, is let go.
    - *What it costs:* half a megabyte for each trip there and back, so one session gets about 4 MB/s at
      60 ms, 2.5 at 150 and 1.4 at 300, however fast the line is. The way there and back is the shortest
      the session has seen, so a line that gets much longer during a session slows a large answer until
      the next connection.
    - *Either end may be older.* A page that never says it has no window, as before. A machine that does not
      know the number answers it like any `ping`, and the page then stops saying it.
- **An older page, or an older machine.** Neither has the unsafe answer left:
  - *An older page and a machine with beats.* The page names no beat, so its changes have no age
    limit: a relay can hold one for as long as the session lives, up to 60 minutes. It believes
    `ran: false` of any change that left in the last 9 minutes, so the machine says that only when its
    list reaches back 10, and otherwise gives no answer: after 2 minutes the page says that vm did
    not answer in time. What it asked about is refused from then on, as above.
  - *A page with beats and an older machine.* The machine sends no beat and no `sure`. Changes go
    as they did, and every one the machine does not hold is one the phone calls not known.
- **A session ends** after 45 seconds with no record from the other side, and after 60 minutes in
  any case. The phone keeps an open one alive with a `ping` every 15 seconds, on every screen that
  holds a session (the unlock card and the pairing step too, where nothing else is sent), and only
  while the page is in front. On its side it counts the same 45 seconds: with three pings
  unanswered and nothing else heard, it closes the session. Three rather than one because the relay
  takes up to 75 seconds to let go of a computer that went to sleep, and until then a new handshake
  is answered by nobody.
- **After a session ends** no error is raised. With the computer's page open and in front, the
  phone makes a new handshake by itself, at once, and tries three times before it says anything.
  With the page hidden it waits, and those tries start when the page is in front again. Either way
  the page stays where it was, with what was typed in it; a terminal that was open on it says the
  connection dropped, and **Open again** picks the same one up. On the unlock card, the tap on
  **Unlock with Face ID** makes the handshake and then asks for the face; so does a tap once the
  card's challenge is too old to be taken (it is good for 2 minutes). The pairing step's button
  does the same, with the phone's own key in place of the code, until the QR's five minutes are
  over (§6.2).
- **A computer that does not answer is not called another one.** Two things end a try with no
  answer to the first handshake message: a machine that cannot read it, because it does not hold
  the pinned key, and the relay letting go of a computer that fell asleep before it could. They
  close alike. So the phone asks once more, with the same key, before it says anything: a sleeping
  computer is not on the relay any more, which now says so, and a machine without the key closes
  again and is refused as another computer (§6.6). When the relay has not noticed yet, the phone
  waits 12 seconds and says that vm isn't answering. An answer that does not decrypt under the
  pinned key is refused at the first one. Nothing but the first handshake message is sent in any
  of these.
- **The lock is shown to who is locked.** When the machine's page opens with a sign-in that may
  still be good, it draws neither the lock nor anything of the machine's until its first read is
  answered. That answer opens it, or brings the lock. The lock asks for Face ID once by itself, and
  while that is up its button says so and cannot be pressed. Closed without a face, the button is
  back.

**Holding the relay host:** it can cut connections whenever it likes. Each cut costs a round trip
and never causes a second run of anything. It can hold a record back, and with it everything behind
it, for as long as the session lives: the 45-second silence starts again at each record, so letting
a few held pings through, one at a time, keeps the session open. What it gets out of that is a read
answered late. A change or a key pressed more than 45 seconds after it was sent is not run, however
the records were let through; one with a long body can be drawn out to 2 minutes more.

## 6. The keys

### 6.1 The keys at a glance

| key | where | kind | made | ends |
|---|---|---|---|---|
| machine identity, `noise.key` | the machine, `~/.config/ghostfleet/relay/`, 0600 in a 0700 folder | X25519 | `relay join` | `relay rotate --identity`; every phone pairs again |
| machine link, `link.key` | beside it | Ed25519 | `relay join` | `relay rotate`; no phone notices |
| phone device key | the phone, in IndexedDB, non-extractable | X25519 | pairing | `relay revoke`, or pairing again |
| passkey | the phone's platform authenticator | ES256 | pairing | removed with the device |
| session token | the phone; the machine keeps its sha256 | 256 random bits | a passkey unlock | 15 minutes unused, a lock, or a revoke |
| session keys | both ends, in memory only | AES-256-GCM | each connection | the connection |

### 6.2 Pairing: the QR

`fleet-serve relay pair` opens a five-minute, one-use window and shows it as a QR (on a
terminal, or with `--qr`) above the link it holds:

```
https://<client-host>/#pair=<code, 26 chars>&v=1&r=<pilot-host>/relay&m=<machine id>&k=<noise.key public, 43 chars>&n=vm
```

- The link is `lib/pair-qr.mjs`'s `pairLink`, as every pairing QR's is: an address of kind
  `relay` whose url is the client's origin, the code under that module's own `pair` key, and the
  rest as params beside it. `POST /api/relay/pair` returns the same link with the QR as rows of
  `1` and `0`, as `/api/phone-pair` does.
- `k` is what the phone pins. It changes only when the phone pairs again.
- `pair` is 128 random bits, good for one use and five minutes. Wrong attempts are not counted: no
  number of them finds 128 bits, and the relay could use the count up (§6.4). It is written in base32 (A-Z and 2-7), because `pairLink` keeps only the letters and
  digits of a code and upper-cases them: base64url would lose its `-`, `_` and lower case, and
  pair nothing.
- Everything after `#` is a fragment, which the browser sends to no server: not to
  `<client-host>`, and not to the relay.

The phone makes its device key (non-extractable), connects (§5.2), and runs `Noise_IKpsk2` with
`k` as the machine's static key and a pre-shared key derived from the code's 16 bytes. The
machine accepts this pattern only while a pairing window is open. The first record it can
decrypt proves that the phone had the code. It then stores the phone's public key as a device, and
the phone creates its passkey (§8), on the same session if that one lasts.

**The passkey step can be left and come back to.** It waits for a person, and a page nobody is
looking at loses its session after 45 seconds (§5.5). By then the code is spent, and it stays
spent: what opens the next session is `Noise_IK` (§6.3) with the device key that the code let in.
The phone sends `pair` again and gets `paired` again, with a challenge made for the new session.

- **Until when:** the end of the window its code came from. The machine writes that time on the
  device when the code is used (`exp` in `relay.json`) and nothing moves it. `paired` carries
  what is left of it in seconds (`left`). A new session after it is refused as an unknown device,
  and the phone says that the pairing timed out. A session already open at that moment may finish,
  as it always could.
- **Who:** the phone that used the code, and no other. The key is non-extractable, and the QR
  shown to a second phone is still a spent code.
- **What it may do:** `pair`, `register` and `ping`. Any other record from a device with no
  passkey closes its session: having had the code is not a sign-in.
- **How it ends without a passkey:** the third refused passkey, counted across its sessions, or
  the window's end. The device and its client are then removed.
- **When the answer is lost:** a phone whose passkey was registered and never heard so sends
  `pair`, and is told `done` with the credential's id. It is paired, and not signed in by that:
  opening the machine asks for Face ID.

A machine from before this sends no `left` and removes the device as soon as the session ends, so a
phone that comes back to one is told that the pairing timed out. A phone from before this never
comes back, and the machine removes its half pairing at the window's end.

Why:

- **The QR is the one channel the relay cannot touch.** It goes from the machine's screen to the
  phone's camera.
- **`k` in the QR means the phone never trusts a key the network gave it.** There is no
  trust-on-first-use step for anyone to subvert.
- **The code is the handshake's pre-shared key, not a field in a request.** A phone without it
  cannot finish the handshake. Because the pre-shared key is mixed with the key-agreement
  results, a recorded handshake gives nobody a way to test guesses offline.
- **There is no typed fallback in the pilot.** A 43-character key cannot reasonably be typed, and
  a short code without the key would be trust on first use again.

**Who may see the QR.** Whoever can read the QR can add a phone that lasts until it is revoked.
So the desktop client shows it under the same gate that `qr-pair` gives the Tailscale route's
QR (mobile.md, "Connecting a phone by QR", when that lands), and only to one of these:

- the app on the machine itself, on local trust; or
- an enrolled client that has **just** passed a passkey assertion again, with user verification,
  for this purpose. A session token alone is refused: the QR makes a lasting device, and a stolen
  session must not be able to. On Windows this is the only way in, because fleet-serve runs in
  WSL and the PC's browser reaches it from outside, so it never has local trust.

A paired machine is refused in every case. `fleet-serve relay pair` in the machine's own terminal
needs no gate: whoever can type there already runs code as the person.

The camera opens the QR in Safari, and on iOS Safari's storage is not the home-screen app's. The
device key has to be made where it will be kept, so pairing must finish inside the installed app.
How the link gets there was measured on the iOS 26.5 simulator, in the installed web clip, driven
by XCUITest:

- **Add to Home Screen stores the tab's address as it stands when Add is tapped**, fragment and
  all, after any `replaceState`. The clip's first launch opens exactly that address. So the
  Safari landing puts the link back into the address it took it from, and the first machine pairs
  in the app with nothing typed.
- **A manifest `start_url` wins over the address**, and the link is lost. The bootstrap's
  manifest has none, and the build refuses one.
- **Safari's storage does not reach the app**, and **a link opened once the app is installed
  opens in Safari**, not in the app. A later machine's link is copied on the landing and pasted
  in the app, where a tap raises iOS's own Paste. A sheet takes the link by hand if the clipboard
  is refused.
- **Every cold launch reopens the address the clip was added with**, its code long spent. The app
  acts on that link once. It keeps a hash of the code, under a label of its own, to know it has.
  The exception is a pairing left at the passkey step, which the link reopens: iOS closes an app
  it has no room for, and that step is where one waits.

Typing the code alone cannot pair through a relay, because the phone also needs the relay, the
machine's id and its key, which only the link carries. That is why the fallback is the link,
pasted, rather than the code.

**Holding the relay host:** it never sees the QR. Without the code it cannot pair, and without the
private half of `k` it cannot answer as the machine. It could put up a page at `<pilot-host>`
that says "pair here". No real QR points there, and the bootstrap never sends anyone there.

### 6.3 The session: Noise IK

Every later connection is `Noise_IK_25519_AESGCM_SHA256`:

```
<- s              the phone already holds the machine's static key: k, pinned
-> e, es, s, ss   96 bytes: the phone's one-time key, then its device key, encrypted
<- e, ee, se      48 bytes
```

The prologue is `"ghostfleet-relay/1" ‖ 0x00 ‖ machine id`, so both ends must agree on the protocol
version and on the machine, and a downgrade or a re-route fails the handshake. The phone's first
message carries no payload: in IK that payload could be replayed, so nothing is allowed to depend
on it. The machine looks up the decrypted device key among its paired phones, and an unknown key
closes the stream.

**Why Noise IK.** IK is the pattern for exactly this case, where the side that connects already
knows the other side's static key, and it is the one WireGuard uses. Noise is a small framework
that has been analysed, and it fits in about 300 lines on WebCrypto with no dependency. A
hand-built key agreement followed by AES is where protocol bugs live, and TLS inside the browser
would need a library. The device key travels encrypted, so the relay cannot tell two phones
apart by their keys.

AES-GCM rather than ChaCha20-Poly1305, because WebCrypto has no ChaCha. X25519 is in WebCrypto on
iOS 17 and later, Chrome 133 and later and Firefox 130 and later, and it is in `node:crypto` on
every node ghostfleet supports. The plan is one `lib/relay/noise.mjs` for both phone and machine.
That depends on node 18's `crypto.subtle` having X25519, which phase 2 checks. If it does not,
the machine's side uses `node:crypto` behind the same interface.

**Forward secrecy.** The session keys mix in `ee`, the agreement between the two one-time keys.
So a later theft of `noise.key` or of a device key decrypts no recorded session. It does reveal,
from a recorded first message, which paired phone opened that session.

**Holding the relay host:** it sees a 96-byte and a 48-byte handshake message, then ciphertext.
It cannot complete a handshake as either side.

### 6.4 Replay

| what is replayed | what happens |
|---|---|
| a phone's first handshake message | the machine answers with a fresh one-time key. The replayer lacks the phone's one-time private key, so it can derive nothing. It costs the machine two key agreements, and that is rate-limited (§10) |
| a session message, in the same session | Noise counts messages in each direction. A repeated, reordered or missing message fails decryption, and the session closes |
| a session message, in another session | the keys differ, so it fails |
| a passkey assertion | its challenge is used once and bound to the session it was issued on (§8) |
| the QR | the code is good once and for five minutes, so a screenshot taken after pairing is dead |
| the machine's sign-in at the relay | a fresh challenge every time, with the relay's URL inside the signature |
| the first message of a pairing | it opens nothing: whoever says it again cannot read the answer, and the pairing needs a record under the code. It is counted nowhere. Counted, it was a way to close the window on a phone whose code was good, for the message reads without the code: the relay could say five it had written down, of this pairing or of earlier ones |
| a change, after a reconnect | the phone does not send it again: it asks (`recheck`), and the machine answers from what it kept under the change's `idem` for 10 minutes. One it does not hold is refused if it arrives after all, and when the machine cannot be sure that it never ran, the phone says it is not known (§5.5). A change sent twice anyway would still run once, because the machine answers a repeated `idem` with its stored result |

The last row is not the relay resending ciphertext. It is the relay cutting the connection just
after a request crosses, in the hope that the phone sends it again. The phone never does, and
`idem` would make it harmless if it did: a prompt reaches its session once.

### 6.5 Rotation

- **`link.key`.** `fleet-serve relay rotate` makes a new one and enrols it at the relay over a
  short control connection of its own: that connection signs in with the old key, and the new
  key signs the same challenge, so only someone who holds both can move the enrolment. A control
  connection never replaces the live link, so the machine stays online throughout, and the live
  link uses the new key from its next connection. Phones notice nothing. Run it after a "took
  this machine's place" line (§11). `fleet-serve relay leave` tells the relay the same way; with
  `--force` it leaves without telling the relay, for a relay that is gone.
- **`noise.key`** does not expire. Because of forward secrecy (§6.3), an old key exposes no old
  session. It is replaced only by `fleet-serve relay rotate --identity`, which ends every
  pairing, and every phone pairs again by QR. It cannot be rotated in-band: "here is my new key",
  signed by the old one, is exactly the message someone who stole the old key would send. People
  rotate this key when they suspect a theft, so the QR is the only thing allowed to change a
  pin.
- **Device keys and passkeys** do not expire. Each is revoked on its own, with
  `fleet-serve relay revoke <device>` or from the desktop client's Settings. A revoke applies at
  the next handshake and closes that device's live sessions at once.
- **The session token** works as today: it ends after 15 minutes without a request. A lock ends it
  too (§8).

### 6.6 What pairing again means

The person scans a new QR from the machine's screen. That replaces this phone's device key,
passkey and pin for that machine, and deletes the old device on the machine. It is needed when:

- the phone lost the app's storage: a new phone, the app removed, or the storage evicted;
- the machine's identity changed: `rotate --identity`, or `~/.config/ghostfleet/relay` lost in a
  reinstall;
- the device was revoked.

It is not needed for a new link key, a ghostfleet update, a change in the machine's network, or
a relay restart.

**The phone never offers to trust a new key.** A key that does not match the pin stops
everything (§11), and the only way past it is a QR. So a relay that puts a different machine on
the line gets a refusal, not a prompt the person can tap through. This is the lesson of SSH's
host-key warning, whose fix people run without reading it.

**Holding the relay host:** nothing in rotation or pairing passes through it in a form it can
use. It can force the phone to reconnect, and never to pair again.

## 7. Who serves the phone's code

The question is who chooses the JavaScript that holds the phone's keys. That code sees every
byte before it is encrypted, so whoever serves it can do anything the phone can do.

| option | chosen by | someone holding the relay host can… | cost | verdict |
|---|---|---|---|---|
| **A.** The relay serves the client at `<pilot-host>/relay/` | the relay process, the box's Caddy, the outer Caddy | serve its own client at the next load, which ends the end-to-end encryption | none | rejected |
| **B.** The relay serves a small bootstrap, and a service worker pins the client's hash | the same three | serve a new worker script. The browser re-checks a worker's own script against the server on navigations, at least daily, without going through the worker, and installs new bytes. A worker cannot veto its replacement. A first install, or any time storage is cleared, takes the relay's bytes directly | small | rejected: the pin lasts until the next update check |
| **C.** TLS passthrough: the relay routes by SNI, and the machine terminates TLS at `<machine>.<relay-domain>` and serves its own client | the machine, as long as only it has a certificate for the name | get its own certificate. The name points at the relay host, which can answer the certificate authority's HTTP challenge. Certificate Transparency shows it, but only afterwards | an SNI router in front of the outer Caddy, wildcard DNS, a host port | rejected: breaks the pilot's hosting rules, and does not hold the line anyway |
| **D.** A static bootstrap on its own origin, `<client-host>`, published from the tagged release, with each machine's UI fetched through the tunnel | the release channel | nothing, because the relay serves no code | an origin, a publish step, and a bridge for the UI | **chosen** |
| **E.** An installed app: a native shell (Swift, Kotlin) with keys in the Keychain or Keystore, showing the same web UI in a web view, fetched through the tunnel | the developer's signing key and the app store | nothing | two native projects, signing, store review; against mobile.md §6's zero-dependency posture | the upgrade path |
| **F.** A signed web bundle whose origin is its signing key (Chrome's Isolated Web Apps) | the signing key | nothing | — | not available on phones; worth watching |

**Why D.** It is the only option that takes the relay host out of the code path and keeps the
phone a web app: no store, no native toolchain, one UI. Its trust root is the release channel,
which means the same accounts that publish the npm package every machine already runs. Someone
who takes over those accounts already reaches every machine. D adds the phones to what they
reach, but it adds no new party who can choose code. The relay host would be a new party: it
faces the internet and shares its host with another product. That is the party that must not
choose code.

**What D does not give.** The bootstrap is a live page. Whoever controls `<client-host>` can
change it for every phone at its next load, with no review. E removes that class of risk: its
updates are signed, reviewed and visible. The lead chose D for the pilot (decision 2), and E is
the documented upgrade path if iOS's handling of home-screen web apps fails the pilot, for
example by evicting storage or by the Safari-to-home-screen hand-off.

**What D looks like.**

- **`<client-host>` serves the bootstrap and nothing else:** no other site, no user content, no
  other path. It sends HSTS and a Content Security Policy whose `connect-src` names the relay, so
  the bootstrap cannot connect anywhere else. CI publishes it from a tagged release, never by
  hand.
- **The bootstrap is small enough to read in one sitting:** key storage, the QR, the handshake,
  the passkey ceremony, the list of paired machines, and a loader. Its service worker caches it
  cache-first, as `web/sw.js` does today, and handles push.
- **The UI comes from the machine.** After the unlock, the bootstrap asks the machine for its UI
  through the tunnel: one self-contained document that the build emits, named by its sha256. The
  bootstrap keeps it in IndexedDB under that hash, so the next open fetches nothing unless the
  hash changed. "Checks it" therefore means two things: the UI arrived over a channel
  authenticated by the pinned key, and a cached copy is used only when the machine names its
  hash. There is no separate pin on the code, because the machine is already the trust root for
  everything it runs.
- **Each machine's UI runs in a sandboxed frame** (`sandbox="allow-scripts"`, without
  `allow-same-origin`). The frame has an opaque origin, so it cannot reach the bootstrap's
  storage, its keys, its service worker, or another machine's frame. Its only way out is a
  `MessageChannel` to the bootstrap, which carries fetch-shaped requests and terminal streams to
  that machine's tunnel and nowhere else. The reason: if a machine's UI ran in the bootstrap's
  origin, one compromised machine could read the phone's keys for every other machine. It could
  also install a service worker that replaces the bootstrap on that phone for good.
- **The cost.** The phone client (`web/ui`, through `web/src/adapter.js` and `web/api.js`) assumes
  it has an origin of its own, with `localStorage`, a service worker, passkey calls and relative
  `fetch`. Inside the frame, each of those becomes a call over the bridge. `web/api.js` is the
  seam, which is why this is phase-2 work and not a rewrite. If the frame breaks something iOS
  needs, such as file pickers or audio, the fallback is to run the UI in the bootstrap's origin
  and limit a phone to one person's machines. That line is weaker, and it would be documented
  as weaker.
- **No version skew.** The UI always matches its machine's server, because the machine serves it.
  Only the bootstrap's protocol version has to match, and that is in the Noise prologue.

**The bootstrap as built (phase 2b).** `web/relay/`, built by `scripts/build-relay.mjs` into a
static site and published by `.github/workflows/connect-pages.yml` to GitHub Pages, on a pushed
tag `connect-v*` and on nothing else.

- **What it reaches is a build input.** The page's `<meta>` policy is `default-src 'self'` with no
  inline script, `frame-src`/`child-src 'self'` for the frame, and a `connect-src` that names the
  relays and nothing else. The relays come from the repository's Actions variable
  `RELAY_ORIGINS` (`wss://<host>[:port]`, space-separated); no tracked file names one, and the
  build refuses a missing variable, a path, a wildcard or plain `ws://`. A QR naming a relay the
  build was not made for is refused on the page before anything is sent.
- **What the phone keeps** is one IndexedDB database on the client host, `ghostfleet-relay`.
  `machines` holds, per paired machine, its id, name and relay; its pinned Noise key (public);
  this phone's device key pair for it, the private half a non-extractable X25519 `CryptoKey`;
  the credential id the machine registered; and the session token it last issued. `ui` holds each
  machine's document under its sha256. `seen` holds a hash of each pairing code the app has acted
  on, under a label of its own, so the link a cold launch reopens is acted on once (§6.2); while a
  pairing waits at its passkey step, that row holds its device key too, non-extractable as the
  others are, until the pairing ends or its five minutes do. The
  pairing code itself is never stored. It leaves the address when the page reads it, and the
  handshake spends it. The one exception is Safari on iOS, where the landing puts it back for
  Add to Home Screen to take (§6.2), and iOS then keeps that address in the clip it adds. What it
  keeps is a code the first launch spends, or one that lapses five minutes after it was shown.
- **The machine's document** is `GET /api/ui-doc` (its hash) and `GET /api/ui-doc/<hash>` (the
  bytes), through the tunnel. It is the phone client itself: `lib/relay/ui-doc.mjs` takes the
  `web/index.html` fleet-serve already serves and puts inside it what it would fetch, its
  stylesheets as `<style>` with their fonts as `data:` URLs, and its module graph (the built
  `phone.js` and every module it imports) as an import map of `data:` URLs, each relative
  specifier renamed to a bare `gf/<path>`. There is one copy of the client, not a fork for the
  relay: a module's bytes are the ones a phone on the tailnet runs, less their specifiers. A
  machine without the route answers 404, which the phone shows as "needs a newer ghostfleet"
  (§11). The bytes come in 256 KB parts, one request at a time (`Range: bytes=a-b`, answered
  206), each checked to be the part asked for, and the whole checked against the hash. The
  client is about two megabytes, and sent as one response it went past the relay's slow-reader
  limit (§10) whenever the phone read slower than the machine sent: on loopback in some runs, on
  a phone's link in every one. A machine from before parts sends its document whole, which is
  taken as it is.
- **The frame** is `frame.html` on the client host with its own policy (no network at all;
  scripts inline or from `data:`, which is how the import map's modules load; fonts and images
  from `data:` only), sandboxed `allow-scripts` without `allow-same-origin`. The bootstrap writes
  the machine's document into it once and hands it one `MessagePort`. A frame that loads again
  may have navigated, so every load after the handover is asked about over the port. The
  document that was handed over answers (`frame.js`, with the page's random nonce). A document
  the frame navigated to has no port and cannot answer, and a load unanswered for a minute is taken
  down. Until a load is answered the frame is hidden and inert, so a navigated frame is never
  seen or tapped while that wait runs. The two are never told apart by time. The frame's element fires its load only after the
  document's own load handlers have run, and the client boots in them. A grace of a second,
  from the handover and then from the document saying it had loaded, was outlasted twice on a
  slow runner, and the page took its own frame down before the client drew anything. The minute was ten seconds, and a phone
  that is out of memory stands still for longer than that, then goes on. While the frame owes its first word, or that answer,
  the page says after 25 s that it takes longer than usual (§11), and takes nothing down for it.
  That needs a page that still runs: Chrome gives the frame a process of its own, and in WebKit (measured in a headless
  26.5) the two share a thread, so a frame that is busy for 6 s holds the page's clock and its button for the same 6 s.

**The bridge as built (phase 2c).** The client reads one thing at start, `window.gfBridge`
(set by `frame.js`, frozen, holding the port and the machine's id and name). With it set,
`web/api.js` sends everything it would have fetched over the port instead; without it, nothing
changes. The bootstrap's half is `web/relay/src/loader.js`, with the requests and streams that are
out in `lib/relay/carry.mjs`, and every rule below is enforced there, not in the frame:

- **One frame, one machine.** Each port message is answered for the frame's own machine or
  refused. A message that names any other machine is refused before it reaches a tunnel, and the
  bootstrap never takes a URL, a host or a machine id from the frame to route by: a request is a
  method and a path on this machine (no scheme, no `//`, at most 4 KB), and one that carries a
  `url` or a `host` is refused and sent nowhere.
- **Requests** are fetch-shaped: method, path, headers, body. The bootstrap drops every header
  the frame may not choose (`Authorization`, `Cookie`, `Host`, `Origin`, `Referer`,
  `X-Fleet-Assertion`, the hop-by-hop and length ones, `sec-*`, `proxy-*`, `x-relay-*`), and the machine adds the session token itself
  (§9). At most 16 in flight and 16 MB a body. A change (anything but GET, HEAD and OPTIONS)
  gets an `idem` the bootstrap makes, so a drop after it left is asked about and never sent
  again (§5.5).
- **Streams** carry the terminal and the chat's live socket. At most eight to a machine: the
  ninth is closed at the port with §11's words. Every message down to the frame is counted until
  the frame says it read it, and a stream with more than 1 MB unread is closed, at the frame and
  at the machine, never buffered without bound.
- **Storage.** The frame's `localStorage` is a copy the bootstrap gives it at start, of this
  machine's settings only, kept in the bootstrap's IndexedDB under the machine's id and capped at
  1 MB. A name that could hold a secret (`session`, `token`, `cred`, `secret`, `passkey`, `key`,
  `push`) is refused, so a key, a token or a credential id can never be put there.
  `sessionStorage` is the frame's own and lasts as long as the frame.
- **Passkeys.** The frame never runs a ceremony and never sees a challenge. Its unlock asks the
  bootstrap, which runs §8 on the tunnel and tells the frame only that it is unlocked and until
  when. A destructive verb's fresh assertion is made by the bootstrap too, with a challenge it
  asks the machine for on this tunnel, and the frame gets a handle that its next request spends,
  once, within 100 seconds: the assertion itself stays in the bootstrap. When the frame's tap
  does not carry over to the bootstrap, the bootstrap asks on a sheet of its own, with a button
  whose tap does.
- **What the frame cannot have, and what it gets instead:**

  | the client reaches for | in the frame |
  |---|---|
  | `fetch`, `WebSocket` | the bridge, above |
  | `localStorage` | this machine's settings, above |
  | `navigator.credentials` | the bootstrap's ceremony, above |
  | a link that leaves the page | the bootstrap shows the address and asks; Open goes to the phone's browser, Cancel stays |
  | the clipboard | writing is allowed to the frame (`allow="clipboard-write"`); reading is not used |
  | the service worker | not registered in the frame; the bootstrap has its own (§14 for push) |
  | push | out of the pilot (§14); the client says notifications do not come through the relay yet |
  | the microphone (voice notes) | not delegated to the frame; the composer says voice notes do not go through the relay yet |
  | `navigator.vibrate`, the wake lock | absent in a sandboxed frame; the client already treats both as optional |
  | `caches` | absent; the client's only use is push's, which is out |
  | audio playback | works: from `blob:` URLs, which the frame makes itself |

**The trust root, after the bridge.** The release channel still chooses the bootstrap, and the
machine still chooses the client: the bridge moves neither. What it adds is a channel between
them, so the question is what a hostile document can do with it. It holds the machine's UI, so
it can already do anything that machine's session can: a machine that is compromised is
compromised. What it cannot do is reach past its own machine: it never sees the device key (a
non-extractable `CryptoKey` in the bootstrap), the session token, the credential id, a challenge
or an assertion; it cannot name another machine, an address or a header that carries
authority; it cannot make the bootstrap hold requests, streams, unread bytes or settings for
it without bound; and it cannot leave the frame for another page without the person seeing the
address first (the frame has no `allow-popups` and no `allow-top-navigation`). `test/helpers/relay-boot-check.mjs` records
every message that crosses the port in both directions and searches it for each of those.

**Holding the relay host:** it serves no code to the phone, so it has nothing to swap. It can
serve its own pages at `<pilot-host>`, but the bootstrap never sends anyone there, and no passkey
exists for that host (§8).

## 8. Passkeys

**The RP ID is `<client-host>`.** WebAuthn lets a page use only its own host, or a registrable
parent of it, as the RP ID, and the page that calls WebAuthn here is the bootstrap. It is not
`<pilot-host>`, which is the relay's host and already the Team app's RP ID. It is not a machine's
own name either, because the phone is not on that name.

**The machine verifies, and the relay never sees an assertion.** The ceremony crosses inside the
tunnel:

1. The machine issues a challenge for this session: 32 random bytes, usable once, for 2 minutes,
   and only on the session (identified by its handshake hash) that it was issued on.
2. The bootstrap calls `navigator.credentials.get` with that challenge and the machine's own
   credential ids.
3. The machine makes the checks fleet-serve makes today, with the relay scope's values: the
   challenge is this session's; `clientDataJSON.origin` is `https://<client-host>`; `rpIdHash` is
   the sha256 of `<client-host>`; the user-presence flag is set; the signature counter does not go
   backwards; the signature verifies with a credential this machine enrolled. The relay scope
   also requires the user-verification flag, which a platform passkey always sets.
4. The machine mints a session token and sends it back inside the tunnel.

**When.** The rules of mobile.md §5 do not change: on first open and after 15 minutes without a
request, plus a second assertion for the destructive verbs. All machines share one RP ID, but
each machine enrols its own credential and accepts only its own, so a passkey made for `vm`
unlocks nothing on `laptop`.

**A lock ends the sign-in.** When the client locks, the phone drops the token wherever it holds it
and sends `auth` with no token. The machine ends the session that tunnel carried, that one and no
other, and writes it down, so a restart does not bring it back. From then on the old token is
answered `need_passkey`, whoever presents it. The machine does its half alone, because the phone's
page is published separately and may be older. Another tab of the same phone on the same sign-in
locks with it, at its next request; another sign-in, or another phone's, is not touched. A token that
is dead, or another device's, is not a lock and ends nothing.

A lock made while the connection is down never reaches the machine. There the phone's half is what
holds: every new connection presents the token the phone has stored at that moment, and after a lock
there is none, so it asks for the passkey. The machine's row for that session lapses with its 15
minutes. A connection that ends is not a lock: the phone comes back with no Face ID, as §5.5 says.

**A passkey is a second factor on a channel that is already authenticated, never a way in.** It
cannot add a device. Only the QR adds a device.

**Holding the relay host:** it cannot read a challenge, cannot make one, and cannot deliver an
assertion to the machine outside the session it was issued on. It could put up a page at
`<pilot-host>` that asks for a passkey, but no passkey exists for that host.

## 9. On the machine: the relay is a listener, never a socket

Requests that arrive through the tunnel go into fleet-serve's router **in the same process**. The
tunnel code stamps them with the listener identity `relay`, in the same way that the tailnet and
localhost listeners stamp their own.

**They must never be forwarded to `127.0.0.1:<port>` over a socket.** mobile.md §5 grants
**local trust** (the terminal and the editor, with no passkey) to a request that arrives on the
localhost listener, from a loopback socket, with `Host` naming localhost and no forwarding
headers. A tunnel that re-sent its requests to the local port would pass every one of those
checks, and every paired phone would get the machine with no passkey at all. This is the easiest
mistake to make here, because forwarding to the local port is the obvious way to build it, and it
works the first time.

The relay scope:

- has its own `rp_id` and `origins` (`<client-host>`). The sessions it mints are good only there,
  as tailnet and localhost sessions are today;
- never gets local trust;
- refuses any request that carries `X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `Via`,
  `Tailscale-*` or `X-Fleet-*` headers, with one exception: `X-Fleet-Assertion`, the fresh
  passkey assertion that a destructive verb carries (§8). It is a claim the machine checks on
  its own against the relay scope, not a claim about the path. The machine sets `Host` and
  `Origin` itself. The client's identity is the device key from the handshake, never a header;
- answers 400 to the routes that a tunnel has no business with: the HTTP passkey ceremonies
  (`/api/auth/register`, `/api/auth/assert`; in a tunnel the ceremony is the `pair`, `register`,
  `auth` and `assert` records of §5.4, bound to the handshake hash), machine-to-machine pairing
  (`/api/pair/accept`, and `/api/phone-pair` before it exists), `/api/voice/ask`, the Connect
  app and its routes, and `/api/relay/*`. A 400 and not a 403, because the client reads a 401 or
  a 403 as a sign-in the machine no longer honours and locks; this refusal is about the way the
  request came in, and the sign-in that sent it is good. The client does not ask for them either.
  In the relay's frame, Settings → Connected apps and Settings → Phones are one line each, saying
  to open ghostfleet on the computer itself. On the tailnet and on localhost both are unchanged;
- takes a session token only if it was minted in a tunnel, for this device. A tailnet or
  localhost token does not open a tunnel, and a tunnel token does not open the other listeners;
- writes `via: relay` and the device into the audit log;
- passes the same per-client limits as every other route.

**The relay QR has the gate the Tailscale QR has** (Decisions, the review's rule): the desktop
client shows it to a local-trust client, or to an enrolled client that has just passed a passkey
assertion with user verification. A request that arrives through a tunnel is neither, so a
phone cannot ask one machine for a QR. A machine-to-machine pairing peer is refused earlier
still, by the pairing scope it is held to.

**Joining from the app has the same gate** (`POST /api/relay/join {code}`). The code is taken from
a local-trust client, or from an enrolled client whose fresh assertion has user verification and
the purpose `relay-join`. An assertion made to show a QR (`relay-pair`) does not join, and one
made to join does not show a QR. A session token alone is answered 428 `{needs: "passkey"}`, not
401, because the session is good and the app must not lock over it. A paired machine is refused
403 whoever it says it acts for. Every outcome is audited as `relay_join`, the CLI's verb, with
`confirmed` saying `local` or `passkey:relay-join`:
- `refused`: the gate, a bad code, a page this machine does not take (below), or already joined;
- `failed`: the relay said no or never answered;
- `ran`: joined, with the page phones will open.

**A code pasted into the app must name the official page, or one this machine lists.** The page in
a code (`c`) is what every phone paired from this machine's relay QR opens, and that page is handed
the phone's key to this machine: whoever serves it has full control. The relay URL is not the risk
(the official page's CSP reaches only our relays, §7, and a relay carries ciphertext); the page is.
Naming a page used to take a terminal and three visible URLs, and a paste is one opaque string from
whoever says "paste the code you were given". So `POST /api/relay/join` takes a code only when its
page is the official one (`DEFAULT_CLIENT_ORIGIN` in `lib/relay/join-code.mjs`) or one the owner
listed on this machine, in fleet-serve's config:

```json
"relay_client_origins": ["https://connect.example"]
```

Each entry is a scheme and a host, read in a browser's form (a trailing `/` is dropped). Any other
page is refused 400 `why: "elsewhere"` before the relay is asked: no sign-in there, nothing written
to `relay.json`, and a `relay_join` row, `refused`, whose subject is the page the code named. The app
says "This code can't be used on this computer. Ask for a new code." The terminal's
`fleet-serve relay join` takes any page, because whoever types it is the one self-hosting, and it
prints the page it joined: "Phones paired from it will open <origin>", saying so when it is not the
official one. A self-hoster who wants the app to take their codes lists their page once.

A machine already on a relay is refused 409 `joined`: a second join would be a move, which drops
every paired phone without a word, so leaving stays a terminal step (`fleet-serve relay leave`).
The relay's refusals keep their reason (`why`), so the app can say the right thing:
- `used`, for a used or expired invite: "Ask for a new code";
- `offline`, answered 502, when the relay never answered: "Check this computer's internet and
  try again";
- `refused`, `client`, `url` and `elsewhere` (the page rule above): each asks for a new code too.

`GET /api/relay/pair` is what the sheet reads when it opens, before any tap: whether the machine
is on a relay (`joined`, `name`), whether a tailnet QR can be offered beside it (`tailnet`), and the
window, but only to the client that opened it. It holds no code and pairs nothing.

**What this keeps from mobile.md §11.3.** Content is served unredacted because, under Tailscale,
no adversary sees it in transit. Under the relay, that premise holds only while the relay cannot
read the traffic (§6) and does not serve the code (§7). A change that weakens either one reopens
§11.3.

## 10. Limits and what the relay logs

These are the pilot's defaults (decision 5). Phase 2 measures the ones that a test can measure.

| limit | value | why |
|---|---|---|
| links per machine | 1; the newest wins | §5.1 |
| phone streams per machine, at once | 8 | one person's phones and tabs |
| new phone streams per machine | 30 a minute | each one costs the machine a handshake |
| sockets per client address that have shown nothing yet | 16 at once, 60 new a minute | for a stranger. A machine's counts until it has signed in, a phone's until its machine is found |
| phone sockets per client address | 64 at once | for somebody with ids: one address fills an eighth of the relay with phones, and not more |
| a link that has not signed in | closed at 10 s | |
| a phone stream with no first frame | closed at 10 s | |
| a stream with no frame either way | closed at 60 s | while the app is in front, its 15-second ping keeps a live one open; one in the background is closed by the machine first, at 45 s |
| a frame | 65,540 bytes | one Noise message plus the 5-byte header |
| buffered for a slow reader | 1 MB per stream, then the stream closes | the relay must not soak up memory on a shared host |
| bandwidth per machine | 4 MB/s averaged over 10 s, bursts up to 16 MB | a 6 MB photo crosses in about 2 s |
| transfer per machine | 20 GB a month, then streams refused until the 1st | another product shares the host's bandwidth |
| bytes on their way and not taken, of all machines | 48 MB, then the socket with the most is cut | below |
| sockets held back for their rate, of all machines | 16, then the one that spent the most is cut | below |
| a socket that has shown no key and no id | 16 KB in all, 10 seconds | below |
| one message | 64 KB, in 1024 pieces at most | a piece costs memory too |
| connections of any kind | 4096, a request's header 8 KB | those that never ask for a socket hold memory too |
| the whole relay | 512 sockets, `MemoryMax=256M` | the box and the host stay up whatever the relay does |

**What a socket holds is not only what the relay has queued.** Under it the kernel keeps up to 4 MB that the other end has
not taken, and counts it as the service's memory. So the relay counts what has *arrived*: a ping with eight random
bytes goes along every 64 KB, and what was sent before the last one answered has been taken. Browsers, the phone app
and the machine's own client all answer pings by themselves. The sum is kept as it goes, and only when it is over the limit are
the sockets looked at, to cut the one with the most. A frame that waits counts for 512 bytes more than it has. A socket held back for
its rate holds what its sender had on the way, which is why there are few of those. And a closed socket keeps its
bytes for minutes, so one that is over is reset, two seconds after its goodbye at the latest.

**Before it has shown a key or an id**, a socket has nobody to answer for it, so what it may send has a small end: 16 KB
in all, of any kind of frame. From then on its frames are paid for out of its machine's rate, pings too, and none counts for less than 64 bytes.

**Machines that joined by themselves** (§5.1) may be anybody's, so each has less, and all of them together have a
part of the relay and never the whole. With four phones each, a hundred of them could otherwise hold 500 of the 512 sockets.

| limit | value | why |
|---|---|---|
| how many | 100, and 3 new ones a day from one network (/24, /48) | filling it takes 34 networks |
| kept without a phone, and unseen | 24 hours, 60 days | a place nobody uses is somebody else's |
| phone streams | 4 for one, 128 for all | |
| transfer | 5 GB a month for one, 50 GB a day for all | an app that lies open takes 14 to 18 MB an hour |
| bandwidth for all | 16 MB/s, bursts up to 64 MB; a frame counts for 512 bytes at least | a frame of one byte is work too |
| bytes on their way and not taken, for all | 32 of the 48 MB above, then the one of them with the most is cut | a crowd of them never takes what the others have |
| sockets held back for their rate, for all | 8 of the 16 above | the same |
| sign-ins | 20 a minute for one | |

The rest holds for every machine: new link keys, 3 a minute; a home's IPv6 addresses are one address, its /64; and a day
of the log stops at 64 MB for the events a stranger can repeat, with one line that says so.

**An address is not a person.** One server can hold a space for each of many people, and a mobile operator
puts many behind one address. So a machine that has signed in does not count against its address any more:
the newest link wins, so one key is one socket. Its place in the minute goes back too, once a minute for
each machine, so that a relay that starts again has all of them back at once. A join and a refused sign-in
keep theirs. A phone gives both back when its machine is found, and the machine's own two limits hold it
from there. What an address can hold at most is 16 sockets that have shown nothing, 64 phones and its
signed-in machines. A stranger without a machine's id is held as before. Somebody who has ids can hold 80
of the 512, and could hold 16 before.

On the machine: more than 20 failed handshakes in a minute stops new streams for 60 seconds and
writes one log line. Pairing attempts are not counted (§6.4). What a phone asks about and the machine
cannot vouch for writes one line a minute for each phone. What a change did is kept for 10 minutes, 256 changes
for each phone, and a change is not run more than 45 seconds after it was sent (§5.5). At most 256 KB
of a session's long answers wait for the link, and a session with 4 MB waiting is closed (§5.5).

**What the relay logs.** One JSON line per event, in a file per UTC day. A line is kept until it
is 14 full days old, so 15 day files can exist at once:

- `link_up` and `link_down`: the machine id, its label, the time, the reason, and how long the
  link was up;
- `link_refused`: the reason (bad signature, unknown id, disabled, invite already used);
- `stream`: the machine id, when it opened and closed, bytes in each direction, why it closed;
- `limit`: which limit, and for which machine or address;
- `admin`: the verb and the machine.

A machine's count of bytes for the month goes with it when it is taken off the list. That of one that joined by itself
(§5.1) stays until the month is over, for it can come back as itself at any time.

Client addresses go into the log shortened to their network (/24 for IPv4, /48 for IPv6). The
full address stays in memory, for the limits, and is never written. **Never logged:** a frame's
bytes, a Noise message, any header other than the path, or a User-Agent. The relay cannot read
frames, so logging them would only leave a pile of ciphertext that someone has to keep safe.

The outer Caddy keeps its own access log, which is not ours: the request line and client address
of every socket. That is why the machine id never appears in a URL.

**Holding the relay host:** the log and the live state give a timeline for each machine: when it
is online and from where, when its person uses their phone, and how much data moves. That
metadata is the price of a relay, and the pilot should tell the people in it so.

## 11. Failure modes, in the words the person sees

On the phone, in the phone's language: Spanish for a phone set to any `es-*`, English for every other (the rule the phone client uses, `web/ui/pick-lang.js`). The page speaks to someone who runs a small business, not a server, so no line names a command, a port or the connection service by its technical name: where a new code is needed it sends the person to the computer ("On vm, open ghostfleet and choose Connect a phone"), and a passkey is "your face, fingerprint or PIN". The suite reads this table back against the page in both languages, and refuses a list of technical words in every string the page can say.

| what happened | what the phone says in English | what it says in Spanish |
|---|---|---|
| the machine is not connected to the relay | **vm isn't answering.** As far as ghostfleet can tell, it was last connected 3 hours ago. It may be asleep, off or offline. | **vm no responde.** Por lo que ghostfleet puede ver, se conectó por última vez hace 3 horas. Puede estar dormida, apagada o sin internet. |
| the relay cannot be reached | **Can't connect right now.** Check this phone's internet. If it is online, the problem may be on ghostfleet's side. vm itself may be fine. | **No se puede conectar ahora.** Revisa el internet de este teléfono. Si tiene conexión, el problema puede estar del lado de ghostfleet. vm puede estar bien. |
| the machine that answered does not hold the pinned key | **This is not the vm you paired with.** Its key does not match the one in the QR code, so nothing was sent. If ghostfleet was reinstalled on vm, open ghostfleet there and choose Connect a phone to pair again. If not, something between this phone and vm is pretending to be vm. Do not pair from a link anyone sends you. | **Esta computadora no es vm, la que vinculaste.** Su llave no coincide con la del código QR, así que no se envió nada. Si reinstalaste ghostfleet en vm, abre ghostfleet allí y elige Conectar un teléfono para vincular de nuevo. Si no, algo entre este teléfono y vm se está haciendo pasar por vm. No te vincules desde un enlace que te envíe otra persona. |
| the machine does not know this phone | **vm no longer knows this phone.** It may have been removed from vm's phones. On vm, open ghostfleet and choose Connect a phone to pair again. | **vm ya no reconoce este teléfono.** Puede que lo hayan quitado de los teléfonos de vm. En vm, abre ghostfleet y elige Conectar un teléfono para vincular de nuevo. |
| the QR's code was used or has expired | **That code has expired or was already used.** On vm, open ghostfleet and choose Connect a phone, then scan the new code. | **Ese código se venció o ya se usó.** En vm, abre ghostfleet y elige Conectar un teléfono, y escanea el código nuevo. |
| the passkey step was left until the QR's five minutes were over | **Pairing with vm timed out.** On vm, open ghostfleet and choose Connect a phone, then scan the new code. | **Se acabó el tiempo para vincular este teléfono con vm.** En vm, abre ghostfleet y elige Conectar un teléfono, y escanea el código nuevo. |
| the relay refused because of a limit | **Too many connections to vm right now.** Trying again in 30 seconds. | **Hay demasiadas conexiones con vm en este momento.** Se vuelve a intentar en 30 segundos. |
| the machine used up its monthly transfer | **vm has used up this month's phone connections.** It can connect to this phone again on the 1st. | **vm ya usó las conexiones de teléfono de este mes.** Podrá conectarse con este teléfono otra vez el día 1. |
| the connection dropped after a change was sent and before its answer came | **Checking whether vm got it…** This phone asks; it does not send the change again. Then the stored answer: **vm got it.** It ran once. Or **vm did not get it.** It did not run. Never twice. | **Comprobando si vm lo recibió…** Este teléfono pregunta; no vuelve a enviar el cambio. Luego la respuesta guardada: **vm lo recibió.** Se hizo una sola vez. O bien: **vm no lo recibió.** No se hizo. Nunca dos veces. |
| the same, but the machine cannot tell: it started again, or no longer holds that far back | **vm can't say whether it got it.** Check there before you send it again. | **vm no puede decir si lo recibió.** Revisa allí antes de volver a enviarlo. |
| a machine's page opened a ninth stream | **Too many screens to vm are open.** This phone keeps at most eight open to one computer. Close one, then try again. | **Hay demasiadas pantallas abiertas con vm.** Este teléfono mantiene como máximo ocho abiertas con una computadora. Cierra una y vuelve a intentar. |
| a stream sent 1 MB more than the page read | **vm sent more than this screen could keep up with.** That screen was closed so it would not fill this phone. Open it again. | **vm envió más de lo que esta pantalla alcanzaba a mostrar.** Esa pantalla se cerró para no llenar este teléfono. Ábrela de nuevo. |
| the app's storage on this phone was cleared | **No computers are paired with this phone.** Scan the QR code on a computer to add it. | **Este teléfono no tiene ninguna computadora vinculada.** Escanea el código QR de una computadora para agregarla. |
| vm's page has been handed over for 25 seconds and has not said a word | vm is taking longer than usual to open. You can wait, or go back to Computers and open it again. | vm está tardando más de lo normal en abrir. Puedes esperar, o volver a Computadoras y abrirla de nuevo. |
| the machine's ghostfleet is too old for this app | **vm needs a newer ghostfleet** before this phone can connect to it. Update it on vm. | **vm necesita una versión más nueva de ghostfleet** para que este teléfono pueda conectarse. Actualízala en vm. |
| 15 minutes without a request | Unlock with Face ID, as today. | Desbloquear con Face ID, como siempre. |
| a destructive verb, when the tap on vm's page does not carry over to the bootstrap | vm asks for Face ID again before it does this. **Continue with Face ID** | vm pide Face ID otra vez antes de hacer esto. **Continuar con Face ID** |
| vm's page asked to open a link | **Open this link?** vm's page asked to open it in your browser. The address, then Open or Cancel. | **¿Abrir este enlace?** La página de vm pidió abrirlo en tu navegador. La dirección, y luego Abrir o Cancelar. |

The relay's own answers (offline, busy, the allowance) are its word and nothing authenticates
them. The first row words the last-seen time as "as far as ghostfleet can tell" for that reason: a compromised relay can claim a
machine is offline when it is not, or when it was last seen. It can also make another machine look like a sleeping one, by closing a try and then
calling it offline, which gains it nothing: nothing was sent past the first handshake message. Only a wrong key gets a warning, and the warning has no button
that accepts the key.

On the machine, in `fleet-serve relay status` and `serve.log`:

| what happened | what the machine says |
|---|---|
| the link is up | `relay: connected to https://<pilot-host>/relay as vm since 14:02 · 1 phone paired · last phone 3m ago` |
| the relay cannot be reached | `relay: cannot reach https://<pilot-host>/relay (<the error>) — retrying in 32s` |
| the machine is not on the relay's list | `relay: refused — this machine is not on the relay's list. Ask whoever runs the relay.` |
| another link took its place | `relay: another connection took this machine's place at 14:03. If that was not this machine, run fleet-serve relay rotate.` |
| a stranger's handshakes | `relay: 20 failed handshakes in a minute — new phone connections paused for 60s` |

## 12. Threat model

| who | can | cannot |
|---|---|---|
| someone holding the relay host (root in the box, the relay process, or the outer Caddy) | see which machines are online, from where, when phones connect and how much data moves; cut or refuse any connection; hold what it carries for as long as the session lives, up to 60 minutes, though a change held for more than 45 s does not run (one with a long body, 2 minutes more; from a page older than §5.5's beat, no limit but the session's); route a phone to the wrong machine; claim a machine is offline; put up pages at `<pilot-host>` | read or change a byte of a session; replay a request; make a change run twice, or run after the phone was told it did not; use up a pairing window with a message it recorded; pair a phone; pass as the machine to a phone, or as a phone to the machine; get an assertion the machine accepts; serve the phone any code |
| a network attacker between the phone or the machine and the relay | see less than the relay does: TLS, and Noise inside it | anything the relay cannot |
| a stranger who knows a machine id (from a screenshot of a used QR, say) | make the machine fail up to 20 handshakes a minute | pair (the code is spent), connect, or learn anything |
| another machine enrolled at the relay | the same as a stranger, and share the relay's capacity within per-machine caps | reach another machine's streams |
| somebody with many addresses and no phone, while `signup` is open | take all 100 places from 34 networks, for 24 hours, or for longer with phones of their own; then no new machine joins by itself until one is free or the owner runs `signup clear`. Use the relay as a pipe between two machines of their own, within the caps. With 32 addresses, with or without `signup`, hold every socket with ones that say nothing, and then no new phone gets in, and no machine that comes back | take a place from a machine with an invite, or cut the line it has; make the relay end, or write its list or its log without end; learn whether a key or an id is known |
| a copy of the relay's database | read labels and link public keys | sign in as any machine, or reach any phone |
| a stolen `link.key` | take that machine's place at the relay and knock it offline; the machine's log shows it | read anything, or pass as the machine to a phone, which needs `noise.key` |
| someone holding `<client-host>` or the release channel | serve a bootstrap that uses the phone's keys and asks for Face ID, and so act as the person | — this is the remaining trust root (§7); option E removes it |
| someone holding one of the person's machines | everything on that machine, as today | reach the phone's other machines, because each machine's UI runs in a sandboxed frame |
| someone holding the phone, unlocked, within 15 minutes | act as the person, as today; destructive verbs still ask for a second passkey | add a device |
| someone holding the phone, locked | nothing without Face ID | — |

Out of scope, as in mobile.md: a phone that is unlocked and in someone else's hands within the
15 minutes, a compromised machine, and traffic analysis beyond what the padding hides.

## 13. Where the code lives, and the license split

Proposed for phase 2:

| piece | where | license |
|---|---|---|
| Noise IK and the record format, one file for phone and machine | `lib/relay/` | MIT |
| the machine's link, the relay listener, and `fleet-serve relay join`, `pair`, `status`, `devices`, `revoke`, `rotate`, `leave` | `bin/fleet-serve.mjs` | MIT |
| the join code | `lib/relay/join-code.mjs` | MIT |
| Connect a phone: joining from the app, and the relay's QR | `web/ui/phonepair.jsx` | MIT |
| the bootstrap, its service worker and its manifest | `web/relay/` | MIT |
| the UI's bridge transport | `web/api.js` | MIT |
| the relay: sign-in, routing, limits, the log | `ee/relay/server.mjs` | Team |
| `relay-admin invite`, `list`, `disable`, `enable`, `remove`, `caps`, `signup` | `ee/relay/admin.mjs` | Team |
| the relay's second door: a person's space is put on the relay, held or taken off by the Team server on the same VM, over a unix socket | `ee/relay/door.mjs` | Team |
| `install --relay`: the unit and the Caddy route | `ee/install/` | Team |

The split follows the design. Everything that holds a key or decides anything is in the core.
The relay holds no secret and decides nothing, and it is in `ee/`. Three things are awkward and
should be decided now rather than discovered later:

1. **The protocol is MIT, and a relay is small.** Anyone can write a compatible relay from
   `lib/relay/` and host it. The Team License protects our relay's code and any service built
   from it, not the idea. The paid tier's value is a relay we operate, not a secret. (A relay
   anyone can run is also part of the trust story: a company can run its own.)
2. **The core's tests need a relay.** The core cannot depend on `ee/`, so its tests use a
   deliberately dumb frame router in `test/helpers/`, a few dozen lines long, and `ee/relay` has
   its own tests against the real one. That makes two routers, one of them a test fixture.
3. **The Team License counts people, and a relay has machines.** A relay has no accounts, so the
   license counts the people behind the machines: one person with three machines and two phones
   is one User (decision 6, closed). Running `ee/relay` yourself is covered by the Team License
   like the rest of `ee/`, with the same free rule for up to two Users. The hosted relay we
   operate is paid from the first person; [LICENSING.md](LICENSING.md) has the prices.

## 14. Pilot scope, and what comes after

In the pilot:

- **Only machines the owner enrols with `relay-admin invite`**, until `relay-admin signup open` lets machines join by
  themselves (§5.1), which no relay does by default.
- **Phone to machine.** One phone may pair several machines. The bootstrap lists them, and each
  runs in its own frame.
- **The Tailscale route, unchanged, beside it.**

After the pilot:

- **Machine to machine through the relay**, so that `fleet-serve pair` (mobile.md, "Several
  machines, one app") works without Tailscale. The two machines would run the same Noise IK with
  each other's pinned keys, with the existing signed hop inside it. CONNECT.md §6's rule, that
  the machine in the middle decides nothing, holds unchanged, because the relay sits under the
  hop and cannot read it.
- Connected apps (CONNECT.md) through the relay.
- A hosted relay where people enrol their own machines: the paid-tier candidate.
- The native shell (§7, option E), if the pilot shows the web bootstrap is not enough.

## 15. What phase 2 must prove

Each check runs in both directions:

- a relay that flips one byte of a DATA frame makes both ends close the session, and an honest
  relay works;
- a replayed first message gives no session, and a replayed or reordered session message closes
  the session;
- a machine whose key differs from the pin is refused: the phone sends nothing and offers no way
  to accept the key (the test asserts the button is absent);
- a tunnel request shaped exactly like a local browser's (`Host: localhost:<port>`, no forwarding
  headers) gets no local trust, while the same request on the real localhost listener gets local
  trust, as today;
- a marker string sent through the tunnel appears in no relay log line and in none of the relay's
  files;
- the relay's database copied into a second relay lets nobody pass as any machine;
- a used pairing code and an expired one are refused, and a valid one pairs;
- a phone that lost its session before its passkey finishes with its own key until the window's end
  and not after; meanwhile the same code is refused to it and to a second phone, and a read, a
  token or an assertion from it closes its session;
- a computer that stopped answering is said not to answer, and one with another identity in its
  place is refused as another computer;
- an assertion from one session, presented on another, is refused;
- after a lock the old token is refused, also after a restart of the machine, and the phone asks for
  the passkey before it shows anything of the machine; without a lock it reconnects with no Face ID;
- a sandboxed machine UI that asks the bridge for another machine is refused;
- the desktop client's relay QR is refused to a client holding only a session token, and to a
  paired machine, and is shown on local trust and after a fresh assertion with user
  verification;
- the ninth stream is refused, a reader that never reads is closed at 1 MB, and the other streams
  carry on;
- a sandboxed machine UI that asks the bridge for a URL, a host or a `//` path reaches no machine,
  while its own path reaches its own;
- nothing that crosses the port, in either direction, carries the session token, the credential
  id, a challenge, an assertion's signature, an `Authorization` or `X-Fleet-Assertion` header, or
  a key;
- a change whose answer is cut off is asked about after the reconnect, never sent again, and the
  prompt reaches its session once;
- a change the relay held back while the phone asked about it does not run when it is let go; one
  that ran before the machine started again is called not known, and never "it did not run"; and one
  behind pings let through one at a time does not run once it is 45 seconds old;
- one that arrives in the moment the machine wakes does not run, though its refusal ran out while the
  machine slept; and one that could not leave its phone for 45 seconds is not sent;
- at 60 KB/s up, with a film of 12 MB on the same phone or a locked phone that loads all it can, every
  message runs;
- a paired phone, signed in or locked, pushes out nothing another phone's change did;
- recorded first messages of pairings, of this window or of earlier ones, leave the window open;
- one machine's settings are not readable from another machine's frame.

The phone's rows (the pinned key, the codes, the assertion, the frame, the flipped byte, and the
bridge's: isolation, secrets, streams, the drop, settings) run from the bootstrap's own page in a
real browser, against the real relay and three real machines, with the real phone client in the
frame talking to a fleet session: `test/helpers/relay-boot-check.mjs`. The rest run in `test/relay/` and `ee/relay/test/`.

## Decisions

The lead's answers to phase 1's open questions. Number 6 is still open.

1. **`<client-host>` is `connect.ghostfleet.pablogarces.dev`.** The owner chose it. It is a host
   of its own that serves the bootstrap and nothing else, not on the VPS, published to GitHub
   Pages by CI from a `connect-v*` tag. Its passkeys are for that host (§8), so a machine joins
   with `--client https://connect.ghostfleet.pablogarces.dev`. Whoever holds its DNS, or the
   repository's Pages, is a trust root (§7).
2. **D for the pilot.** E, the native shell, stays the documented upgrade path if iOS fails the
   pilot, by evicting storage or by the Safari-to-home-screen hand-off.
3. **The outer Caddy.** The assumption in §4 stands. The lead checks it at deploy with a read-only
   upgrade request, and goes through the outer Caddy's owner if anything there must change.
4. **`install --relay`** is added to `ee/install`, and it writes the unit and the Caddy route.
5. **The limits in §10** are the pilot's defaults. Phase 2 measures the ones a test can measure.
6. **What the Team License counts for a relay — closed.** The license counts people, not
   machines (§13, point 3). The hosted relay costs $5 per person per month, or $48 per person per
   year, after a 14-day trial; a paid Team seat includes it.
7. **Pairing finishes inside the installed app.** The hand-off was measured on iOS (§6.2): the
   first machine's link rides in on the address the app is added with, and a later machine's link
   is copied in Safari and pasted in the app.
8. **Machine to machine comes after the pilot** (§14).

The review added one rule: wherever the desktop client shows the relay QR, it uses the gate the
Tailscale route's QR has (§6.2): local trust, or an enrolled client that has just passed a
passkey assertion with user verification.
