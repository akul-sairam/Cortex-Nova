# Field to Record: Android App

React Native (TypeScript) Android app for offline field dictation. The app
shows a live Vosk preview while recording, then refines the final transcript
on-device with a bundled quantized MedASR model. It can produce a PDF handover
document without a laptop or network.

## Current status

| Part | Status |
| --- | --- |
| Screens (Home, Record, Transcript, Note, PDF, History) | Done |
| Real microphone recording (saved as .mp4, AAC, 16 kHz mono) | Done |
| Playback of the recording | Done |
| History saved on the phone | Done |
| Error and "try again" screens | Done |
| Live preview, Whisper/MedASR final transcription, audio playback, PDF export | Available offline |
| Basic offline event extraction | Common medication events and oxygen therapy/flow rate; unsealed and requires review |
| Full structured clinical extraction and audit ledger | Optional edge backend |

Vosk provides a quick, general-English live preview. After recording, the app
uses the bundled Whisper small.en Q5_1 model or bundled INT8 MedASR model for a
medical-domain final pass; both run locally and do not require an account,
laptop, internet connection, or speech server. Whisper's first use copies its
approximately 181 MB model from the APK to private app storage and verifies its
SHA-256; no separate model import is needed. The model is downloaded and
verified during the APK build, so the build machine needs internet access the
first time. The installed app does not download the model. MedASR's first
transcription copies its approximately 107 MB model to private app storage.
The app asks the user to accept the included MedASR model terms before each
MedASR run. The live preview may differ from the final transcript. Long
recordings are inferred in 30-second windows with 2-second overlap to limit
memory use.

This is an educational/demo project, not a medical device or clinical
decision-support system. Do not use it for diagnosis, treatment, or patient
care. Verify medication names, doses, routes, and times manually. MedASR's
model card reports 30-second transcription in under 10 seconds and roughly
300 MB peak memory on one mid-range phone; these figures have not been
independently verified and performance on other devices is unknown. The APK
is larger because it bundles all offline speech models.

The Whisper small.en weights and quantized derivative are distributed under
the MIT License; attribution and the license are included in
`android/app/src/main/assets/licenses/`. The MedASR weights and quantized
derivative are subject to Google's HAI-DEF Terms of Use and Prohibited Use
Policy. Copies are included in `android/app/src/main/assets/licenses/`. Read
`NOTICE.txt` before distributing the APK. Offline notes use limited local
rules to recognize supported medications and oxygen therapy/flow rate; they
remain unsealed and may omit other event types or details. The optional edge
backend provides the fuller clinical extraction pipeline and audit ledger.

The bundled ONNX graph was inspected directly: it expects `input_features`
with shape `[1, time_steps, 128]` plus a Boolean `attention_mask`, and returns
`logits` with 512 classes. The model-card example uses different tensor names
and dimensions, so keep the implementation aligned with the actual graph.

## Requirements

- Node.js LTS (v22.11.0 or newer; see `package.json`)
- JDK 17
- Android Studio with the Android SDK, and an emulator or a real Android phone
- `ANDROID_HOME` set to your SDK folder, and `platform-tools` added to `Path`

Check them with:

```bash
node -v
java -version
adb --version
```

## Run the app

```powershell
git clone https://github.com/akul-sairam/Coders-Nova.git
cd Coders-Nova\field-to-record-android-main
npm install
```

Start an emulator (Android Studio > Device Manager) or plug in a phone with
USB debugging on. Check it is detected:

```bash
adb devices
```

Then build and run (the first build takes 10 to 20 minutes):

```bash
npx react-native run-android
```

If it asks about port 8081 being in use, press Enter to use 8082.

To start only the Metro bundler:

```bash
npx react-native start
```

Press `r` in the Metro window to reload the app.

### Build phone APKs

From `field-to-record-android-main/android`, build separate APKs for 64-bit
and 32-bit ARM phones:

```powershell
.\gradlew.bat assembleDebug -PenableAbiSplits '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a'
```

The outputs are in `app/build/outputs/apk/debug/`:
`app-arm64-v8a-debug.apk` for 64-bit ARM phones and
`app-armeabi-v7a-debug.apk` for 32-bit ARM phones. Install the APK matching
the phone's CPU ABI. These debug APKs are large because they bundle both
offline speech models and ONNX Runtime. Android 7.0 (API 24) or newer is
required.

## Microphone on the emulator

In the emulator side toolbar click `...` > Microphone > turn on
**Enable Host Microphone Access**. On a real phone, allow the microphone
when the app asks.

## Optional edge backend

The app works offline for recording, English speech transcription, limited
medication/oxygen event extraction, review, and PDF export. To enable fuller
structured clinical extraction and ledger verification, start the repository backend
with `.\start_backend.ps1` and configure its URL under **Profile → Edge
Server**. A physical phone and computer must be on the same Wi-Fi; use the
computer's LAN IPv4 address, not `127.0.0.1` or `10.0.2.2`.

## Project structure

```
App.tsx                     Navigation (screens and header)
android/app/src/main/
  assets/
    medasr/                 INT8 ONNX model, 512-token vocabulary, mel filters
    whisper/                Whisper small.en Q5_1 model (downloaded at build time)
    licenses/               HAI-DEF terms/policy, required NOTICE, third-party licenses
    vosk-model-small-en-us-0.15.zip
  java/com/fieldtorecord/pdf/
    PdfExportModule.kt      AudioRecord capture, Vosk live preview, MedASR/ONNX inference, PDF bridge
src/
  api.ts                    Edge backend calls and offline transcript-note fallback
  native/PdfExport.ts       Typed Android bridge for audio, ASR, and PDF operations
  storage.ts                Saves note history on the phone
  theme.ts                  Colors, spacing, font sizes
  types.ts                  Navigation types
  components/               Button, Card, StatusBadge, ErrorState
  screens/                  Record, Transcript, Note, PDF, History, Profile
  utils/pdfPayload.ts       Builds the native PDF export payload
__tests__/App.test.tsx      Jest app and API tests
```

## Libraries

- `@react-navigation/native`, `@react-navigation/native-stack`
- `react-native-nitro-sound` (record and play audio)
- `@react-native-async-storage/async-storage` (history)
- Vosk Android (live English preview)
- ONNX Runtime Android 1.32.0 (MedASR final transcription)
- MedASR INT8 ONNX weights (offline, medical-domain ASR)

## Git workflow

```bash
git add .
git commit -m "describe the change"
git push
```

## Known limitations

- Recognition quality may vary with accent, noise, and terminology; MedASR can still misrecognize medication names, doses, routes, and times.
- MedASR is not verified for clinical use or on the target phones; manually review every result.
- Offline extraction covers only supported deterministic medication and oxygen rules; it is not a substitute for the fuller backend NLP pipeline. Offline notes are explicitly unsealed and must be reviewed manually.

## Troubleshooting

- `adb` not recognized: check `ANDROID_HOME` and the `platform-tools` path, then open a new terminal.
- Red screen after installing a library: run `npx react-native run-android` again.
- App not updating: press `r` in the Metro window.
- Port 8081 in use: close old Metro windows, or accept port 8082.