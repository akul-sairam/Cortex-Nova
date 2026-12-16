$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "Python venv not found at $Python. Run setup first."
}
$Adb = Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools\adb.exe"
if (Test-Path $Adb) {
    & $Adb reverse tcp:8000 tcp:8000 2>$null | Out-Null
}
$LanAddresses = @(
    Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike "127.*" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.AddressState -eq "Preferred"
        } |
        Select-Object -ExpandProperty IPAddress -Unique
)
if ($LanAddresses.Count -gt 0) {
    Write-Host "For a phone on the same Wi-Fi, configure Profile > Edge Server with:"
    foreach ($Address in $LanAddresses) {
        Write-Host "  http://${Address}:8000"
    }
    Write-Host "If the phone cannot connect, allow inbound TCP port 8000 on the Private network in Windows Defender Firewall."
} else {
    Write-Host "No LAN IPv4 address detected. Connect this computer and the phone to the same Wi-Fi."
}
$env:HF_HUB_OFFLINE = "1"
$env:TRANSFORMERS_OFFLINE = "1"
& $Python -m uvicorn edge_server.app:app --host 0.0.0.0 --port 8000
