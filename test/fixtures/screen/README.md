# Stand-in machines for Use the screen

`GHOSTFLEET_SCREEN_ROOT=<one of these>` makes `lib/ghost-screen.mjs` `screenHere()` read this folder
instead of the machine it runs on, the way `test/fixtures/memory/` stands in for memory. A folder with
`System/Library/CoreServices/SystemVersion.plist` is a Mac, and its `ghostfleet-screen.json` says what
the helper's own `--status` would (whether it is made from this source, whether Apple's tools are
there, and the two switches).

- `wsl`: WSL on a Windows PC that can start Windows PowerShell. The screen can be used: `ok`.
- `wsl-no-interop`: WSL that cannot reach Windows (no `powershell.exe` under `mnt/c`): `no-powershell`.
- `linux`: a Linux machine that is not WSL: `not-windows`, as a company container is.
- `mac`: macOS 15 with the helper made and both switches on (Accessibility, Screen & System Audio
  Recording): `ok`.
- `mac-no-grant`: the same Mac before the owner turned the switches on: `mac-setup`.
- `mac-tools`: a Mac with no helper and no command line tools to make it with: `mac-tools`.
- `mac-old`: macOS 13, before ScreenCaptureKit could picture one window: `mac-old`.
- `mac-fake-app.json` is not a machine: it is the fake accessibility layer the Mac helper reads
  under `GHOSTFLEET_SCREEN_FAKE` (three apps, one of them a web view that hides its tree until asked).
