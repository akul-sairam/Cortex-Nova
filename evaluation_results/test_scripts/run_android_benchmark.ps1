param(
  [ValidateSet("MEDASR", "WHISPER")]
  [string]$Engine = "MEDASR",
  [string]$Manifest = "manifest_durations.json",
  [string]$OutName = "bench_result.json",
  [int]$TimeoutSeconds = 300
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$EvalDir = Join-Path $RepoRoot "evaluation_results"
$AudioDir = Join-Path $EvalDir "sample_audio"
$DeviceDir = "/sdcard/Android/data/com.fieldtorecord/files/bench_wavs"

adb devices -l
adb shell "mkdir -p $DeviceDir"
foreach ($w in @("handover_15s.wav", "handover_30s.wav", "handover_60s.wav")) {
  adb push (Join-Path $AudioDir $w) "$DeviceDir/$w"
}
adb push (Join-Path $AudioDir $Manifest) "$DeviceDir/manifest.json"

adb shell am start -W -n com.fieldtorecord/.MainActivity
Start-Sleep -Seconds 2
adb logcat -c
adb shell am broadcast -a com.fieldtorecord.DEBUG_BENCH `
  -n com.fieldtorecord/.pdf.BenchmarkBroadcastReceiver `
  --es engine $Engine --es dir $DeviceDir --es out $OutName

$Deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $Deadline) {
  Start-Sleep -Seconds 3
  $hit = adb logcat -d -s CortexBench:V | Select-String "BENCH_DONE|Benchmark failed"
  if ($hit) { break }
}

adb logcat -d -s CortexBench:V
adb pull "/sdcard/Android/data/com.fieldtorecord/files/$OutName" (Join-Path $EvalDir $OutName)
