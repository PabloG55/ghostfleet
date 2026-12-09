# The Windows installer

One `.exe`. Double-clicked on a Windows 10 (21H2 or later) or Windows 11 PC, it asks for
administrator rights once, and ends with ghostfleet running and a one-time code on screen: for the
phone, over Tailscale, or for this PC's own browser. It does everything [docs/windows.md](../../docs/windows.md)
asks a person to do by hand, and the person types nothing.

It is **unsigned, built in CI and not released**: `installer-windows.yml` builds it on
`windows-latest` and keeps it as a workflow artifact for 30 days. The step-by-step check on a
real PC is [docs/windows-installer-test.md](../../docs/windows-installer-test.md).

## What it does, in order

The **core** steps, every time:

| Step | What it does |
|---|---|
| `check-pc` | an Intel or AMD PC (not ARM), Windows 10 21H2+ (build 19044), running elevated, allowed with the account that is signed in (not another administrator's), virtualization not turned off in the firmware, about 8 GB free. The first screen asks the same question (`Get-PcCheck`) before anything is downloaded and says what is missing and what to do; the step asks it again, so a resume cannot get past it. No internet is caught where it fails |
| `features` | turns on *Microsoft-Windows-Subsystem-Linux* and *VirtualMachinePlatform* with DISM; **this is the one that may need a restart** |
| `wsl` | the pinned WSL MSI, when the WSL there is older than the one with `wsl --manage` |
| `ubuntu` | imports the pinned Ubuntu 24.04 image as **`ghostfleet-ubuntu`**, its own distro, beside any Ubuntu the person already has, under `%LOCALAPPDATA%\ghostfleet\wsl\ghostfleet-ubuntu` |
| `linux-user` | turns Ubuntu's first-launch prompt off, makes a Linux account named after the Windows one (`name1`… when that name is a system account), and writes `/etc/wsl.conf` |
| `default-user` | `wsl --manage ghostfleet-ubuntu --set-default-user <name>`, the fix docs/windows.md found works where `wsl.conf` alone did not, and `wsl.conf`'s `[user] default` as the fallback |
| `packages` | `git tmux jq curl` and the rest, from Ubuntu's apt |
| `node` | the pinned Node.js 22 tarball, checked, under `/usr/local` |
| `claude` | the pinned Claude Code binary, installed the way its own installer does it (below) |
| `ghostfleet` | the ghostfleet the `.exe` carries: `npm pack` of the commit it was built from, with the phone client built, installed with `install.sh` |
| `serve-config` | `fleet-serve init` on `127.0.0.1:8787`, unless a config is already there |
| `keepalive` | `/usr/local/lib/ghostfleet-windows/keepalive` (below) |
| `autostart` | a task, `\ghostfleet\ghostfleet`, that starts the keepalive at sign-in, as the person, not elevated |
| `start` | stops the distro and starts it again from that task, then waits for `http://127.0.0.1:8787/healthz` from Windows |

Then one question, **"Use it from your phone too?"**, with *Yes, install Tailscale (recommended)*
focused and *Not now (only on this PC)* beside it. Nothing about Tailscale is installed until the
person answers. Tailscale already on the PC is never reinstalled: the screen says it was found, and
sign-in is offered only when it is signed out. The screen has room for a third answer (another way
for the phone to reach this PC) below the two.

The **phone** steps, after a yes: `tailscale-install` (the pinned MSI), `tailscale-signin`
(`tailscale login` opens the browser; setup waits for it), `tailscale-serve` (below),
`phone-config` (fleet-serve's relying party and origin become the PC's tailnet name), and
`phone-reach` (the HTTPS address answers).

The end, after *Not now*: `fleet-serve enroll pc` opens a one-time code for this PC, and its
browser is opened at `http://localhost:8787` with that code in the link, to make a passkey with it.
After a yes there are two codes, one after the other, because fleet-serve holds one open enrolment
at a time. This PC goes first: its browser is opened at the tailnet address with a code of its own
(a passkey made at localhost does not sign in there), and the window shows *Waiting for Windows Hello on this PC*
until `gf-user.sh has-passkey` finds that passkey in fleet-serve's clients, the person presses
*Skip this PC*, or the code's 15 minutes run out. Then the phone's code is opened, and shown
beside its pairing QR. A rerun on a PC that already has its passkey goes straight to the phone.

The link this PC's browser is opened at is the phone's kind: `gf-user.sh pair-link <code>
<address>` has the installed runtime's `pairLink()` put the code in the fragment, which the page
reads, takes out of its history and goes to the passkey with. The code stays on the setup window
for a page that asks for it. The window's "Open ghostfleet" buttons open the link only until this
PC has its passkey for that address, and the bare address after (`Get-ReopenUrl`): a spent code in a
new tab is a lock card offering to pair with it. If the link cannot be built, the bare address is opened and the window
says to enter the code. Neither the code nor the link is written to the log. `test/open-link-check.ps1`
asks whether such a link survives the way setup opens a browser (through Explorer, so that it is
not an administrator's browser); whether Windows Hello then appears with no click is on the
real-PC list.

The QR is fleet-serve's own: `gf-user.sh pair-qr <code>` runs `pair-qr.mjs` on the installed
runtime's `lib/`, so the address is `phoneAddress()` over fleet-serve's config, the payload is
`pairLink()` (the code in the link's fragment, which no server is sent) and the modules are
`qrMatrix()`, the three functions `fleet-serve enroll --qr` prints from. The window draws the
modules itself, black on white with a four-module quiet zone, a whole number of pixels each,
rather than a picture of the terminal's half-block text. It draws one only when the link is the
address the screen shows in words; otherwise, or when there is no address a phone can open, the
screen is the address and the code alone, and the log says why. After *Not now*, running the installer
again offers only the phone step (its first screen is *Add your phone*); after a yes, it checks
and repairs.

The way back is a **ghostfleet** internet shortcut (`ghostfleet.url`) in the person's Start menu
and on their desktop, at the address their passkey signs in at: localhost after *Not now*, the
tailnet name after a yes. It is rewritten when that changes and left alone when it has not; its
icon is the phone client's PNG inside an `.ico` (`png-to-ico.mjs`, at build). It carries a mark
line, and the uninstaller removes the ones that have it, first, before anything that could fail.

## Why Inno Setup and PowerShell

The work is not laying files: it is a dozen steps that each have to be checked, a restart in the
middle, two browser pages the person finishes, and a question. So the packaging is split.

- **Inno Setup** (6.7.4, pinned like every other download) is only the shell. It gives the one UAC
  prompt (`PrivilegesRequired=admin`), puts the files in `Program Files\ghostfleet`, registers the
  uninstaller in Windows' Apps, writes its own log, and has every page of its own wizard turned off.
  It is one 10 MB download that builds from a text file on a stock runner, with no SDK. WiX/MSI
  would give the same uninstaller for much more ceremony and nothing the steps need; MSIX cannot
  enable Windows features or run elevated code; NSIS would do the shell's job equally well, and
  Inno's script is easier to read for the next person.
- **PowerShell 5.1** runs everything after that, because it is on every Windows 10 and 11 and so
  nothing has to be downloaded to run the installer itself. `Ui.ps1` is a WinForms window;
  `Engine.psm1` holds the steps, and runs in a second process (`Run.ps1`) that writes JSON-lines
  events the window reads every 300 ms, so a step that blocks for minutes never freezes the
  window.

Every step is **Test, then Apply, then Test again**: a step whose test passes is skipped, which is
what makes running the installer again a repair rather than a second install. Every call that
touches the machine goes through one object, `$Ctx.Sys`, so `test/engine-check.ps1` can swap in a
pretend PC and run the whole thing, restart included, on any OS with `pwsh`. The state is
`%LOCALAPPDATA%\ghostfleet\setup-state.json`; the logs are next to it, in `logs\`.

### The restart

When `features` needs a restart, setup registers `\ghostfleet\ghostfleet-setup-resume`, a task
that runs at the person's next sign-in **with highest privileges**: the UAC prompt was answered
once, at the start, and the task carries that answer across the restart. The WSL MSI (`wsl`,
marked `BeforeRestart`) still installs before the restart, so there is only one. The task opens
the same window, on the same screen, and is removed as soon as that run starts: a setup that fails
after the restart is not opened again at every sign-in; the person runs the installer again.

## fleet-serve at sign-in: a task and a keepalive, not systemd

The task runs `conhost.exe --headless wsl.exe -d ghostfleet-ubuntu -u <user> --cd ~ -e
/usr/local/lib/ghostfleet-windows/keepalive`, as the person. The keepalive runs fleet-serve in the
foreground and starts it again when it exits (after 2 s, doubling to 60 s, and back to 2 s after
a run of a minute or more; one copy at a time with
`flock`; a 5 MB log, rotated). It is a task and not a systemd unit for two reasons:

- **Something has to hold the distro open.** WSL starts nothing when Windows boots, and stops a
  distro seconds after the last `wsl.exe` attached to it has gone. The keepalive is that `wsl.exe`.
- **fleet-serve needs a link back to Windows.** A ghost's screen tools start Windows programs from
  Linux, which goes through the `WSL_INTEROP` socket of the `wsl.exe` the process descends from. A
  systemd service descends from none.

`conhost --headless` is there so the task shows no console window; whether that holds on a desktop
(Windows 11 with Windows Terminal as the default terminal especially) is measured in CI as far as
a server can show it, and is on the real-PC list.

## Tailscale and the phone: where it goes, and why it is not measured

Tailscale is installed **on Windows**, not inside Ubuntu, and serves fleet-serve with
**`tailscale serve --bg --https=443 http://127.0.0.1:8787`** (8443 when 443 already serves
something of the person's; setup stops if both are taken). Funnel is refused: if it is on for the
PC, setup stops and says so, because Funnel would put ghostfleet on the open internet.

Why Windows: the person's Tailscale (the tray icon, its sign-in, the phone pairing) is the Windows
app, and one node per PC is what they will see in their tailnet; a second Tailscale inside Ubuntu
would be a second device with a second sign-in. `127.0.0.1:8787` on Windows reaches fleet-serve
inside WSL by WSL's localhost forwarding in the default NAT mode, and directly in mirrored mode, so
the same mapping holds in both. `tailscale` inside Ubuntu is a shim that runs Windows'
`tailscale.exe`, so fleet-serve's own Tailscale checks see the real one.

**This is reasoned, not measured.** There was no Windows desktop to measure it on, and the CI
runner is Windows Server without WSL2 or a tailnet. What has to be watched on a real PC is in the
pull request's real-PC list and in the test doc's steps 6 to 8.

## Every download is pinned

`pins.json` lists every file the installer downloads: WSL, Ubuntu, Node.js, Claude Code and
Tailscale, plus Inno Setup for the build. Each has a version, a size, a SHA-256 taken from its
publisher's own checksum (named in `from`), and https addresses that name the version. `Get-PinnedFile`
is the only road: a download resumes from where it stopped, is checked against its pin, and a file
that does not match is deleted and never used. CI downloads each pin and checks it again
(`test/pins-check.ps1`), and the suite checks that nothing in `setup/` downloads any other way.
The copy the `.exe` installs is made at build time by `pins-shipped.mjs`: setup's pins as they
are, and the `build` list left empty (not taken out: the engine reads it under StrictMode), so
the PC carries no pin it never uses.

**The one exception is apt.** `git`, `tmux`, `jq`, `curl` and the other Ubuntu packages come from
Ubuntu's own archive, signed by Ubuntu, at whatever version the pinned 24.04 image's archive
serves. Pinning them would mean carrying `.deb` files for every dependency and refusing Ubuntu's
security updates; that trade is the wrong way round for packages the distro signs.

### Claude Code, by its own installer's method

The pinned binary is checked, then installed with the same call Anthropic's `install.sh` makes once
it has downloaded and checked the binary:

```bash
# Run claude install to set up launcher and shell integration
echo "Setting up Claude Code..."
install_code=0
# From the download folder, so the result doesn't depend on where the script was started
(cd "$DOWNLOAD_DIR" && exec "$binary_path" install ${TARGET:+"$TARGET"}) || install_code=$?
```

`gf-user.sh claude` does exactly that, from `~/.claude/downloads`, with the pinned version as the
target. Running `install.sh` itself would download a second, unpinned copy. From then on Claude
Code updates itself, as it does on any machine, so setup's check is that it runs, not which version
it is.

## Uninstalling

Windows' Apps runs `Uninstall.ps1`, which removes ghostfleet and what starts it: its shortcuts on
the desktop and in Start, both tasks, the keepalive, the `tailscale` shim, and, inside Ubuntu, the ghostfleet runtime, its commands and every
hook and MCP entry it wired into Claude Code (the person's own hooks stay). It leaves WSL, the
`ghostfleet-ubuntu` distro with the person's projects in it, Claude Code, Tailscale and
fleet-serve's config (so a PC that made its passkey keeps it), and both uninstall screens say so.
Installing again picks up where it was.

## Testing

| Where | What | Runs on |
|---|---|---|
| `test/engine-check.ps1` | the steps against a pretend PC: a fresh PC through the restart and the resume, a rerun that changes nothing, a repair, a tampered download, every failure's message, the three phone answers, this PC's passkey before the phone's code (made, skipped, run out, already there), the shortcuts, Funnel, ports taken, uninstall | `pwsh` anywhere; the suite runs it when `pwsh` is installed, and CI on Windows |
| `test/helpers/win-installer-check.mjs` | the pins, the download sweep, ASCII, the `.iss` against the files, and the Linux scripts against a temporary root and home, the keepalive with a stand-in fleet-serve; `pair-qr.mjs` against `pairLink()` and `qrMatrix()`, its rows read back by jsQR | the suite's `windows installer` group, both legs |
| `test/pins-check.ps1` | every pin downloads and matches; a download cut in half resumes; a dead address is passed over; a wrong hash is refused and leaves nothing | Windows CI |
| `test/screens.ps1` | every screen drawn off-screen to a PNG, with a check that each fits its window, down and across, and the phone's QR read back out of the screenshot module by module | Windows CI (`installer-screens` artifact) |
| `test/open-link-check.ps1` | a link with `#pair=` opened by the engine's own `OpenUrl` reaches the browser whole, against a plain link as the control | Windows CI (`installer-measurements` artifact) |
| `test/hidden-task-check.ps1` | which ways of starting a window show it, and whether the task's `conhost --headless` shows one | Windows CI (`installer-measurements` artifact) |
| `installer-windows.yml` | builds the `.exe`, installs it silently, checks every file and the Apps entry, writes the shortcuts with the installed engine and has the Windows shell read them back, uninstalls it and checks what is gone, shortcuts included | Windows CI |
| `docs/windows-installer-test.md` | everything only a real desktop can show | a real PC, by hand |

### Measured in CI

Filled in from the `installer-measurements` artifact of the first run on `windows-latest`; see the
pull request that added this directory for the numbers until then.

## Words, and what a failure says

Every string the window shows is in `setup/Words.psm1`, in English and Spanish, chosen by the
display language (`es-*` is Spanish, anything else English; `GF_LANG=es|en` overrides it). `W 'key'
args` fills the `{n}` blanks; a missing Spanish key falls back to English. Spanish is stored as
`\uXXXX` escapes so every file stays ASCII. A failure's headline is a sentence (`Get-KnownFailure`
maps what the tools print to one); what they printed goes in `Detail`, under a "Details" link and in
the log. `engine-check.ps1` asserts both tables have the same keys and blanks, and that no headline
carries a port, WSL, a path or an error code.

## Keeping the PC awake

The phone question has a ticked box, "Keep this PC awake while it is plugged in". On yes, the finish
sets the plugged-in standby timeout to never (`powercfg /change standby-timeout-ac 0`) after writing
the value it found to `setup-state.json` (`AwakeOldMin`); the uninstaller puts it back, unless the
person changed it since.
