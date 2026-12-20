param(
    [string]$Arch = "arm64-v8a",
    [switch]$AllowDebugSign
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$AndroidDir = Join-Path $RepoRoot "field-to-record-android-main\android"

if (-not $env:JAVA_HOME) {
    $DefaultJdk = "C:\Program Files\Java\jdk-17"
    if (Test-Path $DefaultJdk) {
        $env:JAVA_HOME = $DefaultJdk
    }
}

$GradleArgs = @(
    ":pdfexport:testDebugUnitTest",
    ":app:assembleRelease",
    "--offline",
    "-PenableAbiSplits",
    "-PreactNativeArchitectures=$Arch"
)
if ($AllowDebugSign) {
    $GradleArgs += "-PallowDebugSign"
}

Push-Location $AndroidDir
try {
    & .\gradlew.bat @GradleArgs
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} finally {
    Pop-Location
}

$ApkDir = Join-Path $AndroidDir "app\build\outputs\apk\release"
Get-ChildItem -Path $ApkDir -Filter "*.apk" | ForEach-Object {
    $SizeMb = [math]::Round($_.Length / 1MB, 2)
    $Hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
    Write-Host ""
    Write-Host "Built APK: $($_.Name)"
    Write-Host "  Path:    $($_.FullName)"
    Write-Host "  Size:    $SizeMb MB ($($_.Length) bytes)"
    Write-Host "  SHA-256: $Hash"
    Write-Host "  Install: adb install -r `"$($_.FullName)`""
}
