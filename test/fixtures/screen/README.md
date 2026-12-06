# Stand-in machines for Use the screen

`GHOSTFLEET_SCREEN_ROOT=<one of these>` makes `lib/ghost-screen.mjs` `screenHere()` read this folder
instead of the machine it runs on, the way `test/fixtures/memory/` stands in for memory.

- `wsl`: WSL on a Windows PC that can start Windows PowerShell. The screen can be used: `ok`.
- `wsl-no-interop`: WSL that cannot reach Windows (no `powershell.exe` under `mnt/c`): `no-powershell`.
- `linux`: a Linux machine that is not WSL: `not-windows`, as a Mac or a company container is.
