# Cortex Nova • Offline Edge Clinical Handover System
### Voice-to-Text, Clinical Text-to-JSON, AES-256-GCM + SHA-256 Audit, On-Device PDF & Air-Gapped QR

> **Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) · [BENCHMARKS.md](BENCHMARKS.md) · [docs/PITCH_AND_FAQ.md](docs/PITCH_AND_FAQ.md) · [implementation_plan.md](implementation_plan.md) · Build release APK: `.\scripts\build_release_apk.ps1 -AllowDebugSign`

An offline, edge-deployed clinical dictation and handover system linking four modular components with zero cloud dependency (the Android release APK removes `INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` permissions completely):

1. **Voice-to-Text (`speech-to-text-engine-main/`)** — Silero VAD v5 ONNX (`silero_vad.onnx`) + `faster-whisper` (`Systran/faster-whisper-base.en` INT8, `HF_HUB_OFFLINE=1`) + clinical ITN post-processing + in-memory `wave` and PyAV container decoding (`.wav`, `.mp4`, `.m4a`, `.aac`, `.ogg`, `.webm`) with anti-hallucination thresholds and silence gating. The standalone Android app records 16 kHz mono WAV directly (with a live level meter) and runs a bundled INT8 MedASR model with audio conditioning, pause-aware chunking, EMS hotword-biased CTC prefix beam search, and flagged post-ASR medical term suggestions.
2. **Text-to-JSON (`Field-to-Record-main/`)** — Deterministic clinical NLP pipeline (`event_segmenter.py`, `rule_extractor.py`, `negation_detector.py`, `normalizer.py`, `entity_linker.py`) + optional offline biomedical NER (`d4data/biomedical-ner-all`) producing structured JSON conforming to `clinical_event_schema.json`.
3. **Unified Edge Gateway (`edge_server/`)** — Local FastAPI server (`:8000`) bridging `speech-to-text-engine-main` and `Field-to-Record-main`, maintaining a SQLite WAL SHA-256 hash-chain audit ledger (`ledger.py`), and mapping extracted bundles into on-device `json_to_pdf` payloads (`pdf_mapper.py`).
4. **JSON-to-PDF & Android Field App (`json_to_pdf/` + `field-to-record-android-main/`)** — React Native `0.88.2` app directly linked to the Kotlin `:pdfexport` Gradle module (`PdfExportModule.kt` -> `PdfExportManager` -> `JsonToPdfMapper` -> `NativePdfRenderer`), generating paginated PDFs on-device via `android.graphics.pdf.PdfDocument` with native `Downloads` export, `FileProvider` sharing, and Android `PrintManager` preview.

---

## Models Used (Offline Runtime)

| Component | Model / Package | Identifier / File | Runtime Details | Location / Env Override |
| :--- | :--- | :--- | :--- | :--- |
| **Edge Speech-to-Text (ASR)** | `faster-whisper` (CTranslate2) | **`Systran/faster-whisper-base.en`** (`base.en`) | **INT8** CPU quantization, 4 CPU threads, `beam_size=3` in edge gateway (`STT_BEAM_SIZE`), EMS `initial_prompt` + `hotwords`, boilerplate/no-speech/log-prob hallucination guards | `speech-to-text-engine-main/models/faster-whisper-base.en/` (`STT_MODEL=tiny.en \| base.en \| small.en \| medium.en \| distil-large-v3 \| large-v3-turbo`) |
| **Android final ASR** | Quantized MedASR Conformer CTC + ONNX Runtime Android 1.32.0 | `moisf56/medasr-conformer-ctc-int8-onnx` (derived from `google/medasr`) | INT8 ONNX inference after recording; 16 kHz mono with DC removal, 80 Hz high-pass filter, silence gate/trim, quiet-mic normalization, pause-aware 30s chunking, CTC prefix beam search with an EMS hotword trie, and flagged post-ASR review suggestions; actual graph inputs are `input_features` `[1,T,128]` and Boolean `attention_mask` | `field-to-record-android-main/android/app/src/main/assets/medasr/` |
| **Voice Activity Detection (VAD)** | Silero VAD v5 | **`silero_vad.onnx`** | 16 kHz mono 512-sample (32 ms) frames, onset `0.50`, release `0.35`, `550 ms` hangover, silence gate (`rms < 0.002` / `peak < 0.015`) & soft-mic normalization | `speech-to-text-engine-main/models/silero_vad.onnx` |
| **Clinical NLP (Text-to-JSON)** | Deterministic Rules + Optional HF NER | **Rule/Clause Extractor** + optional **`d4data/biomedical-ner-all`** | Always runs offline clause segmentation, regex/rule extraction, negation detection & normalization; `d4data/biomedical-ner-all` auto-activates if locally cached in Hugging Face Hub cache (`ner_enabled` on `/api/health`). This model is backend-only and is not bundled in the Android APK. | `Field-to-Record-main/nlp/` (`MEDICSCRIBE_USE_NER=1` to require cached NER) |
| **On-Device PDF Rendering** | Android Native PDF | **`android.graphics.pdf.PdfDocument`** | Vector page layout & typography rendered natively in Kotlin `:pdfexport` with zero backend/cloud binary | `json_to_pdf/pdfexport/` |

