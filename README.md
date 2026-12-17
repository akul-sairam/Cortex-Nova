# MedicScribe EMS • Offline Edge Clinical Handover System
### Voice-to-Text, Clinical Text-to-JSON, On-Device PDF Export & Android Field App

An offline, edge-deployed clinical dictation and handover system linking four modular components with zero cloud dependency:

1. **Voice-to-Text (`speech-to-text-engine-main/`)** — Silero VAD v5 ONNX (`silero_vad.onnx`) + `faster-whisper` (`Systran/faster-whisper-base.en` INT8, `HF_HUB_OFFLINE=1`) + clinical ITN post-processing + in-memory `wave` and PyAV container decoding (`.wav`, `.mp4`, `.m4a`, `.aac`, `.ogg`, `.webm`) with anti-hallucination thresholds and silence gating. The standalone Android app uses Vosk for a live preview and a bundled INT8 MedASR model for an offline medical-domain final pass.
2. **Text-to-JSON (`Field-to-Record-main/`)** — Deterministic clinical NLP pipeline (`event_segmenter.py`, `rule_extractor.py`, `negation_detector.py`, `normalizer.py`, `entity_linker.py`) + optional offline biomedical NER (`d4data/biomedical-ner-all`) producing structured JSON conforming to `clinical_event_schema.json`.
3. **Unified Edge Gateway (`edge_server/`)** — Local FastAPI server (`:8000`) bridging `speech-to-text-engine-main` and `Field-to-Record-main`, maintaining a SQLite WAL SHA-256 hash-chain audit ledger (`ledger.py`), and mapping extracted bundles into on-device `json_to_pdf` payloads (`pdf_mapper.py`).
4. **JSON-to-PDF & Android Field App (`json_to_pdf/` + `field-to-record-android-main/`)** — React Native `0.88.2` app directly linked to the Kotlin `:pdfexport` Gradle module (`PdfExportModule.kt` -> `PdfExportManager` -> `JsonToPdfMapper` -> `NativePdfRenderer`), generating paginated PDFs on-device via `android.graphics.pdf.PdfDocument` with native `Downloads` export, `FileProvider` sharing, and Android `PrintManager` preview.

---

## Models Used (Offline Runtime)

| Component | Model / Package | Identifier / File | Runtime Details | Location / Env Override |
| :--- | :--- | :--- | :--- | :--- |
| **Edge Speech-to-Text (ASR)** | `faster-whisper` (CTranslate2) | **`Systran/faster-whisper-base.en`** (`base.en`) | **INT8** CPU quantization, 4 CPU threads, `beam_size=1` in edge gateway (`STT_BEAM_SIZE`), no-speech & log-prob hallucination guards | `speech-to-text-engine-main/models/faster-whisper-base.en/` (`STT_MODEL=tiny.en \| base.en \| small.en`) |
| **Android live ASR preview** | Vosk Android | `vosk-model-small-en-us-0.15` | Offline US-English interim transcript while recording; general-domain preview, not the final medical transcript | `field-to-record-android-main/android/app/src/main/assets/vosk-model-small-en-us-0.15.zip` |
| **Android final ASR** | Quantized MedASR Conformer CTC + ONNX Runtime Android 1.32.0 | `moisf56/medasr-conformer-ctc-int8-onnx` (derived from `google/medasr`) | INT8 ONNX inference after recording; 16 kHz mono, 30-second chunks with 2-second overlap; actual graph inputs are `input_features` `[1,T,128]` and Boolean `attention_mask` | `field-to-record-android-main/android/app/src/main/assets/medasr/` |
| **Voice Activity Detection (VAD)** | Silero VAD v5 | **`silero_vad.onnx`** | 16 kHz mono 512-sample (32 ms) frames, onset `0.50`, release `0.35`, `550 ms` hangover, silence gate (`rms < 0.002` / `peak < 0.015`) & soft-mic normalization | `speech-to-text-engine-main/models/silero_vad.onnx` |
| **Clinical NLP (Text-to-JSON)** | Deterministic Rules + Optional HF NER | **Rule/Clause Extractor** + optional **`d4data/biomedical-ner-all`** | Always runs offline clause segmentation, regex/rule extraction, negation detection & normalization; `d4data/biomedical-ner-all` auto-activates if locally cached in Hugging Face Hub cache (`ner_enabled` on `/api/health`). This model is backend-only and is not bundled in the Android APK. | `Field-to-Record-main/nlp/` (`MEDICSCRIBE_USE_NER=1` to require cached NER) |
| **On-Device PDF Rendering** | Android Native PDF | **`android.graphics.pdf.PdfDocument`** | Vector page layout & typography rendered natively in Kotlin `:pdfexport` with zero backend/cloud binary | `json_to_pdf/pdfexport/` |

