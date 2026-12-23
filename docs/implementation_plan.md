# Implementation Plan: Cortex Nova — Completed Build & Follow-Up Roadmap

> [!NOTE]
> Historical milestone log (`2026-12-20`). The repository was subsequently refactored into a root feature-first layout (`android/`, `src/`, `__tests__/`, `tools/pdf-reference/`, `docs/`); the legacy Python stack is preserved under Git tag `legacy-python-backend`.

**Updated:** 2026-12-20  
**Release APK (historical baseline):** `app-arm64-v8a-release.apk` (**156.46 MB**, zero network permissions, demo assets removed)  
**Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) · [BENCHMARKS.md](BENCHMARKS.md) · [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)

---

## Completed in `< 24 Hours` Hackathon-Winning Build ✅

### Standalone Android Decoupling & Zero-Network OS Privacy
- Stripped all active server/network dependencies from `field-to-record-android-main/`: deleted dead `src/liveTranscription.ts` & main `network_security_config.xml`, removed `uploadMultipartFile` & `java.net.*` from `PdfExportModule.kt`, rewrote `src/api.ts` & `src/storage.ts` & `App.tsx` & `TopStatusHeader.tsx` & `ProfileScreen.tsx` & `HistoryScreen.tsx` & `TranscriptScreen.tsx` & `NoteScreen.tsx` for 100% pure on-device operation.
- Split manifests: `INTERNET` kept ONLY in `src/debug/AndroidManifest.xml` for Metro dev tooling; `INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` stripped in `src/release/AndroidManifest.xml` via `tools:node="remove"` (verified via `aapt dump permissions`).
- Preserved root `edge_server/`, `speech-to-text-engine-main/`, `Field-to-Record-main/`, `start_backend.ps1`, `start_backend.sh`, and `shared/` untouched.

### Security, Encryption & Cryptographic Audit
- Added `SecureKeystoreCrypto.kt` (`AES/GCM/NoPadding` 256-bit hardware-bound Android Keystore key with StrongBox preference + TEE fallback, random 12B IV, 128-bit tag) and `src/utils/secureStorage.ts` wrapping `storage.ts` & `localLedger.ts`.
- Fixed `localLedger.ts` `'v2'` canonical JSON array hash format & eliminated legacy fake `'verified'` status paths.
- Added optional non-blocking Device Lock (`KeyguardManager` PIN/pattern/biometric) for **History & Audit** (never blocking instant **Record** access).
- Added Security Posture Summary Card in `ProfileScreen.tsx` (in-app Demo Tools tamper test removed in commit `7121be4`).
- Added active Genesis-to-Tip SHA-256 verification before PDF generation in `PdfScreen.tsx`.

### Clinical Precision, Brand-to-Generic & Prior History
- Wired `src/data/med_lexicon.json` into `medicalTermCorrector.ts` (with digit-alias safety guard preventing `dolo650` -> `Dolo` truncation).
- Added **cross-class allergy–medication conflict detection** (`penicillin` ↔ `amoxicillin`/`augmentin`, `nsaid` ↔ `ibuprofen`/`aspirin`, `opioid` ↔ `morphine`/`fentanyl`, etc.) in both `offlineExtraction.ts` and `Field-to-Record-main/nlp/json_generator.py`.
- Added **relative time resolution** (`"5 mins ago (~HH:MM)"`), **vital severities (`CRIT`/`HIGH`/`LOW`/`NORMAL`)**, and **expanded home-medication / prior-condition extraction** (`"known diabetic on metformin 500 mg daily"`).
- Rendered red Allergy–Drug Conflict Banner, structured allergies, full `SAMPLE`/`MIST`, **Safety Interlock Modal** on `APPROVE & SIGN OFF`, and **Quick-Add Prior Conditions & Home Meds** 2-tap chips on `NoteScreen.tsx`.

### Pure-Kotlin DSP Noise Filtering
- Implemented `MedAsrDenoiser.kt` (0 MB extra ML models): exact-COLA 512-pt sqrt-Hann FFT spectral gate (`minGain = 0.22`) + narrow-band siren/tonality gate + SNR telemetry + collapsible Filtered Noise/Siren Log in `TranscriptScreen.tsx`.
- Removed bundled demo WAVs and 1-tap demo import buttons from `field-to-record-android-main/` (commit `7121be4`).
- Fixed `speech-to-text-engine-main/src/stt_engine/asr.py` prompt/hotword overflow (`RTF = 0.054–0.058`).

### Hospital-Grade PDF, Air-Gapped QR & UI Polish
- Rebranded app & PDFs to **`Cortex Nova`** with night-ambulance matte palette (`#0D1117` / `#161B22` / `#1F2630` / `#2D3643`, `#2563EB` primary, `#DC2626` critical/MIC, `#D97706` warning, `#16A34A` verified, `tabular-nums`, `>= 52dp` buttons, `72dp` bottom dock).
- Built pure-TS & pure-Kotlin ISO/IEC 18004 QR encoders (`qrCode.ts`, `QrCodeEncoder.kt`) + native `zlib` compression (`CNZ1:...`) for **Offline QR Handover** on `PdfScreen.tsx` and embedded Canvas QR seal in `NativePdfRenderer.kt`.
- Polished `NativePdfRenderer.kt` with severity accent banner, `Cortex Nova` header/footer, `Page X of Y`, vital trend arrows, `FHIR Bundle ID`, `Prior Conditions` before raw transcript appendix, and Clinician/Triage RN signature lines.
- Fixed Windows 260-char `MAX_PATH` crash in `android/build.gradle` `subprojects` for `RelWithDebInfo`/Release builds across linked RN libraries (enabling clean `arm64-v8a` release build!).

---

## Follow-Up Roadmap (`2–7 Days`)

1. **Physical-Device Verification:** Install `app-arm64-v8a-release.apk` in Airplane Mode, run `adb logcat` smoke test, record on-device MedASR RTF & `NativePdfRenderer` ms, and capture 90 s backup demo video.
2. **Production Release Keystore:** Generate real signing keystore & configure `keystore.properties` (never committed) instead of `-PallowDebugSign`.
3. **Foreground Recording Service & Audio Focus:** Keep `AudioRecord` alive when the screen locks and pause/save cleanly on incoming phone calls or Bluetooth SCO switches.
4. **Full SQLCipher / EncryptedFile At-Rest Audio:** Extend encryption from `AsyncStorage` records/ledger to persisted `filesDir/audio/*.wav` replay files.
5. **Optional On-Device Neural VAD / Voiceprint Embedder:** Benchmark bundling `silero_vad.onnx` (2.1 MB) + compact INT8 speaker embedder if multi-speaker crowd separation is needed on-phone (offset by custom-ops `libonnxruntime.so` shrink).
6. **Custom Adaptive App Icon, Splash Screen & Android CI Workflow** (`.github/workflows/ci.yml` running `tsc`, `eslint`, `jest`, `:pdfexport:testDebugUnitTest`).
7. **Optional Centralized Hospital Sync (`ARCHITECTURE.md` §3):** Store-and-forward `sync_outbox` over HTTPS/TLS 1.3 + mTLS syncing sealed v2 hash-chain bundles & FHIR R4 to receiving hospital ED boards.
