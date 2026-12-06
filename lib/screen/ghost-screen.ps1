# lib/screen/ghost-screen.ps1 - the Windows half of a ghost's screen (lib/ghost-screen.mjs is the other).
#
# Windows PowerShell 5.1 and .NET Framework, which every Windows 10 and 11 has: nothing to install,
# nothing downloaded. It compiles GhostScreen.cs beside it and answers one JSON request per line on
# stdin until stdin closes, which is when the ghost's session ends.
#
# -Serve      answer requests (the only mode the ghost's tool uses)
# -SelfTest   also answer `simulate`, which hands the hook's own procedure a mouse record without
#             the injected flag. Only the Windows CI job passes it: a person's hand cannot be made in
#             software, and this is the hook's path for one.
param([switch]$Serve, [switch]$SelfTest)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$source = Get-Content -Raw -LiteralPath (Join-Path $here 'GhostScreen.cs')

Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase
# Referenced by where they were loaded from, not by name: a bare name is resolved differently by
# each PowerShell, and a path is the assembly that is actually here.
$refs = @(
  [System.Windows.Forms.Form].Assembly.Location,
  [System.Drawing.Bitmap].Assembly.Location,
  [System.Windows.Automation.AutomationElement].Assembly.Location,
  [System.Windows.Automation.ControlType].Assembly.Location,
  [System.Windows.Point].Assembly.Location,
  [System.ComponentModel.Component].Assembly.Location
)
Add-Type -TypeDefinition $source -ReferencedAssemblies $refs -Language CSharp

if ($Serve) { [GhostScreen.Helper]::Serve([bool]$SelfTest) }
