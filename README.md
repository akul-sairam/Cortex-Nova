<div align="center">

# Cortex Nova

**Offline-first clinical voice-to-handover system for zero-network environments.**

Record emergency dictation, filter siren/background noise, transcribe with on-device MedASR, run deterministic safety checks, seal records in a tamper-evident SHA-256 ledger, and hand off via native PDF, air-gapped QR, or FHIR R4—with **zero cloud dependency**.

[![Platform](https://img.shields.io/badge/Android-API_24%2B-3DDC84?style=flat-square&logo=android&logoColor=white)](#quick-start)
[![Network](https://img.shields.io/badge/Release_APK-Zero_Network-16A34A?style=flat-square)](#security-privacy--footprint)
[![React Native](https://img.shields.io/badge/React_Native-0.88.2-61DAFB?style=flat-square&logo=react&logoColor=black)](#offline-models--runtime-stack)
[![ASR](https://img.shields.io/badge/On--Device_ASR-MedASR_INT8_ONNX-2563EB?style=flat-square)](#offline-models--runtime-stack)
[![Reference Stack](https://img.shields.io/badge/Reference_Backend-Python_3.12%2B-3776AB?style=flat-square&logo=python&logoColor=white)](#b-optional-python-reference-backend)

[Highlights](#key-highlights) · [How It Works](#how-it-works) · [App Screens](#app-screens) · [Models](#offline-models--runtime-stack) · [Quick Start](#quick-start) · [Structure](#project-structure) · [Architecture](ARCHITECTURE.md) · [Benchmarks](BENCHMARKS.md)

</div>

---

Built for ambulances, tunnels, basements, rural responses, and disaster zones where connectivity fails or PHI must never leave the device.

> [!IMPORTANT]
> **Standalone by default:** The Android app runs **100% on-device** with zero network calls—release APKs strip `INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` at manifest-merge time. The Python stack (`edge_server/`, `speech-to-text-engine-main/`, `Field-to-Record-main/`) is an **optional reference backend** kept for benchmarking, NLP parity testing, and future hospital sync.

---

## Key Highlights

| Area | What Cortex Nova Does |
| :--- | :--- |
| **Audio & Offline ASR** | Captures 16 kHz mono WAV with live metering. Pure-Kotlin DSP (`MedAsrDenoiser.kt`) applies DC removal, Butterworth HPF, 512-pt FFT spectral gating, and narrow-band siren suppression before bundled **MedASR Conformer CTC INT8** decodes with pause-aware 30 s chunking and an EMS hotword trie. |
| **Clinical NLP & Safety** | Deterministic rule extraction powered by `shared/med_lexicon.json`: demographics, `SAMPLE`/`MIST` handover summaries, brand-to-generic & combination expansion, relative time resolution, serial vitals with severity flags, prior conditions/home meds, **10x dose checks**, and **cross-class allergy–medication conflict alerts**. |
| **Security & Audit** | At-rest **AES-256-GCM** encryption via Android Keystore (StrongBox preferred, TEE fallback), optional device PIN/biometric lock for History, `FLAG_SECURE` in release builds, cloud backup disabled, and a canonical JSON **SHA-256 hash-chain ledger (v2)** with append-only `#v2` amendments. |
| **Zero-Network Handoff** | On-device native Kotlin PDF rendering (`LETTER`/`A4`, severity banner, trend arrows, Canvas QR seal, `Page X of Y`), **zlib-compressed offline QR** handover (`CNZ1:...`), **FHIR R4 Bundle**, JSON, plain-text export, `Downloads` save, share sheet, and Android `PrintManager`. |

---

## How It Works

```mermaid
flowchart TD
  MIC["16 kHz Mono Audio Capture"] --> DSP["Kotlin DSP: HPF, FFT Denoiser, Siren Gate"]
  DSP --> ASR["Bundled MedASR INT8 ONNX + Hotword Beam Search"]
  ASR --> ITN["Editable Transcript + Flagged Medical Term Suggestions"]
  ITN --> NLP["Deterministic Clinical NLP (med_lexicon.json)"]
  NLP --> SAFE["Allergy Conflict & 10x Dose Safety Checks"]
  SAFE --> LEDGER["AES-256-GCM Storage + SHA-256 Ledger v2"]
  LEDGER --> PDF["Native PDF + Canvas QR Seal"]
  LEDGER --> QR["Offline Handover QR (zlib CNZ1)"]
  LEDGER --> EXPORT["FHIR R4 / JSON / TXT / Print / Share"]
```

For the full security/keystore diagram and future store-and-forward hospital sync design, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## App Screens

| Screen | Purpose |
| :--- | :--- |
| **Top Status Header** | Displays `CORTEX NOVA`, live shift clock, active recording timer, and `ON-DEVICE` / pending-draft badge. |
| **`RECORD`** | One-tap 16 kHz mono WAV recording with live level meter and dB readout, plus a typed dictation fallback panel. |
| **Transcript** | Progress/cancel controls during MedASR decoding, persistent audio replay (`1x` / `1.25x` / `1.5x`), collapsible noise/siren log, and editable text with flagged medical term suggestions. |
| **Note** | Structured clinical handover view with allergy–drug conflict banner, `SAMPLE`/`MIST` summary, quick-add prior conditions & home meds, inline editing, safety-interlock sign-off (`APPROVE & SIGN OFF`), and append-only amendments. |
| **PDF / Export** | Live Genesis-to-Tip ledger verification before render, `LETTER`/`A4` toggle, transcript toggle, offline QR handover card, PDF preview/save/share/print, and **JSON / FHIR R4 / TXT** export. |
| **`HISTORY`** | Searchable, filterable list of local sealed records and drafts with quick actions to open notes or export PDFs. |
| **`PROFILE`** | Clinician name & unit call sign, optional History Lock (device credential), security posture summary, on-device ledger chain verifier, local JSON backup export, license viewer, MedASR terms reset, and record wipe. |

---

## Offline Models & Runtime Stack

### Android Standalone App (Primary)

| Component | Model / Library | Runtime Details | Location |
| :--- | :--- | :--- | :--- |
| **On-Device ASR** | `moisf56/medasr-conformer-ctc-int8-onnx` (from `google/medasr`) + ONNX Runtime Android `1.32.0` | **101.60 MB** uncompressed INT8 ONNX (`input_features` `[1,T,128]` + boolean `attention_mask`); pause-aware 30 s chunking & EMS hotword-biased CTC prefix beam search | `field-to-record-android-main/android/app/src/main/assets/medasr/` |
| **Noise Filtering** | `MedAsrDenoiser.kt` (pure Kotlin, **0 MB** extra ML) | DC removal, 2nd-order 85 Hz Butterworth HPF, 512-pt sqrt-Hann FFT spectral gate (`minGain = 0.22`), narrow-band siren gate | `field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/` |
| **Clinical Lexicon** | Shared JSON lexicon (`med_lexicon.json`) | Brand-to-generic & combination drug catalog, allergy classes, dose safety rules (byte-identical to `shared/med_lexicon.json`) | `field-to-record-android-main/src/data/med_lexicon.json` |
| **PDF & QR Engine** | `android.graphics.pdf.PdfDocument` + pure-Kotlin `QrCodeEncoder.kt` | Linked Gradle module `:pdfexport`; zero backend or external binary required | `json_to_pdf/pdfexport/` |

### Optional Python Reference Stack

| Component | Model / Package | Runtime Details | Location |
| :--- | :--- | :--- | :--- |
| **Reference ASR** | `faster-whisper` (`Systran/faster-whisper-base.en`) | CTranslate2 INT8 CPU, 4 threads, `beam_size=3` (`STT_BEAM_SIZE`), EMS `initial_prompt` + hotwords, hallucination guards | `speech-to-text-engine-main/models/faster-whisper-base.en/` |
| **VAD & Isolation** | Silero VAD v5 (`silero_vad.onnx`) + `isolation.py` | 16 kHz mono 32 ms frames, hysteresis segmenter, silence gate, spectral denoising & siren tone gate | `speech-to-text-engine-main/models/silero_vad.onnx` |
| **Reference NLP** | Deterministic rules + optional `d4data/biomedical-ner-all` | Backend-only Hugging Face NER auto-activates when cached locally (`MEDICSCRIBE_USE_NER=1` to require); not bundled in the APK | `Field-to-Record-main/nlp/` |

---

## Security, Privacy & Footprint

Verified against the `arm64-v8a` release APK built on `2026-12-20` (full measurements in [BENCHMARKS.md](BENCHMARKS.md)):

- **Release APK size:** **156.46 MB** (`app-arm64-v8a-release.apk`, R8-minified + resource-shrunk, demo assets removed)
  - `medasr_int8.onnx`: **101.60 MB** · `libonnxruntime.so`: **34.63 MB** · Added DSP / Crypto / QR ML models: **0.00 MB**
- **Merged release permissions:** Only `android.permission.RECORD_AUDIO` and AndroidX's non-exported `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`. `INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` are stripped via `tools:node="remove"` in `src/release/AndroidManifest.xml`.
- **At-rest & OS protections:** Hardware-backed `AES-256-GCM` envelope encryption (`CNENC1:...`), canonical JSON v2 SHA-256 hash chain verified before every PDF render, `FLAG_SECURE` in release builds, and `allowBackup="false"` (`data_extraction_rules.xml`).
- **Pending physical-device metrics:** On-device MedASR RTF, `NativePdfRenderer` latency, and live Airplane Mode `logcat` smoke testing are tracked in [BENCHMARKS.md](BENCHMARKS.md#5-pending-physical-device-measurements-adb-devices-was-empty).

---

## Quick Start

### Prerequisites

- **Android build:** Node.js `>= 22.11.0`, `npm`, JDK `17` (`JAVA_HOME`), Android SDK (`ANDROID_HOME`) with Platform-Tools, Compile SDK `35` (`:pdfexport`) & `37` (`:app`), Target SDK `36`, Build-Tools `37.0.0`, NDK `27.1.12297006`, and CMake.
- **Optional Python backend:** Python `3.12+`.

### A. Build & Install the Standalone Android App

1. Set your SDK path in `field-to-record-android-main/android/local.properties`:
   ```properties
   sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
   ```
2. Install JS dependencies:
   ```powershell
   cd field-to-record-android-main
   npm install
   ```
3. Build the zero-network **release APK** (runs `:pdfexport:testDebugUnitTest` + `:app:assembleRelease` offline, splits ABIs, and prints SHA-256):
   ```powershell
   # From repository root (PowerShell)
   .\scripts\build_release_apk.ps1 -AllowDebugSign
   ```
   Install onto a connected `arm64-v8a` phone (Android 7.0 / API 24+):
   ```powershell
   adb install -r field-to-record-android-main\android\app\build\outputs\apk\release\app-arm64-v8a-release.apk
   adb shell am start -n com.fieldtorecord/.MainActivity
   ```
   > For production signing, provide `field-to-record-android-main/android/keystore.properties` or `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD` env vars instead of `-AllowDebugSign`.

4. **Debug / Emulator build** (bundles Hermes JS bytecode so no Metro server is needed):
   ```powershell
   cd field-to-record-android-main\android
   $env:JAVA_HOME = 'C:\Program Files\Java\jdk-17'

   # Physical phone (ABI-split APKs)
   .\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PenableAbiSplits '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a'

   # x86_64 emulator only (do not install on a phone)
   .\gradlew.bat :app:assembleDebug '-PreactNativeArchitectures=x86_64'
   adb install -r app\build\outputs\apk\debug\app-debug.apk
   ```

### B. Optional Python Reference Backend

Use this only for reference ASR/NLP evaluation, benchmarking, or API testing (`edge_server/` exposes `/api/health`, `/api/transcribe`, `/api/extract`, `/api/records/{encounter_id}`, `/api/records/{encounter_id}/fhir`, `/api/records/{encounter_id}/amend`, `/api/history`, `/api/ledger/verify`, and `/ws/transcribe`).

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install "torch>=2.2,<3.0" --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r edge_server\requirements.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e .\speech-to-text-engine-main
.\.venv\Scripts\python.exe speech-to-text-engine-main\scripts\download_models.py --model base.en

# Start offline server (HF_HUB_OFFLINE=1, TRANSFORMERS_OFFLINE=1) on :8000
.\start_backend.ps1
```

On Linux/macOS: `./start_backend.sh` (defaults to `EDGE_HOST=127.0.0.1`, `EDGE_PORT=8000`).

<details>
<summary><strong>Optional Backend Environment Variables & Ledger v2 Migration</strong></summary>

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `STT_MODEL` | `base.en` | Edge `faster-whisper` model (`tiny.en`, `base.en`, `small.en`, `medium.en`, `distil-large-v3`, `large-v3-turbo`). Does **not** affect Android MedASR. |
| `STT_BEAM_SIZE` | `3` | Beam width for edge `faster-whisper` decoding. |
| `MEDICSCRIBE_USE_NER` | auto | Set to `1` to require locally cached `d4data/biomedical-ner-all`. |
| `EDGE_API_KEY` | unset | When set, requires `X-API-Key` or `Authorization: Bearer <key>` on protected endpoints. |
| `EDGE_LEDGER_HMAC_KEY` | unset | Optional HMAC key for edge server audit ledger signing. |
| `EDGE_CORS_ORIGINS` | `http://localhost,http://127.0.0.1` | Comma-separated allowed CORS origins. |
| `EDGE_LOG_LEVEL` | `INFO` | Python logging level for `edge_server`. |

**Ledger v2 note:** Both the Android local ledger and `edge_server/ledger.py` hash `title`, `transcript`, and immutable metadata inside a canonical JSON array prefixed with `"v2"`. If an old v1 `edge_server/data/ledger.db` exists locally, move it aside so a fresh v2 database is initialized.

</details>

---

## Project Structure

| Path | Role |
| :--- | :--- |
| `field-to-record-android-main/` | Primary React Native `0.88.2` / React `19.3.0` app + Kotlin bridge (`MedAsrDecoder`, `MedAsrDenoiser`, `SecureKeystoreCrypto`, `PdfExportModule`). |
| `json_to_pdf/` | Standalone Kotlin `:pdfexport` Android library (`NativePdfRenderer`, `JsonToPdfMapper`, `QrCodeEncoder`, `PdfExportManager`). |
| `shared/` | Single source-of-truth `med_lexicon.json` (mirrored to Android `src/data/med_lexicon.json`). |
| `scripts/` | Build automation (`build_release_apk.ps1`). |
| `edge_server/` | Optional FastAPI gateway, FHIR R4 mapper, PDF payload mapper, and SQLite WAL SHA-256 ledger. |
| `speech-to-text-engine-main/` | Optional Silero VAD v5 + `faster-whisper` ASR + spectral/siren isolation & benchmark scripts. |
| `Field-to-Record-main/` | Optional Python deterministic clinical NLP engine, schema, and parity test suite. |

<details>
<summary><strong>Expand full directory tree</strong></summary>

```text
Coders Nova/
├── field-to-record-android-main/               # Standalone React Native 0.88.2 / Android app
│   ├── android/
│   │   ├── app/src/
│   │   │   ├── debug/                          # Debug manifest (INTERNET for Metro) & network config
│   │   │   ├── release/                        # Release manifest (strips all network permissions)
│   │   │   └── main/
│   │   │       ├── assets/medasr/              # medasr_int8.onnx, medasr_vocab.json, mel_filters.json
│   │   │       ├── assets/licenses/            # HAI-DEF terms/policy, NOTICE, Apache/MIT notices
│   │   │       ├── java/com/fieldtorecord/
│   │   │       │   ├── MainActivity.kt
│   │   │       │   ├── MainApplication.kt
│   │   │       │   └── pdf/                    # MedAsrDecoder, MedAsrDenoiser, SecureKeystoreCrypto, PdfExportModule, PdfExportPackage
│   │   │       └── res/xml/                    # file_paths.xml, data_extraction_rules.xml, full_backup_content.xml
│   │   ├── build.gradle                        # Kotlin 2.2.0, SDK 37/36/24, NDK 27.1.12297006, MAX_PATH fix
│   │   └── settings.gradle                     # Links :pdfexport -> ../../json_to_pdf/pdfexport
│   ├── src/
│   │   ├── components/                         # BottomNavBar, Button, Card, ErrorState, QrCodeMatrix, StatusBadge, TopStatusHeader
│   │   ├── data/med_lexicon.json               # Bundled copy of shared/med_lexicon.json
│   │   ├── native/PdfExport.ts                 # Typed bridge for audio, MedASR, Keystore, QR & PDF export
│   │   ├── screens/                            # Record, Transcript, Note, Pdf, History, Profile
│   │   ├── utils/                              # fhirExport, pdfPayload, qrCode, secureStorage, sha256
│   │   ├── api.ts                              # Pure on-device extraction & local ledger facade
│   │   ├── localLedger.ts                      # SHA-256 v2 hash-chain ledger + append-only amendments
│   │   ├── medicalTermCorrector.ts             # Post-ASR term suggestions (LASA-safe)
│   │   ├── offlineExtraction.ts                # Deterministic clinical NLP & allergy conflict checks
│   │   └── storage.ts                          # Encrypted AsyncStorage index & note cache
│   └── __tests__/                              # App, medicalTermCorrector, offlineAndPdf, standalone
│
├── json_to_pdf/                                # Native Kotlin Android :pdfexport library
│   ├── pdfexport/src/
│   │   ├── main/java/com/fieldtorecord/pdfexport/
│   │   │   ├── engine/                         # NativePdfRenderer, PdfConfig, PdfMeasurePass, QrCodeEncoder
│   │   │   ├── io/                             # PdfExportManager, PdfFileWriter
│   │   │   ├── mapper/                         # JsonToPdfMapper
│   │   │   └── model/                          # PdfBlock, PdfDocumentInput
│   │   ├── test/                               # JsonToPdfMapperTest, QrCodeEncoderTest
│   │   └── androidTest/                        # PdfExportInstrumentedTest
│   └── samples/full_structured_preview.pdf
│
├── shared/
│   └── med_lexicon.json                        # Shared brand/combo/safety medication catalog
│
├── scripts/
│   └── build_release_apk.ps1                   # Offline release APK builder + SHA-256 report
│
├── edge_server/                                # Optional FastAPI reference gateway (:8000)
│   ├── app.py · fhir_mapper.py · ledger.py · pdf_mapper.py
│   ├── requirements.txt · requirements-ner.txt
│   └── tests/test_gateway.py
│
├── speech-to-text-engine-main/                 # Optional Silero VAD + faster-whisper ASR package
│   ├── models/                                 # Cached weights (gitignored)
│   ├── scripts/                                # benchmark.py, download_models.py, evaluate_edge_tradeoff.py
│   ├── src/stt_engine/                         # asr, audio, cli, config, isolation, pipeline, postprocess, server, vad
│   └── tests/                                  # 7 pytest modules
│
├── Field-to-Record-main/                       # Optional Python clinical NLP package
│   ├── data/sample_transcripts.json
│   ├── nlp/                                    # entity_linker, event_segmenter, json_generator, negation_detector, ner_extractor, normalizer, preprocessing, rule_extractor
│   ├── schemas/clinical_event_schema.json
│   └── tests/                                  # 4 pytest modules (+ root test_event_segmenter.py, test_status.py)
│
├── ARCHITECTURE.md · BENCHMARKS.md · implementation_plan.md · PROJECT_CONTEXT.md
└── start_backend.ps1 · start_backend.sh
```

</details>

---

## Verification & Testing

```powershell
# Python unit & integration suites
.\.venv\Scripts\python.exe -m pytest speech-to-text-engine-main\tests -v
$env:PYTHONPATH="Field-to-Record-main"; .\.venv\Scripts\python.exe -m pytest Field-to-Record-main -v; $env:PYTHONPATH=""
.\.venv\Scripts\python.exe -m pytest edge_server\tests -v

# React Native TypeScript, ESLint & Jest
cd field-to-record-android-main
npx tsc --noEmit
npm run lint
npm test -- --watchAll=false

# Native Android :pdfexport unit tests & release APK build
cd ..
.\scripts\build_release_apk.ps1 -AllowDebugSign
```

Latest recorded test results (`2026-12-20`) are documented in [BENCHMARKS.md](BENCHMARKS.md#3-clinical-nlp--unit-test-speed).

---

## Documentation

| Document | Contents |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | End-to-end pipeline, Keystore/audit security diagram, and future centralized hospital sync architecture |
| [BENCHMARKS.md](BENCHMARKS.md) | Measured APK footprint, permission audit, reference CPU latencies, test timings, and pending device checks |
| [implementation_plan.md](implementation_plan.md) | Completed build milestones and follow-up roadmap |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | Comprehensive verified reference snapshot for contributors and coding agents |
| [json_to_pdf/README.md](json_to_pdf/README.md) | Standalone `:pdfexport` library documentation |
| [speech-to-text-engine-main/README.md](speech-to-text-engine-main/README.md) | Optional Python STT engine documentation |

---

## Safety & License Notices

> [!WARNING]
> **Educational / Demo Prototype — Not for Patient Care:** Cortex Nova is not a certified medical device. Automatic speech recognition and rule-based extraction can misrecognize clinical terms, doses, routes, or allergies. Always manually verify every field and suggested correction before clinical use.

Bundled **MedASR** weights are derived from `google/medasr` and are subject to Google's **HAI-DEF Terms of Use**. Full terms, prohibited-use policy, and third-party license notices are packaged inside the repository and app under [`field-to-record-android-main/android/app/src/main/assets/licenses/`](field-to-record-android-main/android/app/src/main/assets/licenses/) and viewable in-app via **PROFILE → VIEW BUNDLED LICENSES**.
