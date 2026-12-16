# MedicScribe EMS • Offline Edge Clinical Handover System
### Voice-to-Text, Clinical Text-to-JSON, On-Device PDF Export & Android Field App

An offline, edge-deployed clinical dictation and handover system linking four modular engines with zero cloud dependency:

1. **Voice-to-Text (`speech-to-text-engine-main/`)** — Silero VAD ONNX (`silero_vad.onnx`) + `faster-whisper` (`base.en` INT8, `HF_HUB_OFFLINE=1`) + ITN normalization + in-memory `wave` and PyAV (`av`) container decoding (`.wav`, `.mp4`, `.m4a`, `.aac`, `.ogg`, `.webm`).
2. **Text-to-JSON (`Field-to-Record-main/`)** — Clause-level clinical segmentation (`event_segmenter.py`), negation/uncertainty polarity detection, medication/procedure/observation linking (`process_transcript()`), and optional offline biomedical NER (`d4data/biomedical-ner-all`).
3. **Unified Edge Gateway (`edge_server/`)** — Local FastAPI server (`:8000`) bridging `speech-to-text-engine-main` and `Field-to-Record-main`, maintaining a SQLite SHA-256 hash-chain audit ledger (`ledger.py`), and mapping extracted notes into `json_to_pdf` payloads (`pdf_mapper.py`).
4. **JSON-to-PDF & Android Field App (`json_to_pdf/` + `field-to-record-android-main/`)** — React Native `0.88.2` app directly linked to the Kotlin `:pdfexport` Gradle module (`PdfExportModule.kt` -> `PdfExportManager` -> `JsonToPdfMapper` -> `NativePdfRenderer`), generating paginated PDFs on-device with native `Downloads` export, `FileProvider` sharing, and Android `PrintManager` preview.

---

## Mobile App Layout & Screens

- **Top Status Header (`TIME | SYNC STATUS`):** Live shift clock/recording timer on the left and live edge backend & pending-sync badge on the right (`GET /api/health`).
- **Bottom Menu (`REC | VIEW REC | PROFILE`):**
  - **`REC` (`RecordScreen`):** Centered **`MIC`** box for offline audio capture (16 kHz mono via `react-native-nitro-sound` -> `TranscriptScreen` editable text) plus lower **`TEXT`** dictation panel (`Sample` / `Save Draft` / `Extract JSON`) routing directly to `NoteScreen`.
  - **`VIEW REC` (`HistoryScreen`):** Searchable shift record list combining synced SQLite audit records and local `AsyncStorage` offline drafts, with direct **Open Note**, **Export PDF**, and **Extract & Seal** actions.
  - **`PROFILE` (`ProfileScreen`):** Clinician Name & Unit/Call Sign settings, **Verify SHA-256 Audit Chain** (`GET /api/ledger/verify`), and **Sync Offline Drafts**. (Backend routing automatically probes `10.0.2.2:8000` for Emulator and `127.0.0.1:8000` for USB `adb reverse` in the background.)

---

## Repository Structure

```
Coders Nova/
├── speech-to-text-engine-main/   # Offline Silero VAD + faster-whisper ASR + in-memory decoder
├── Field-to-Record-main/         # Clinical NLP extractor & event/observation JSON schemas
├── json_to_pdf/                  # Kotlin Android :pdfexport library module
├── field-to-record-android-main/ # React Native 0.88.2 Android app + PdfExportModule bridge
├── edge_server/                  # Unified FastAPI service, SQLite SHA-256 ledger & PDF mapper
├── start_backend.ps1             # Launches offline FastAPI server (:8000) + adb reverse
└── README.md
```

---

## Setup & Running Locally

### Prerequisites
- **Python:** `3.12+`
- **Node.js:** `>= 22.11.0` and `npm`
- **JDK:** JDK 17 (`JAVA_HOME`)
- **Android SDK (`ANDROID_HOME`):** Platform-Tools (`adb`), Compile SDK `35` & `37`, Build-Tools `37.0.0`, NDK `27.1.12297006`, CMake, and Android Emulator (`MedicScribe_API34`).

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
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PreactNativeArchitectures=x86_64
```
*(Omit `-PreactNativeArchitectures=x86_64` to build all ABIs configured in `gradle.properties` for physical devices.)*

Launch on the emulator:
```powershell
emulator -avd MedicScribe_API34 -no-boot-anim -gpu auto
adb wait-for-device
adb reverse tcp:8000 tcp:8000
adb install -r field-to-record-android-main\android\app\build\outputs\apk\debug\app-debug.apk
adb shell am start -n com.fieldtorecord/.MainActivity
```

> **Endpoint routing:** The app defaults to `http://10.0.2.2:8000` for Android Emulator and includes a one-tap `127.0.0.1:8000` preset under **PROFILE** for USB `adb reverse`, plus editable LAN IP support.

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
.\gradlew.bat :pdfexport:testDebugUnitTest :app:assembleDebug -PreactNativeArchitectures=x86_64
```
