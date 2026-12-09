# MedicScribe EMS • Edge EMS AI
### Offline Voice-to-Structured Clinical Handover System, Android Field App & Tamper-Evident Ledger

[![Edge AI](https://img.shields.io/badge/Edge%20AI-100%25%20Offline%20CPU-00e599?style=for-the-badge&logo=cpu)](https://github.com/)
[![ASR Engine](https://img.shields.io/badge/ASR-stt--engine%20%2B%20Silero%20VAD%20ONNX-ffe600?style=for-the-badge)](https://github.com/)
[![Text-to-JSON](https://img.shields.io/badge/NLP-Field--to--Record%20Clinical%20JSON-00d2ff?style=for-the-badge)](https://github.com/)
[![Android App](https://img.shields.io/badge/Android-EMS%20Tactical%20Night%20Mode-a855f7?style=for-the-badge)](https://github.com/)
[![Cryptographic Audit](https://img.shields.io/badge/Ledger-SHA--256%20Cryptographic%20Chain-ff4d4d?style=for-the-badge)](https://github.com/)

An entirely offline, edge-deployed clinical dictation and electronic handover platform engineered for emergency first responders (paramedics, EMTs, triage nurses, and tactical/combat medics) across **Web** and **Android**.

MedicScribe EMS converts spoken on-scene field audio (WebM/Ogg from browsers or WAV/M4A/MP4/3GP from Android) or typed clinician notes into a structured, timestamped clinical record of physiological vitals, medications (with administration/negation/withheld/planned polarity), procedures, and clinical observations. It normalizes EMS slang and relative times, generates HL7 FHIR-lite R4 bundles, chains every encounter onto a tamper-evident SQLite SHA-256 audit ledger, and renders hospital-ready `fpdf2` clinical handover PDFs—**with zero cloud dependencies**.

---

## Core Engines & Architecture

### 1. Voice-to-Text (`backend/stt_engine/`)
- **Universal In-Memory Audio Decoding (`io.BytesIO`):** Decodes Web (`webm`, `ogg`, `opus`) and Android (`wav` PCM, `m4a` AAC, `mp4`, `3gp`) streams directly in RAM via `wave` and PyAV (`av`) with zero disk writes.
- **Human Voice Activity Detection (`SileroVAD` + `SpeechSegmenter`):** Runs Silero VAD ONNX (`onnxruntime`) across 512-sample (32 ms) frames with a 320 ms pre-roll ring buffer, hysteresis, and 550 ms silence hangover to drop siren/engine noise.
- **CPU-Optimized Offline ASR (`OfflineASR`):** Executes `faster-whisper` (`tiny.en` / `base.en`, INT8, `local_files_only=True`, `HF_HUB_OFFLINE=1`) followed by **ITN Time & Number Normalization (`normalize_transcript`)**.

### 2. Text-to-JSON Clinical Intelligence (`backend/nlp/`)
- **Clause-Level Clinical Segmentation (`event_segmenter.py`):** Splits multi-event transcripts into `MEDICATION`, `PROCEDURE`, `OBSERVATION`, and `OTHER` spans with exact source character offsets, preventing timestamp and negation leakage across clauses.
- **Negation, Uncertainty & Status Polarity (`negation_detector.py`):** Accurately distinguishes `ADMINISTERED`, `NOT_ADMINISTERED`, `PLANNED`, `WITHHELD`, `UNCERTAIN`, and `NEEDS_REVIEW` medications, `PERFORMED` / `NEEDS_REVIEW` procedures (with separate confirmation timestamps), and `PRESENT` / `NEGATED` / `UNCERTAIN` observations.
- **EMS Slang, Vitals & FHIR-lite Conversion (`ai_engine.py`, `normalizer.py`):** Maps EMS terminology (`epi`, `narcan`, `nitro`, `asa`, `wide open`, `mikes`, `18g IV left AC`, `12-lead ECG`), physiological vitals (BP, HR, SpO2, RR, GCS, Blood Glucose), and allergies into `ClinicalExtraction` and HL7 FHIR R4 bundles. Optional local `.gguf` GBNF SLM and biomedical NER (`d4data/biomedical-ner-all`) are supported automatically when staged in `models/`.

### 3. Android Field App (`android-app/`)
Built with React Native + TypeScript + Kotlin native Android bridges in a high-contrast **EMS Tactical / Ambulance Night Mode** Neobrutalist interface (`>= 48dp` glove-friendly touch targets):
- **Capture Workspace:** On-device 16 kHz mono AAC recording with runtime `RECORD_AUDIO` handling, live 12-segment LED input meter, immediate temp-audio cleanup after upload, typed notes editor, Quick Dispatch Presets, and editable Encounter ID / Unit Call Sign.
- **Handover Sheet:** Demographics & Transfer Status, prominent Alerts/Allergies banner, color-coded Vitals Cards with `CRIT`/`HIGH`/`LOW`/`NORM` threshold badges, Medications & Procedures timelines, Clinical Observations polarity, Narrative, Raw Transcript, and FHIR-lite JSON inspector.
- **Patient History & Triage Search:** Live search/filtering over `GET /api/patient-history` with offline `AsyncStorage` cache fallback.
- **Cryptographic Audit Ledger:** Sequential SHA-256 block inspector (`GET /api/ledger`) and one-tap Genesis-to-Tip integrity verification (`GET /api/ledger/verify`).
- **Native Android PDF Preview, Share & Wireless Print (`EmsPdfModule.kt`):** Resilient `GET /api/download-pdf/{id}` with automatic `POST /api/generate-pdf` fallback, native `PdfRenderer` page-by-page viewer, `FileProvider` Share Sheet (`ACTION_SEND`), and Android `PrintManager` wireless triage printing.
- **Configurable Edge Server:** Supports USB (`adb reverse tcp:8000 tcp:8000` -> `http://127.0.0.1:8000`), Emulator (`http://10.0.2.2:8000`), and custom Ambulance Wi-Fi LAN IPs.

---

## Project Structure

```
Coders-Nova/
├── backend/
│   ├── main.py                  # FastAPI entrypoint & REST endpoints
│   ├── ai_engine.py             # Unified stt_engine ASR + Field-to-Record NLP orchestrator
│   ├── schemas.py               # Pydantic v2 ClinicalExtraction, FHIR-lite & Ledger models
│   ├── normalizer.py            # EMS slang normalization, temporal resolution & FHIR-lite bundler
│   ├── ledger.py                # SQLite WAL-backed SHA-256 cryptographic audit ledger
│   ├── pdf_generator.py         # In-memory fpdf2 tamper-evident clinical handover PDF compiler
│   ├── stt_engine/              # Offline Silero VAD ONNX + faster-whisper INT8 + ITN + PyAV decoder
│   ├── nlp/                     # Field-to-Record clause segmentation, negation, entity linking & NER
│   ├── tests/                   # Pytest unit, PDF workflow & FastAPI integration suite
│   └── requirements.txt
├── frontend/                    # React + Vite + Tailwind Neobrutalist EMS Web Dashboard
│   └── src/
├── android-app/                 # React Native + Kotlin Native Android Field App
│   ├── android/                 # Gradle project + EmsPdfModule.kt (PdfRenderer, FileProvider, PrintManager)
│   ├── src/                     # Tactical Night Mode screens, components, API & storage
│   └── __tests__/
├── models/                      # Local offline Whisper, Silero VAD & optional GGUF weights
├── docs/screenshots/            # Dashboard & handover visual references
├── start.bat                    # Windows launcher (Backend + Web Frontend)
└── start.sh                     # Unix launcher (Backend + Web Frontend)
```

---

## Quickstart & Testing

### 1. Backend (FastAPI + Edge Engines)
```bash
cd backend
pip install -r requirements.txt
python -m pytest -v
python main.py
```
*Swagger UI: `http://127.0.0.1:8000/docs`*

### 2. Web Frontend (Vite + React)
```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build
```

### 3. Android App (`android-app/`)

See also [android-app/README.md](android-app/README.md) for the full mobile module & native PDF breakdown.

#### Prerequisites
- **Node.js:** `>= 22.11.0` (`package.json` `engines.node`) and `npm`
- **JDK:** JDK 17 (`JAVA_HOME` pointing to JDK 17)
- **Android SDK (`ANDROID_HOME`):**
  - Platform-Tools (`adb`)
  - Android SDK Build-Tools `37.0.0`, Compile SDK `37`, Target SDK `36`, Min SDK `24`
  - Android NDK `27.1.12297006` and CMake
  - Android Emulator + System Image (e.g., `system-images;android-34;google_apis;x86_64`) if running without a physical phone
- **SDK Path File:** Ensure `android-app/android/local.properties` points to your local SDK:
  ```properties
  sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk   # Windows example (use /Users/<you>/Library/Android/sdk on macOS)
  ```

#### Step 1: Start the FastAPI Edge Backend & Metro Bundler
Keep the backend running on port `8000` (see Section 1 above), then install Android JS dependencies and start Metro in `android-app/`:
```bash
cd android-app
npm install
npm start       # Starts Metro dev server on http://localhost:8081
```

#### Step 2A: Run on an Android Emulator
1. **Create an AVD (one-time setup if none exists):**
   ```bash
   sdkmanager "emulator" "platform-tools" "system-images;android-34;google_apis;x86_64"
   avdmanager create avd -n MedicScribe_API34 -k "system-images;android-34;google_apis;x86_64" -d "pixel_6"
   ```
2. **Boot the emulator:**
   ```bash
   emulator -avd MedicScribe_API34 -no-snapshot-load -no-boot-anim -gpu swiftshader_indirect
   ```
   > **Tip:** `-gpu swiftshader_indirect` avoids `gfxstream` blank/black-screen OpenGL errors on some Windows GPU drivers. In the emulator side toolbar (`...` -> **Microphone**), enable host microphone pass-through for voice dictation.
3. **Wait for boot, forward Metro & Backend ports, and launch the app:**
   ```bash
   adb wait-for-device
   adb reverse tcp:8081 tcp:8081   # Metro bundler
   adb reverse tcp:8000 tcp:8000   # FastAPI edge backend (http://127.0.0.1:8000)
   cd android-app
   npm run android                 # Builds & installs com.fieldtorecord/.MainActivity
   ```
   Or install an already-built debug APK directly:
   ```bash
   adb install -r android-app/android/app/build/outputs/apk/debug/app-debug.apk
   adb shell am start -n com.fieldtorecord/.MainActivity
   ```

#### Step 2B: Run on a Physical Android Device (USB or Ambulance Wi-Fi LAN)
1. Enable **Developer options -> USB debugging** on your Android device and connect via USB (`adb devices` should show `device`).
2. Forward ports and launch:
   ```bash
   adb reverse tcp:8081 tcp:8081
   adb reverse tcp:8000 tcp:8000
   cd android-app
   npm run android
   ```
3. **Wireless LAN mode (without USB):** Tap the top-right status pill (`EDGE ON` / `OFFLINE`) in the app to open **Edge Server Settings**, choose or enter `http://<PC_LAN_IP>:8000` (for example `http://192.168.1.100:8000`), and tap **Save & Reconnect**. Emulator users can also choose the built-in `http://10.0.2.2:8000` preset if `adb reverse` is not active.

#### Step 3: Tests, Typecheck, Lint & Standalone APK Build
```bash
cd android-app
npx tsc --noEmit
npm test
npm run lint
cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug :app:lintDebug   # Use .\gradlew.bat on Windows
```
- **Output APK:** `android-app/android/app/build/outputs/apk/debug/app-debug.apk`
- **Windows IPv4 Note:** `android/gradle.properties` sets `-Djava.net.preferIPv4Stack=true` so Gradle/SDK downloads do not stall on broken IPv6 routes.
- **Persistent `adb reverse` Note:** If `adb` restarts or the USB cable reconnects, re-run `adb reverse tcp:8081 tcp:8081 && adb reverse tcp:8000 tcp:8000` (or run `adb nodaemon server` in a dedicated terminal).