> **Switching ASR models:** The `STT_MODEL` setting changes only the edge server's faster-whisper model. Android uses bundled MedASR offline after recording (Vosk live preview was removed to cut ~39.3 MB of model assets plus native libs). If the backend is unavailable, expanded local rules extract patient demographics (age/sex/weight/NKDA), chief complaint, disposition, medications (with safe decimal/rate/route parsing), EMS procedures, observations, serial vitals, alerts, and PMH into an unsealed note; backend NER (`d4data/biomedical-ner-all`) and audit sealing require the edge server. MedASR may still misrecognize clinical terms; verify every result and every suggested correction. Its weights are subject to Google's HAI-DEF Terms of Use; bundled notices and terms are in `field-to-record-android-main/android/app/src/main/assets/licenses/`.

> **Edge server security & ledger v2:** Set `EDGE_API_KEY` to require `X-API-Key` or `Authorization: Bearer <key>` on protected endpoints (configurable in **PROFILE** on Android) and `EDGE_CORS_ORIGINS` to restrict allowed browser origins (default `http://localhost,http://127.0.0.1`). Ledger v2 hashes `title` and `transcript` inside a canonical JSON array; existing v1 `edge_server/data/ledger.db` files will fail chain verification until archived/moved aside so a fresh v2 database is initialized.

---

## Mobile App Layout & Screens

- **Top Status Header (`TIME | SYNC STATUS`):** Live shift clock/recording timer on the left and live edge backend & pending-sync status badge on the right (`GET /api/health`).
- **Bottom Menu (`RECORD | HISTORY | PROFILE`):**
  - **`RECORD` (`RecordScreen`):** Centered record control captures 16 kHz mono WAV audio with a live audio-level meter and timer. After stopping, bundled MedASR runs offline on-device (with DC removal, 80 Hz high-pass filter, pause-aware chunking, and hotword-biased CTC beam search) and supplies an editable final transcript with flagged medical term suggestions. No laptop, network, or speech server is required for recording or speech transcription. The screen also has a typed dictation panel.
  - **`HISTORY` (`HistoryScreen`):** Debounced searchable shift record list combining cached/synced SQLite audit records and local `AsyncStorage` offline drafts, with pull-to-refresh, `unverified` filter, delete draft, **Open Note**, **Export PDF**, and **Extract & Seal** actions. Notes support inline editing, sign-off (`APPROVE & SIGN OFF`), and immutable server amendments (`POST /api/records/{id}/amend`).
  - **`PROFILE` (`ProfileScreen`):** Clinician Name & Unit/Call Sign, optional **Edge API Key**, validated **Edge Server** URL, **Verify SHA-256 Audit Chain** (`GET /api/ledger/verify`), **Sync Offline Drafts**, **Reset MedASR Terms**, and **Clear Local Cache & Drafts**. (Automatic probing tries `10.0.2.2:8000` and `127.0.0.1:8000` without overwriting a custom LAN URL.)

