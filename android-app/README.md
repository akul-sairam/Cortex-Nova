# MedicScribe EMS • Android Field App (`android-app/`)

Offline-first React Native + TypeScript + Kotlin native Android field client (`com.fieldtorecord`) for **MedicScribe EMS**, styled in a high-contrast **EMS Tactical / Ambulance Night Mode** Neobrutalist theme.

## Implemented Capabilities

| Area | Details |
| --- | --- |
| **Voice Dictation & Notes (`CaptureScreen`)** | Live 16 kHz mono AAC microphone recording (`RECORD_AUDIO` runtime permission), 12-segment discrete LED audio level meter, temp audio cleanup after upload, editable Encounter ID & Responding Unit, Quick Dispatch Presets, and clinical notes editor. |
| **Structured Handover (`HandoverScreen`)** | Demographics & Transfer Status, prominent Alerts / Allergies banner, color-coded Vitals Cards (`BP`, `HR`, `SpO2`, `RR`, `GCS`, `Blood Glucose`) with threshold badges, Medications & Procedures timelines with polarity status, Observations, Objective Narrative, Raw Transcript, and FHIR-lite JSON inspector. |
| **Patient History & Search (`HistoryScreen`)** | Fetches `GET /api/patient-history` with offline `AsyncStorage` cache fallback, real-time filtering across Encounter ID, Chief Complaint, Unit, and symptoms, plus one-tap reload into Handover or direct PDF export. |
| **Cryptographic Audit Ledger (`LedgerScreen`)** | Displays sequential SHA-256 chain blocks (`GET /api/ledger`) and runs Genesis-to-Tip integrity verification (`GET /api/ledger/verify`). |
| **Native Android PDF Suite (`PdfScreen` + `EmsPdfModule.kt`)** | Resilient `GET /api/download-pdf/{encounter_id}` with automatic `POST /api/generate-pdf` fallback, native Android `PdfRenderer` page-by-page viewer, system Share Sheet (`FileProvider` + `Intent.ACTION_SEND`), and Android `PrintManager` wireless triage printing. |
| **Server & Offline Resilience (`ServerSettingsModal`)** | Configurable FastAPI server URL (`http://127.0.0.1:8000` via ADB reverse, `http://10.0.2.2:8000` on Android Emulator, or Ambulance Wi-Fi LAN IP) with live `/api/health` readiness telemetry and cached offline demo mode. |

---

## Requirements

- **Node.js:** `>= 22.11.0` (`package.json` `engines.node`) and `npm`
- **JDK:** JDK 17 (`JAVA_HOME` set to JDK 17)
- **Android SDK (`ANDROID_HOME`):**
  - `platform-tools` (`adb`)
  - `platforms;android-37` (`compileSdkVersion 37`, `targetSdkVersion 36`, `minSdkVersion 24`)
  - `build-tools;37.0.0`
  - `ndk;27.1.12297006` and `cmake`
  - `emulator` + system image (e.g., `system-images;android-34;google_apis;x86_64`) for local emulator runs
- Running **MedicScribe EMS FastAPI backend** on port `8000` (`cd ../backend && python main.py`)

Verify local tooling:
```bash
node -v
java -version
adb --version
```

Configure `android/local.properties` (already untracked in `.gitignore`) if your SDK is not picked up automatically:
```properties
sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
```

---

## Run on Android Emulator

1. **Start the FastAPI backend** from `backend/`:
   ```bash
   cd ../backend
   python main.py
   ```
2. **Install dependencies & start Metro** from `android-app/`:
   ```bash
   cd ../android-app
   npm install
   npm start
   ```
3. **Create an AVD (one-time if none exists) and boot the emulator:**
   ```bash
   sdkmanager "emulator" "platform-tools" "system-images;android-34;google_apis;x86_64"
   avdmanager create avd -n MedicScribe_API34 -k "system-images;android-34;google_apis;x86_64" -d "pixel_6"
   emulator -avd MedicScribe_API34 -no-snapshot-load -no-boot-anim -gpu swiftshader_indirect
   ```
4. **Forward Metro (`8081`) & Backend (`8000`) ports and launch:**
   ```bash
   adb wait-for-device
   adb reverse tcp:8081 tcp:8081
   adb reverse tcp:8000 tcp:8000
   npm run android
   ```
   Or install an existing APK directly:
   ```bash
   adb install -r android/app/build/outputs/apk/debug/app-debug.apk
   adb shell am start -n com.fieldtorecord/.MainActivity
   ```