> **Switching ASR models:** The `STT_MODEL` setting changes only the edge server's faster-whisper model. Android uses its bundled Vosk model for the live preview and MedASR for a post-recording final pass. If the backend is unavailable, the app applies limited offline rules to common medication events and oxygen therapy/flow rates; this is not full clinical extraction. MedASR may still misrecognize clinical terms; verify every result. Its weights are subject to Google's HAI-DEF Terms of Use; bundled notices and terms are in `field-to-record-android-main/android/app/src/main/assets/licenses/`.

---

## Mobile App Layout & Screens

- **Top Status Header (`TIME | SYNC STATUS`):** Live shift clock/recording timer on the left and live edge backend & pending-sync status badge on the right (`GET /api/health`).
- **Bottom Menu (`REC | VIEW REC | PROFILE`):**
  - **`REC` (`RecordScreen`):** Centered **`MIC`** records 16 kHz mono audio and shows a bundled Vosk live preview. After stopping, bundled MedASR runs offline on-device and supplies an editable final transcript; the Vosk preview remains available for comparison. No laptop, network, or speech server is required for recording or speech transcription. The screen also has a typed dictation panel.
  - **`VIEW REC` (`HistoryScreen`):** Debounced searchable shift record list combining synced SQLite audit records and lazy-loaded local `AsyncStorage` offline drafts, with direct **Open Note**, **Export PDF**, and **Extract & Seal** actions.
  - **`PROFILE` (`ProfileScreen`):** Clinician Name & Unit/Call Sign settings, **Verify SHA-256 Audit Chain** (`GET /api/ledger/verify`), and **Sync Offline Drafts**. (Backend routing concurrently probes `10.0.2.2:8000` for Emulator and `127.0.0.1:8000` for USB `adb reverse`.)

---

## Updated File Structure

```text
Coders Nova/
├── edge_server/                                # Unified FastAPI edge gateway (:8000)
│   ├── __init__.py
│   ├── app.py                                  # /api/health, /api/transcribe, /api/extract, /api/history, /api/ledger/verify, /ws/transcribe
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
│   │   │       │   ├── licenses/              # HAI-DEF terms/policy, NOTICE, and third-party licenses
│   │   │       │   └── vosk-model-small-en-us-0.15.zip
│   │   │       ├── java/com/fieldtorecord/
│   │   │       │   ├── MainActivity.kt
│   │   │       │   ├── MainApplication.kt
│   │   │       │   └── pdf/                    # AudioRecord, Vosk preview, MedASR/ONNX, and PDF bridge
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
│   │   └── App.test.tsx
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

> **Standalone Android use:** Vosk supplies the live preview; MedASR refines the transcript after recording. The first recording unpacks Vosk, and the first MedASR transcription copies its approximately 107 MB model into private app storage. MedASR asks the user to accept its included terms before each run. Speech transcription, audio playback, and PDF export are offline. Without the backend, limited local rules can extract supported medication events and oxygen-therapy flow rates into an unsealed note; broader clinical extraction and audit sealing require the backend. This educational/demo app is not for patient care; manually verify all medication names, doses, routes, and times.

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