---

## Updated File Structure

```text
Coders Nova/
├── edge_server/                                # Unified FastAPI edge gateway (:8000)
│   ├── __init__.py
│   ├── app.py                                  # /api/health, /api/transcribe, /api/extract, /api/records/{id}, /api/records/{id}/amend, /api/history, /api/ledger/verify, /ws/transcribe
│   ├── ledger.py                               # SQLite WAL SHA-256 hash-chain audit ledger
│   ├── pdf_mapper.py                           # Maps extraction + audit seal to PdfDocumentInput JSON
│   ├── requirements.txt                        # Edge API dependencies (FastAPI, uvicorn, PyAV, pytest)
│   ├── data/                                   # Local SQLite database (ledger.db; gitignored)
│   └── tests/
│       └── test_gateway.py                     # Edge gateway, MP4/AAC decode, silence gate & ledger tests
│
├── speech-to-text-engine-main/                 # Offline Silero VAD + faster-whisper ASR package
│   ├── models/                                 # Cached local weights (gitignored)
│   │   ├── silero_vad.onnx                     # Silero VAD v5 ONNX weights
│   │   └── faster-whisper-base.en/             # Systran/faster-whisper-base.en (CTranslate2 INT8)
│   ├── scripts/
│   │   ├── benchmark.py                        # Throughput & RTF benchmarking helper
│   │   └── download_models.py                  # One-time Hugging Face + Silero VAD offline downloader
│   ├── src/stt_engine/
│   │   ├── __init__.py
│   │   ├── asr.py                              # faster-whisper INT8 wrapper & hallucination filters
│   │   ├── audio.py                            # In-memory wave / PyAV decoder & live audio stream
│   │   ├── cli.py                              # Standalone CLI runner
│   │   ├── config.py                           # EngineConfig (default: base.en, int8, 4 CPU threads)
│   │   ├── pipeline.py                         # STTPipeline (VAD, silence gate, normalization, streaming)
│   │   ├── postprocess.py                      # Transcript cleanup & clinical ITN normalization
│   │   ├── server.py                           # Standalone STT WebSocket/HTTP server
│   │   └── vad.py                              # Silero VAD v5 ONNX detector & hysteresis segmenter
│   ├── tests/
│   │   ├── test_audio_buffer.py
│   │   ├── test_pipeline_offline.py
│   │   ├── test_pipeline_stream_shutdown.py
│   │   ├── test_postprocess.py
│   │   ├── test_server.py
│   │   └── test_vad_segmenter.py
│   ├── API_ROUTES.md
│   ├── pyproject.toml
│   ├── README.md
│   └── run.sh
│
├── Field-to-Record-main/                       # Offline clinical Text-to-JSON extraction engine
│   ├── data/
│   │   └── sample_transcripts.json
│   ├── nlp/
│   │   ├── __init__.py
│   │   ├── entity_linker.py                    # Links drug, dose, route, reason & administration status
│   │   ├── event_segmenter.py                  # Clause-level clinical event boundary segmenter
│   │   ├── json_generator.py                   # process_transcript() pipeline & schema formatter
│   │   ├── negation_detector.py                # Precompiled negation & uncertainty detection
│   │   ├── ner_extractor.py                    # Optional d4data/biomedical-ner-all HuggingFace NER
│   │   ├── normalizer.py                       # Dose units, routes, frequency & time normalization
│   │   ├── preprocessing.py                    # Transcript normalization & sentence splitting
│   │   └── rule_extractor.py                   # Deterministic rule extraction for meds & observations
│   ├── schemas/
│   │   └── clinical_event_schema.json
│   ├── tests/
│   │   ├── test_extraction_fixes.py
│   │   ├── test_integration_events.py
│   │   ├── test_negation.py
│   │   └── test_pipeline.py
│   ├── main.py
│   ├── requirements.txt
│   ├── test_event_segmenter.py
│   └── test_status.py
│
├── json_to_pdf/                                # Standalone Kotlin Android :pdfexport library
│   ├── pdfexport/
│   │   ├── build.gradle.kts                    # compileSdk 35, minSdk 24, JVM 17
│   │   └── src/
│   │       ├── main/java/com/fieldtorecord/pdfexport/
│   │       │   ├── engine/                     # NativePdfRenderer.kt, PdfConfig.kt, PdfMeasurePass.kt
│   │       │   ├── io/                         # PdfExportManager.kt, PdfFileWriter.kt
│   │       │   ├── mapper/                     # JsonToPdfMapper.kt
│   │       │   └── model/                      # PdfBlock.kt, PdfDocumentInput.kt
│   │       ├── test/java/com/fieldtorecord/pdfexport/
│   │       │   ├── JsonToPdfMapperTest.kt
│   │       │   └── TestJsonFixtures.kt
│   │       └── androidTest/java/com/fieldtorecord/pdfexport/
│   │           ├── AndroidTestFixtures.kt
│   │           └── PdfExportInstrumentedTest.kt
│   ├── samples/
│   │   └── full_structured_preview.pdf
│   ├── build.gradle.kts
│   ├── gradle.properties
│   ├── settings.gradle.kts
│   └── README.md
│
├── field-to-record-android-main/               # React Native 0.88.2 / React 19.3.0 Android app
│   ├── android/
│   │   ├── app/
│   │   │   ├── build.gradle                    # compileSdk 37, targetSdk 36, minSdk 24, R8 + ABI splits
│   │   │   ├── proguard-rules.pro              # Keep rules for com.fieldtorecord.pdf & pdfexport
│   │   │   └── src/main/
│   │   │       ├── AndroidManifest.xml
│   │   │       ├── assets/
│   │   │       │   ├── medasr/                # INT8 ONNX model, vocabulary, and mel filters
│   │   │       │   └── licenses/              # HAI-DEF terms/policy, NOTICE, and third-party licenses
│   │   │       ├── java/com/fieldtorecord/
│   │   │       │   ├── MainActivity.kt
│   │   │       │   ├── MainApplication.kt
│   │   │       │   └── pdf/                    # AudioRecord, MedASR/ONNX beam decoder, and PDF bridge
│   │   │       └── res/xml/                    # file_paths.xml, network_security_config.xml
│   │   ├── build.gradle                        # Kotlin 2.2.0, NDK 27.1.12297006, buildTools 37.0.0
│   │   ├── gradle.properties
│   │   └── settings.gradle                     # Links project(':pdfexport') -> ../../json_to_pdf/pdfexport
│   ├── src/
│   │   ├── components/                         # BottomNavBar, Button, Card, ErrorState, StatusBadge, TopStatusHeader
│   │   ├── native/
│   │   │   └── PdfExport.ts                    # Typed bridge for recording, live transcript, MedASR, and PDF export
│   │   ├── screens/                            # RecordScreen, TranscriptScreen, NoteScreen, PdfScreen, HistoryScreen, ProfileScreen
│   │   ├── utils/
│   │   │   └── pdfPayload.ts
│   │   ├── api.ts                              # Edge REST client + concurrent local endpoint probing
│   │   ├── storage.ts                          # Split AsyncStorage index & lazy per-note payload cache
│   │   ├── theme.ts
│   │   └── types.ts
│   ├── __tests__/
│   │   ├── App.test.tsx
│   │   ├── medicalTermCorrector.test.ts
│   │   └── offlineAndPdf.test.ts
│   ├── App.tsx
│   └── package.json
│
├── start_backend.ps1                           # Sets HF_HUB_OFFLINE=1, binds adb reverse :8000, launches uvicorn
├── .gitignore
└── README.md
```