5. To test voice dictation in the emulator, open the emulator toolbar (`...` -> **Microphone**) and enable **Virtual microphone uses host audio input**.

---

## Run on a Physical Android Device

1. On your Android phone, enable **Developer options -> USB debugging** and connect via USB.
2. Verify `adb devices` lists your device as `device`.
3. Forward ports and run:
   ```bash
   adb reverse tcp:8081 tcp:8081
   adb reverse tcp:8000 tcp:8000
   npm run android
   ```
4. **Wireless / Ambulance LAN usage:** Tap the header status badge (`EDGE ON` / `OFFLINE`) inside the app, enter `http://<YOUR_PC_LAN_IP>:8000`, and tap **Save & Reconnect**. (`android:usesCleartextTraffic="true"` is configured in [AndroidManifest.xml](android/app/src/main/AndroidManifest.xml) for local edge HTTP servers.)

---

## Build, Test & Lint

```bash
npx tsc --noEmit
npm test
npm run lint

cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug :app:lintDebug   # Use .\gradlew.bat on Windows
```
Debug APK output: `android/app/build/outputs/apk/debug/app-debug.apk`.

---

## Backend Endpoints Used

| Purpose | Endpoint |
| --- | --- |
| Edge telemetry & readiness | `GET /api/health` |
| Audio ASR + extraction + FHIR + ledger seal | `POST /api/process-audio` |
| Text / preset extraction + FHIR + ledger seal | `POST /api/process-text` |
| Standalone ASR | `POST /api/transcribe` |
| Patient history registry | `GET /api/patient-history` |
| Cryptographic ledger & integrity audit | `GET /api/ledger`, `GET /api/ledger/verify` |
| Sealed PDF download & fallback generation | `GET /api/download-pdf/{encounter_id}`, `POST /api/generate-pdf` |

---

## Project Structure

```
android-app/
├── App.tsx                              # Navigation, header clock, Edge status & offline cache bootstrap
├── __tests__/App.test.tsx               # Jest render, URL normalization, PDF fallback & API tests
├── src/
│   ├── api.ts                           # FastAPI HTTP client, timeouts, audio upload & PDF fallback
│   ├── storage.ts                       # AsyncStorage settings, encounter cache & presets
│   ├── presets.ts                       # Quick dispatch scenario presets
│   ├── theme.ts                         # Neobrutalist Night Mode palette & >=48dp ergonomics
│   ├── types.ts                         # Aligned FastAPI + Field-to-Record TypeScript contracts
│   ├── native/emsPdf.ts                 # JS bridge wrapper for EmsPdfModule
│   ├── components/                      # ErrorBanner, LedMeter, ServerSettingsModal, StatusBadge, TacticalButton, TacticalCard
│   └── screens/                         # CaptureScreen, HandoverScreen, HistoryScreen, LedgerScreen, PdfScreen
└── android/
    ├── gradle.properties                # New Architecture, Hermes & IPv4 JVM preference
    └── app/src/main/
        ├── AndroidManifest.xml          # RECORD_AUDIO, cleartext local HTTP & FileProvider declaration
        ├── res/xml/file_paths.xml       # Cache/files paths for FileProvider PDF sharing
        └── java/com/fieldtorecord/
            ├── EmsPdfModule.kt          # Native PDF cache, PdfRenderer page bitmap, Intent share & PrintManager
            ├── EmsPdfPackage.kt
            ├── MainActivity.kt
            └── MainApplication.kt
```

---

## Troubleshooting

- **`adb` not recognized:** Ensure `ANDROID_HOME` and `%ANDROID_HOME%\platform-tools` are on `PATH`.
- **App shows `OFFLINE` in emulator/phone:** Confirm the FastAPI backend is running (`http://127.0.0.1:8000/api/health`), then run `adb reverse tcp:8000 tcp:8000` (or choose `http://10.0.2.2:8000` inside **Edge Server Settings** for emulators). Note that if the `adb` server restarts, `adb reverse` rules clear and must be re-applied (or keep `adb nodaemon server` running).
- **Blank/black screen on Windows emulator:** Launch with `-gpu swiftshader_indirect`.
- **Gradle download hangs on Windows IPv6:** `android/gradle.properties` already includes `-Djava.net.preferIPv4Stack=true`.
- **Reload JS bundle manually:** Press `r` inside the Metro terminal (`npm start`) or run `adb shell input keyevent 82` in the emulator to open the React Native dev menu.
