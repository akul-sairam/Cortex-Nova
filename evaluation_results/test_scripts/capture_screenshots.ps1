param(
  [string]$Label = "screen_manual"
)
$OutDir = Join-Path $PSScriptRoot "..\screenshots"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutFile = Join-Path $OutDir "$Label.png"
# Note: Only works on DEBUGGABLE builds (release builds set FLAG_SECURE).
cmd /c "adb exec-out screencap -p > `"$OutFile`""
Write-Host "Saved screenshot to $OutFile"