---

## Setup & Running Locally

### Prerequisites
- **Python:** `3.12+`
- **Node.js:** `>= 22.11.0` and `npm`
- **JDK:** JDK 17 (`JAVA_HOME`)
- **Android SDK (`ANDROID_HOME`):** Platform-Tools (`adb`), Compile SDK `35` (`:pdfexport`) & `37` (`:app`), Target SDK `36`, Build-Tools `37.0.0`, NDK `27.1.12297006`, CMake, and Android Emulator (`MedicScribe_API34`).

### 1. Python Edge Backend & Offline Models
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install "torch>=2.2,<3.0" --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r edge_server\requirements.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e .\speech-to-text-engine-main
.\.venv\Scripts\python.exe speech-to-text-engine-main\scripts\download_models.py --model base.en
```

Start the offline server (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1` on `http://0.0.0.0:8000`):
```powershell
.\start_backend.ps1
```

### 2. Android App (Emulator / Device)
Ensure `field-to-record-android-main/android/local.properties` sets your Android SDK path (`sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk`), install JS dependencies, build the standalone debug APK (which embeds the Hermes JS bundle for full offline launch without Metro), and install onto your emulator/device:

```powershell
cd field-to-record-android-main
npm install
cd android
$env:JAVA_HOME = 'C:\Program Files\Java\jdk-17'
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PenableAbiSplits '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a'
```
The phone build produces separate ARM64 and ARM32 APKs in
`android\app\build\outputs\apk\debug\`; install the APK matching the phone's
CPU ABI. The minimum supported Android version is 7.0 (API 24).

Launch on the emulator:
```powershell
# For an x86_64 emulator, build its emulator-only APK first; do not install this APK on a phone.
.\gradlew.bat :app:assembleDebug '-PreactNativeArchitectures=x86_64'
emulator -avd MedicScribe_API34 -no-boot-anim -gpu auto
adb wait-for-device
adb reverse tcp:8000 tcp:8000
adb install -r field-to-record-android-main\android\app\build\outputs\apk\debug\app-debug.apk
adb shell am start -n com.fieldtorecord/.MainActivity
```

> **Standalone Android use (default):** The Android app is **100% standalone** and requires no laptop, network, or edge server. MedASR transcribes offline after stopping (with DC removal, 80 Hz HPF, pause-aware chunking, hotword-biased CTC beam search, cached `OrtSession`, SHA-256 integrity check, cancel/progress, and persistent audio replay). On-device rules extract full patient/incident identity, `SAMPLE`/`MIST` handover summaries, medications, procedures with sub-details, observations, serial vitals, structured allergies & conflict alerts, and PMH, then seal every record into an on-device **SHA-256 hash-chain ledger** (`LOCAL SEAL`, supporting append-only `#v2` amendments and tamper checks). PDF (`LETTER`/`A4`, watermarks, zebra striping), FHIR R4 Bundle, JSON, and plain-text exports all run on-device. Server-only biomedical NER (`d4data/biomedical-ner-all`) and optional station-side edge server sync remain available by switching off **Standalone On-Device Mode** in **PROFILE**. This educational/demo app is not for patient care; manually verify all medication names, doses, routes, and times.

> **Optional edge server:** Start `.\start_backend.ps1` to enable structured clinical extraction and audit-ledger features. For a phone on Wi-Fi, set **PROFILE → EDGE SERVER** to the computer's LAN IPv4 address. This is not required for recording or speech transcription.

---

## Automated Verification Commands

```powershell
# Python unit & integration suites
.\.venv\Scripts\python.exe -m pytest speech-to-text-engine-main\tests -v
$env:PYTHONPATH="Field-to-Record-main"; .\.venv\Scripts\python.exe -m pytest Field-to-Record-main -v; $env:PYTHONPATH=""
.\.venv\Scripts\python.exe -m pytest edge_server\tests -v

# React Native TypeScript, lint & Jest
cd field-to-record-android-main
npx tsc --noEmit
npm run lint
npm test

# Native Android PDF unit tests & APK build
cd android
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug '-PreactNativeArchitectures=armeabi-v7a,arm64-v8a'
```
