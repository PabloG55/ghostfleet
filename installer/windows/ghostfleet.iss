; ghostfleet-setup.exe: what a person double-clicks.
;
; Inno Setup does the four things an installer must do the Windows way, and nothing else: one
; administrator prompt (UAC), the files laid in Program Files, an entry in Settings > Apps that
; uninstalls, and a log. Every page of its own is switched off. What setting ghostfleet up means
; (WSL, Ubuntu, the restart, Tailscale) is setup\Engine.psm1, behind the window in setup\Ui.ps1,
; which this starts once the files are in place. installer/windows/README.md says why it is split
; this way.
;
; Built by .github/workflows/installer-windows.yml:
;   ISCC.exe /DAppVersion=0.7.0 /DCommit=<40 hex> /DPayload=<dir> ghostfleet.iss
; <dir> holds ghostfleet.tgz (npm pack of this commit, phone client built), build.json, icon.png and icon.ico
; (installer/windows/png-to-ico.mjs makes the .ico from the same PNG, for the .exe and the shortcuts).
; ASCII only, like the PowerShell.

#ifndef AppVersion
  #error Pass /DAppVersion=<package.json version>
#endif
#ifndef Commit
  #error Pass /DCommit=<the commit this is built from>
#endif
#ifndef Payload
  #error Pass /DPayload=<folder with ghostfleet.tgz, build.json, icon.png, icon.ico, pins.json>
#endif
#define Short Copy(Commit, 1, 7)

[Setup]
; One id for every build, so a newer .exe installs over an older one (and repairs it), and Apps
; shows one ghostfleet.
AppId={{5D1F6C2E-3B7A-4E58-9C41-6A0B8E2F7D13}
AppName=ghostfleet
AppVersion={#AppVersion}
AppVerName=ghostfleet {#AppVersion} ({#Short})
AppPublisher=ghostfleet
VersionInfoVersion={#AppVersion}
VersionInfoDescription=ghostfleet setup
DefaultDirName={autopf}\ghostfleet
; Program Files: only an administrator can write there, and that is the point. The engine runs
; elevated, so everything it runs from here must be out of reach of a program running as the
; person: the scripts, the package, and setup's download cache ({app}\cache), which is checked
; and then handed to msiexec or WSL.
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Windows 10 21H2 (build 19044) or later: WSL 2 from an MSI, and `wsl --manage`.
MinVersion=10.0.19044
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableReadyMemo=yes
DisableFinishedPage=yes
WizardStyle=modern
SetupLogging=yes
CloseApplications=no
OutputDir=output
OutputBaseFilename=ghostfleet-setup-{#AppVersion}-{#Short}
Compression=lzma2/max
SolidCompression=yes
UninstallDisplayName=ghostfleet
; The .exe's own icon, in Downloads and on the UAC prompt.
SetupIconFile={#Payload}\icon.ico

[Files]
Source: "setup\Engine.psm1";     DestDir: "{app}\setup"; Flags: ignoreversion
Source: "setup\Words.psm1";      DestDir: "{app}\setup"; Flags: ignoreversion
Source: "setup\Run.ps1";         DestDir: "{app}\setup"; Flags: ignoreversion
Source: "setup\Ui.ps1";          DestDir: "{app}\setup"; Flags: ignoreversion
Source: "setup\Uninstall.ps1";   DestDir: "{app}\setup"; Flags: ignoreversion
Source: "setup\linux\gf-root.sh"; DestDir: "{app}\setup\linux"; Flags: ignoreversion
Source: "setup\linux\gf-user.sh"; DestDir: "{app}\setup\linux"; Flags: ignoreversion
Source: "setup\linux\keepalive";  DestDir: "{app}\setup\linux"; Flags: ignoreversion
Source: "setup\linux\pair-qr.mjs"; DestDir: "{app}\setup\linux"; Flags: ignoreversion
; The run-time pins only: pins-shipped.mjs leaves out the Inno Setup pin this file was built with.
Source: "{#Payload}\pins.json";      DestDir: "{app}"; Flags: ignoreversion
Source: "{#Payload}\ghostfleet.tgz"; DestDir: "{app}\payload"; Flags: ignoreversion
Source: "{#Payload}\build.json";     DestDir: "{app}\payload"; Flags: ignoreversion
Source: "{#Payload}\icon.png";       DestDir: "{app}\setup"; Flags: ignoreversion
Source: "{#Payload}\icon.ico";       DestDir: "{app}\setup"; Flags: ignoreversion

[Dirs]
Name: "{app}\cache"

[Run]
; The setup window, as the elevated installer is. Not `runhidden`: Windows applies a hidden
; start to the first window a process shows, and here that would be the setup window itself
; (installer-windows.yml measures this; installer/windows/README.md has the result). A silent
; install (the workflow's smoke test) lays the files and starts nothing.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\setup\Ui.ps1"""; \
  Flags: nowait; Check: not WizardSilent

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup\Uninstall.ps1"""; \
  Flags: runhidden waituntilterminated; RunOnceId: "RemoveGhostfleet"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\cache"
Type: filesandordirs; Name: "{app}\payload"

[Messages]
ConfirmUninstall=Remove ghostfleet from this PC?%n%nThis removes ghostfleet, what starts it when you sign in, and its shortcuts on the desktop and in Start.%n%nIt leaves in place: WSL, the Ubuntu ghostfleet used (ghostfleet-ubuntu) with your projects in it, Claude Code inside it, and Tailscale.
UninstalledAll=ghostfleet was removed from this PC.%n%nStill installed, on purpose: WSL, the Ubuntu it used (ghostfleet-ubuntu) with your projects in it, and Tailscale. WSL and Tailscale can be removed from Settings > Apps if you no longer want them. Installing ghostfleet again picks up where it was.
